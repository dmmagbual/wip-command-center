-- ============================================================================
-- Step 45: FIXES FROM THE FULL PROCESS AUDIT.
--
--   A) GATE 2 (server-side): a work order cannot be invoiced until the
--      Operations Director has APPROVED the costing. Previously this was only
--      a hidden button - the database allowed it.
--   B) production_cost: frozen at invoicing (actual labour + actual materials)
--      so the Completed register and Excel export show real margin. It was
--      declared and displayed but never written.
--   C) INTERNAL reman jobs: "Complete to Stock" - closes the job AND receives
--      the finished unit into inventory at its true build cost. Without this an
--      internal job could never close and produced no sellable stock.
--
-- Requires sql/28..sql/44. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Shared: what did this job actually cost?
--   labour    = job cards (excluding stages marked N/A)
--   materials = stock issued to the job, less anything returned
-- ---------------------------------------------------------------------------
create or replace function fn_wo_actual_cost(p_wo bigint) returns numeric
language sql stable security definer set search_path = public as $$
  select round(
    coalesce((select sum(coalesce(cost,0)) from job_cards
               where work_order_id = p_wo and coalesce(status,'') <> 'NA'), 0)
  + coalesce((select sum(case when txn_type='ISSUE' then coalesce(line_value,0)
                             when txn_type='RETURN' then -coalesce(line_value,0)
                             else 0 end)
                from inv_txn where work_order_id = p_wo), 0)
  , 2);
$$;
grant execute on function fn_wo_actual_cost(bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- A) GATE 2 - no invoice without OD approval.
--    Sales need no approval (no quote). Internal jobs are closed to stock, not
--    invoiced, and are handled by fn_complete_to_stock below.
-- ---------------------------------------------------------------------------
create or replace function app_guard_invoice_approval() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if app_guard_bypass() or app_is_admin() then return NEW; end if;

  if NEW.wo_status = 'COMPLETED' and coalesce(OLD.wo_status,'') <> 'COMPLETED' then
    -- outright sales carry no costing worksheet, so nothing to approve
    if NEW.wo_type in ('NEW CYLINDER','REMAN CYLINDER','PARTS','SCRAP') then return NEW; end if;
    -- internal reman closes to stock (see fn_complete_to_stock, which bypasses)
    if NEW.wo_type = 'INTERNAL' then return NEW; end if;

    if coalesce(NEW.quote_status,'') <> 'Approved' then
      raise exception 'Gate 2: this Work Order cannot be invoiced until the Operations Director has approved the costing worksheet.';
    end if;
  end if;
  return NEW;
end $$;

drop trigger if exists trg_guard_invoice_approval on work_orders;
create trigger trg_guard_invoice_approval before update on work_orders
  for each row execute function app_guard_invoice_approval();

-- ---------------------------------------------------------------------------
-- B) Freeze the production cost at the moment of invoicing.
-- ---------------------------------------------------------------------------
create or replace function fn_freeze_production_cost(p_wo bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_cost numeric;
begin
  v_cost := fn_wo_actual_cost(p_wo);
  perform set_config('app.bypass_guard','on',true);
  update work_orders set production_cost = v_cost where id = p_wo;
  perform set_config('app.bypass_guard','off',true);
  perform app_audit('production_cost','work_order',p_wo::text,
    jsonb_build_object('production_cost', v_cost));
  return jsonb_build_object('work_order_id',p_wo,'production_cost',v_cost);
end $$;
grant execute on function fn_freeze_production_cost(bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- C) INTERNAL reman: close the job and receive the finished unit into stock
--    at its true build cost (labour + materials). Weighted average is applied
--    exactly as a normal receipt would.
-- ---------------------------------------------------------------------------
create or replace function fn_complete_to_stock(p_wo bigint, p_item_id bigint, p_qty numeric)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status  text; v_type text;
  v_cost    numeric; v_unit numeric(18,2);
  v_onhand  numeric(18,3); v_wac numeric(18,2);
  v_new_oh  numeric(18,3); v_new_wac numeric(18,2);
  v_ref     text;
begin
  if not app_has_any(array['Workshop Manager','Warehouse Manager','Accounting']) then
    raise exception 'Only the Workshop Manager, Warehouse Manager or Accounting can complete a job to stock.';
  end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be greater than zero.'; end if;

  select wo_status, wo_type into v_status, v_type from work_orders where id = p_wo;
  if not found then raise exception 'Work Order not found.'; end if;
  if v_status = 'COMPLETED' then raise exception 'This job is already closed.'; end if;

  v_cost := fn_wo_actual_cost(p_wo);
  v_unit := round(v_cost / p_qty, 2);

  select qty_on_hand, unit_cost into v_onhand, v_wac
    from inventory_items where id = p_item_id for update;
  if not found then raise exception 'Finished item not found in the catalogue.'; end if;
  v_onhand := coalesce(v_onhand,0); v_wac := coalesce(v_wac,0);

  v_new_oh  := v_onhand + p_qty;
  v_new_wac := case when v_new_oh > 0
                    then round((v_onhand * v_wac + p_qty * v_unit) / v_new_oh, 2)
                    else v_unit end;

  v_ref := fn_inv_next_ref('GRN');

  update inventory_items
     set qty_on_hand = v_new_oh, unit_cost = v_new_wac, updated_at = now()
   where id = p_item_id;

  insert into inv_txn(txn_type,item_id,qty,direction,unit_cost,line_value,
                      wac_after,on_hand_after,work_order_id,ref_no,note,created_by)
  values ('RECEIPT',p_item_id,p_qty,1,v_unit,round(p_qty*v_unit,2),
          v_new_wac,v_new_oh,p_wo,v_ref,
          'Internal reman completed to stock from work order',app_actor_email());

  perform set_config('app.bypass_guard','on',true);
  update work_orders
     set wo_status = 'COMPLETED',
         production_cost = v_cost,
         output_inventory_item = p_item_id,
         updated_at = now()
   where id = p_wo;
  perform set_config('app.bypass_guard','off',true);

  perform app_audit('complete_to_stock','work_order',p_wo::text,
    jsonb_build_object('item_id',p_item_id,'qty',p_qty,'unit_cost',v_unit,'total_cost',v_cost,'ref',v_ref));

  return jsonb_build_object('work_order_id',p_wo,'item_id',p_item_id,'qty',p_qty,
                            'unit_cost',v_unit,'total_cost',v_cost,'ref_no',v_ref);
end $$;
grant execute on function fn_complete_to_stock(bigint,bigint,numeric) to authenticated;

-- ============================================================================
-- End Step 45.
-- ============================================================================
