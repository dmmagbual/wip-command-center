-- ============================================================================
-- Step 30: let trusted backend contexts (Supabase SQL Editor, service role,
-- dashboard) bypass the guards, and re-assert your Admin account.
--
-- Problem: the guards in sql/28 use auth.uid(), which is NULL in the SQL Editor
-- and for the service role. That made the profiles guard reject ANY update run
-- from the dashboard/SQL Editor ("Not allowed to edit another user's profile"),
-- so an Admin could get stranded. Fix: when auth.uid() is NULL (backend), allow.
--
-- Requires sql/28. SAFE TO RE-RUN.
-- ============================================================================

-- profiles guard: allow backend (no JWT) + Admin; block non-admin role/active edits
create or replace function app_guard_profiles() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or app_is_admin() then return NEW; end if;  -- backend or Admin
  if NEW.id <> auth.uid() then
    raise exception 'Not allowed to edit another user''s profile';
  end if;
  if NEW.roles     is distinct from OLD.roles
     or NEW.role   is distinct from OLD.role
     or NEW.is_active is distinct from OLD.is_active then
    raise exception 'Only an Admin can change roles or active status';
  end if;
  return NEW;
end $$;

-- work_orders guard: same backend bypass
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
  if NEW.delivery_date is distinct from OLD.delivery_date
     or NEW.delivery_address is distinct from OLD.delivery_address
     or NEW.delivery_docket_no is distinct from OLD.delivery_docket_no
     or NEW.delivery_method is distinct from OLD.delivery_method
     or NEW.dispatch_date is distinct from OLD.dispatch_date
     or NEW.released_by is distinct from OLD.released_by
  then
    if not app_perm('dispatch') then raise exception 'No permission for packing & dispatch'; end if;
  end if;
  if NEW.stage is distinct from OLD.stage then
    if not app_perm('stage') then raise exception 'No permission to change the stage'; end if;
  end if;
  return NEW;
end $$;

-- crf guard: same backend bypass
create or replace function app_guard_crf() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or app_guard_bypass() or app_is_admin() then return NEW; end if;
  if TG_OP = 'INSERT' then
    if not app_perm('crf') then raise exception 'No permission to create a CRF'; end if;
    return NEW;
  end if;
  if not app_perm('crf') then raise exception 'No permission to edit a CRF'; end if;
  if NEW.edit_unlocked is distinct from OLD.edit_unlocked then
    raise exception 'Only an Admin can lock/unlock a CRF';
  end if;
  if OLD.status = 'Converted' and not coalesce(OLD.edit_unlocked, false) then
    raise exception 'This CRF is converted to a WO — an Admin must unlock it first';
  end if;
  return NEW;
end $$;

-- ---------------------------------------------------------------------------
-- Re-assert your Admin account. EDIT the email if your admin login differs.
-- (Runs after the fix above, so it will not be blocked.)
-- ---------------------------------------------------------------------------
update profiles
   set roles = array['Admin'], role = 'Admin', is_active = true
 where email ilike 'danilomagbual@gmail.com';

-- Check the result:
-- select id, email, role, roles, is_active from profiles order by email;
