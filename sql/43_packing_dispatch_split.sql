-- ============================================================================
-- Step 43: SPLIT PACKING FROM DISPATCH — closes the Gate 3 bypass.
--
-- THE HOLE: exportDeliveryDocket() had no gate, and lived in the "Packing &
-- Dispatch" stage which runs BEFORE Invoicing. So the document authorising
-- goods to leave could be printed before an invoice existed.
--
-- THE FIX:
--   * Stage "Packing & Dispatch" becomes "Packing" (packing slip only) and now
--     runs AFTER Final Inspection: ... Painting -> Final Inspection -> Packing
--     -> Invoicing.
--   * Dispatch is no longer a stage. It is an action on an INVOICED work order,
--     driven from the new "Pending Delivery" tab of the WIP Register.
--   * Two-step release: generating the Delivery Docket marks the job
--     DISPATCHED (awaiting signed docket); Mark Delivered records the true
--     delivery date from the signed copy.
--   * A trigger refuses to write dispatch/docket details unless the work order
--     is invoiced, so the gate holds even against direct API calls.
--
-- Requires sql/28 + sql/29 + sql/42. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Rename the stage everywhere it is stored as text.
-- ---------------------------------------------------------------------------
update job_cards    set stage = 'Packing' where stage = 'Packing & Dispatch';

-- Keep the labour item aligned with the stage name, or the rate lookup breaks
-- again and hours silently cost 0 (the bug fixed in sql/42).
update labour_items set name = 'Packing'
 where name = 'Packing & Dispatch'
   and not exists (select 1 from labour_items l2 where l2.name = 'Packing');

-- Make sure both end-stages have a labour item with a real cost rate.
insert into labour_items (name, default_rate, sort_order)
select v.name, v.rate, v.sort from (values
  ('Packing',          80, 12),
  ('Final Inspection', 90, 11)
) as v(name, rate, sort)
where not exists (select 1 from labour_items l where l.name = v.name);

update labour_items set actual_rate = coalesce(actual_rate, default_rate) where actual_rate is null;

update job_cards jc set section_rate = li.actual_rate
  from labour_items li
 where li.name = jc.stage
   and coalesce(jc.hours,0) > 0
   and coalesce(jc.section_rate,0) = 0
   and coalesce(li.actual_rate,0) > 0;

-- ---------------------------------------------------------------------------
-- 2. Track the dispatch step on the work order.
--    dispatched_at = docket generated / goods released, awaiting signed docket
--    delivery_date = confirmed delivered (from the signed docket)
-- ---------------------------------------------------------------------------
alter table work_orders
  add column if not exists dispatched_at timestamptz,
  add column if not exists dispatched_by text;

-- ---------------------------------------------------------------------------
-- 3. THE GATE: no dispatch/docket details before the work order is invoiced.
--    Packing fields stay open; only the release side is locked.
-- ---------------------------------------------------------------------------
create or replace function app_guard_dispatch() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  if auth.uid() is null or app_is_admin() then return NEW; end if;

  -- only check when a dispatch/release field is actually being set
  if NEW.delivery_docket_no is null and NEW.dispatch_date is null
     and NEW.released_by is null and NEW.received_by is null then
    return NEW;
  end if;

  if TG_OP = 'UPDATE'
     and NEW.delivery_docket_no is not distinct from OLD.delivery_docket_no
     and NEW.dispatch_date      is not distinct from OLD.dispatch_date
     and NEW.released_by        is not distinct from OLD.released_by
     and NEW.received_by        is not distinct from OLD.received_by then
    return NEW;   -- nothing on the release side changed
  end if;

  select wo_status into v_status from work_orders where id = NEW.work_order_id;
  if coalesce(v_status,'') <> 'COMPLETED' then
    raise exception 'Gate 3: this Work Order is not invoiced yet — the Delivery Docket and dispatch details cannot be recorded until it is.';
  end if;
  return NEW;
end $$;

drop trigger if exists trg_guard_dispatch on dispatch;
create trigger trg_guard_dispatch before insert or update on dispatch
  for each row execute function app_guard_dispatch();

-- ---------------------------------------------------------------------------
-- 4. Record the release. Marks the job DISPATCHED (awaiting signed docket).
--    Refuses if the work order is not invoiced.
-- ---------------------------------------------------------------------------
create or replace function fn_mark_dispatched(p_wo bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  if not app_perm('dispatch') then
    raise exception 'You do not have permission to dispatch work orders.';
  end if;
  select wo_status into v_status from work_orders where id = p_wo;
  if not found then raise exception 'Work Order not found.'; end if;
  if coalesce(v_status,'') <> 'COMPLETED' then
    raise exception 'Gate 3: invoice this Work Order before generating the Delivery Docket.';
  end if;

  update work_orders
     set dispatched_at = coalesce(dispatched_at, now()),
         dispatched_by = coalesce(dispatched_by, app_actor_email())
   where id = p_wo;

  perform app_audit('dispatched','work_order',p_wo::text,
    jsonb_build_object('at', now()));

  return jsonb_build_object('work_order_id', p_wo, 'dispatched', true);
end $$;

grant execute on function fn_mark_dispatched(bigint) to authenticated;

-- ============================================================================
-- End Step 43.
-- ============================================================================
