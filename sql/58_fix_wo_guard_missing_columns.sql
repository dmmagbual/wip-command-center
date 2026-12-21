-- ============================================================================
-- Step 58: FIX the work order guard (from 28 / 30).
--
-- The guard compared NEW/OLD values of delivery_address, delivery_docket_no,
-- delivery_method, dispatch_date, released_by and stage. None of those columns
-- exist on work_orders (the dispatch fields live in the dispatch table, which
-- has its own guard from 43). PL/pgSQL fails at run time with
--   record "new" has no field "delivery_address"
-- so EVERY update to a work order by anyone who is not an Admin was refused.
-- Admins never reached that line, which is why it went unnoticed.
--
-- The rules are unchanged otherwise. Dispatch fields that are on work_orders
-- (dispatched_at, dispatched_by) need the dispatch permission; delivery_date
-- needs dispatch or invoice (Mark Delivered is an Accounting action in the app).
-- SAFE TO RE-RUN.
-- ============================================================================

create or replace function app_guard_work_orders() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or app_guard_bypass() or app_is_admin() then return NEW; end if;

  if ( NEW.quote_subtotal_labour, NEW.quote_subtotal_flatfees, NEW.quote_subtotal_parts,
       NEW.quote_gst_amount, NEW.quoted_amount, NEW.quote_total_cost, NEW.quote_margin,
       NEW.currency, NEW.gst_pct )
     is distinct from
     ( OLD.quote_subtotal_labour, OLD.quote_subtotal_flatfees, OLD.quote_subtotal_parts,
       OLD.quote_gst_amount, OLD.quoted_amount, OLD.quote_total_cost, OLD.quote_margin,
       OLD.currency, OLD.gst_pct )
  then
    if not app_perm('quote') then raise exception 'No permission to edit the costing worksheet'; end if;
  end if;
  if NEW.quote_locked is distinct from OLD.quote_locked
     or NEW.quote_approved_at is distinct from OLD.quote_approved_at
     or (NEW.quote_status is distinct from OLD.quote_status and NEW.quote_status in ('Approved','Rejected'))
  then
    if not app_perm('approve') then raise exception 'No permission to approve/reject the quote'; end if;
  end if;
  if NEW.quote_status is distinct from OLD.quote_status and NEW.quote_status not in ('Approved','Rejected') then
    if not app_perm('quote') then raise exception 'No permission to change quote status'; end if;
  end if;
  if NEW.wo_status is distinct from OLD.wo_status
     or NEW.invoice_no is distinct from OLD.invoice_no
     or NEW.invoice_date is distinct from OLD.invoice_date
     or NEW.invoice_amount is distinct from OLD.invoice_amount
  then
    if not app_perm('invoice') then raise exception 'No permission to invoice'; end if;
  end if;
  if NEW.dispatched_at is distinct from OLD.dispatched_at
     or NEW.dispatched_by is distinct from OLD.dispatched_by
  then
    if not app_perm('dispatch') then raise exception 'No permission for packing & dispatch'; end if;
  end if;
  -- Unit identity and workshop (54, 55): Work Order permission.
  if (NEW.workshop_id, NEW.product_type_id, NEW.drawing_id, NEW.machine_model_id, NEW.machine_sn,
      NEW.fleet_no, NEW.product_sn, NEW.product_hours, NEW.customer_description, NEW.work_scope,
      NEW.prior_wo_id)
     is distinct from
     (OLD.workshop_id, OLD.product_type_id, OLD.drawing_id, OLD.machine_model_id, OLD.machine_sn,
      OLD.fleet_no, OLD.product_sn, OLD.product_hours, OLD.customer_description, OLD.work_scope,
      OLD.prior_wo_id)
  then
    if not app_perm('wo') then raise exception 'No permission to edit the unit identity'; end if;
  end if;
  if NEW.delivery_date is distinct from OLD.delivery_date then
    if not (app_perm('dispatch') or app_perm('invoice')) then
      raise exception 'No permission to confirm delivery';
    end if;
  end if;
  return NEW;
end $$;
