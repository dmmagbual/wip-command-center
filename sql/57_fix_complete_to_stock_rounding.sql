-- ============================================================================
-- Step 57: FIX rounding loss in fn_complete_to_stock (from 45).
--
-- Before: unit cost was rounded first and the receipt value was qty x rounded
-- unit cost, so cents went missing. Example: production cost PGK 1,000.00 for
-- 3 units posted 3 x 333.33 = PGK 999.99 into stock.
-- Now: the receipt value is the full production cost (rounded once, to 2 dp),
-- and the new weighted-average cost is worked out from that full value.
-- unit_cost on the ledger line stays the rounded per-unit figure for display.
-- Nothing else changes. SAFE TO RE-RUN.
-- ============================================================================
create or replace function fn_complete_to_stock(p_wo bigint, p_item_id bigint, p_qty numeric)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status  text; v_type text;
  v_cost    numeric; v_unit numeric(18,2); v_value numeric(18,2);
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
  v_value := round(v_cost, 2);
  if v_value < 0 then raise exception 'Production cost is negative (%). Check the job actuals first.', v_value; end if;
  v_unit  := round(v_value / p_qty, 2);

  select qty_on_hand, unit_cost into v_onhand, v_wac
    from inventory_items where id = p_item_id for update;
  if not found then raise exception 'Finished item not found in the catalogue.'; end if;
  v_onhand := coalesce(v_onhand,0); v_wac := coalesce(v_wac,0);

  v_new_oh  := v_onhand + p_qty;
  v_new_wac := case when v_new_oh > 0
                    then round((v_onhand * v_wac + v_value) / v_new_oh, 2)
                    else v_unit end;

  v_ref := fn_inv_next_ref('GRN');

  update inventory_items
     set qty_on_hand = v_new_oh, unit_cost = v_new_wac, updated_at = now()
   where id = p_item_id;

  insert into inv_txn(txn_type,item_id,qty,direction,unit_cost,line_value,
                      wac_after,on_hand_after,work_order_id,ref_no,note,created_by)
  values ('RECEIPT',p_item_id,p_qty,1,v_unit,v_value,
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
