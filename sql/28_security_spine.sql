-- ============================================================================
-- Step 28: SECURITY SPINE (P0) — makes role/permission enforcement REAL.
--
-- Before this, every table policy was `using(true)`, so all role rules lived
-- only in the browser: any logged-in user could bypass them via the API.
-- This migration moves enforcement into the database:
--   * helper functions read the caller's roles + the Admin permission matrix
--   * profiles are locked down (no self-promotion, no reactivating yourself)
--   * work_orders money/status/invoice/dispatch/stage columns are guarded
--   * quote line items / approvals / revisions require the right role
--   * CRF edit + unlock rules are enforced server-side
--   * quote TOTALS are recomputed by the DB (client totals can't lie)
--   * an append-only audit_log records who changed money/status/roles
--
-- SAFE TO RE-RUN. Run in Supabase ▸ SQL Editor (as the default owner).
-- TEST with a non-admin (Viewer) login before trusting in production.
-- Rollback: sql/28_rollback.sql
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Transaction-local bypass flag (used by server-side recompute triggers so
--    they can write guarded columns without tripping the permission guard).
-- ---------------------------------------------------------------------------
create or replace function app_guard_bypass() returns boolean
language sql stable as $$
  select coalesce(current_setting('app.bypass_guard', true), '') = 'on';
$$;

-- ---------------------------------------------------------------------------
-- 1. Identity / role helpers (SECURITY DEFINER: read profiles bypassing RLS).
-- ---------------------------------------------------------------------------
create or replace function app_roles() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(p.roles, case when p.role is not null then array[p.role] else '{}' end)
  from profiles p where p.id = auth.uid();
$$;

create or replace function app_is_active() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_active from profiles where id = auth.uid()), false);
$$;

create or replace function app_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce('Admin' = any(app_roles()), false);
$$;

-- app_perm(area): Admin always true; otherwise must be active AND hold a role
-- listed for that area in app_settings.repair_permissions (JSON), falling back
-- to the same defaults the app ships with.
create or replace function app_perm(area text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_json    jsonb;
  v_allowed text[];
begin
  if app_is_admin() then return true; end if;
  if not app_is_active() then return false; end if;

  select (value::jsonb) -> area into v_json
    from app_settings where key = 'repair_permissions';

  if v_json is null then
    v_allowed := case area
      when 'crf'      then array['Storeman/Receiving','Warehouse Manager','Workshop Manager']
      when 'wo'       then array['Workshop Manager','Assistant Workshop Manager','Workshop Assistant','Storeman/Receiving']
      when 'quote'    then array['Workshop Manager','Assistant Workshop Manager']
      when 'approve'  then array['Operations Director']
      when 'dat'      then array['Workshop Manager','Assistant Workshop Manager','Workshop Assistant','Production Technician','Quality & Inspection']
      when 'dar'      then array['Workshop Manager','Assistant Workshop Manager','Quality & Inspection']
      when 'stage'    then array['Workshop Manager','Assistant Workshop Manager','Production Technician','Quality & Inspection']
      when 'dispatch' then array['Warehouse Manager','Warehouse - Dispatch','Storeman/Receiving','Workshop Manager']
      when 'parts'    then array['Warehouse Manager']
      when 'invoice'  then array['Warehouse Manager','Operations Director','Accounting']
      else array[]::text[] end;
  else
    select array(select jsonb_array_elements_text(v_json)) into v_allowed;
  end if;

  return app_roles() && v_allowed;   -- array overlap
end $$;

create or replace function app_actor_email() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select email from profiles where id = auth.uid()), auth.uid()::text);
$$;

-- ---------------------------------------------------------------------------
-- 2. profiles: kill privilege escalation + deactivation bypass.
--    Non-admins may edit ONLY their own row and may NOT change role/roles/
--    is_active. Admins may do anything. (Policy stays open; trigger enforces.)
-- ---------------------------------------------------------------------------
create or replace function app_guard_profiles() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if app_is_admin() then return NEW; end if;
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

drop trigger if exists trg_guard_profiles on profiles;
create trigger trg_guard_profiles before update on profiles
  for each row execute function app_guard_profiles();

-- ---------------------------------------------------------------------------
-- 3. work_orders: column-aware guard for money / approval / invoice /
--    dispatch / stage. Everything else stays writable by active users
--    (app-level rules still apply); Admin bypasses; recompute triggers bypass.
-- ---------------------------------------------------------------------------
create or replace function app_guard_work_orders() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if app_guard_bypass() or app_is_admin() then return NEW; end if;

  -- quote money columns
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

  -- approval columns / transitions
  if NEW.quote_locked is distinct from OLD.quote_locked
     or NEW.quote_approved_at is distinct from OLD.quote_approved_at
     or (NEW.quote_status is distinct from OLD.quote_status and NEW.quote_status in ('Approved','Rejected'))
  then
    if not app_perm('approve') then raise exception 'No permission to approve/reject the quote'; end if;
  end if;

  -- other quote_status transitions (submit / reopen / revise)
  if NEW.quote_status is distinct from OLD.quote_status and NEW.quote_status not in ('Approved','Rejected') then
    if not app_perm('quote') then raise exception 'No permission to change quote status'; end if;
  end if;

  -- invoicing columns
  if NEW.wo_status is distinct from OLD.wo_status
     or NEW.invoice_no is distinct from OLD.invoice_no
     or NEW.invoice_date is distinct from OLD.invoice_date
     or NEW.invoice_amount is distinct from OLD.invoice_amount
  then
    if not app_perm('invoice') then raise exception 'No permission to invoice'; end if;
  end if;

  -- dispatch columns
  if NEW.delivery_date is distinct from OLD.delivery_date
     or NEW.delivery_address is distinct from OLD.delivery_address
     or NEW.delivery_docket_no is distinct from OLD.delivery_docket_no
     or NEW.delivery_method is distinct from OLD.delivery_method
     or NEW.dispatch_date is distinct from OLD.dispatch_date
     or NEW.released_by is distinct from OLD.released_by
  then
    if not app_perm('dispatch') then raise exception 'No permission for packing & dispatch'; end if;
  end if;

  -- production stage
  if NEW.stage is distinct from OLD.stage then
    if not app_perm('stage') then raise exception 'No permission to change the stage'; end if;
  end if;

  return NEW;
end $$;

drop trigger if exists trg_guard_work_orders on work_orders;
create trigger trg_guard_work_orders before update on work_orders
  for each row execute function app_guard_work_orders();

-- work_orders INSERT (create WO) requires the 'wo' permission; DELETE Admin-only.
drop policy if exists "authenticated insert" on work_orders;
drop policy if exists "wo insert perm" on work_orders;
create policy "wo insert perm" on work_orders for insert to authenticated
  with check ( app_perm('wo') );
drop policy if exists "authenticated delete" on work_orders;
drop policy if exists "wo delete admin" on work_orders;
create policy "wo delete admin" on work_orders for delete to authenticated
  using ( app_is_admin() );

-- ---------------------------------------------------------------------------
-- 4. Quote line items / approvals / revisions: view open, writes role-gated.
-- ---------------------------------------------------------------------------
-- quote_labour_lines
drop policy if exists "authenticated all quote_labour_lines" on quote_labour_lines;
drop policy if exists "qll read" on quote_labour_lines;
create policy "qll read"   on quote_labour_lines for select to authenticated using (true);
drop policy if exists "qll insert" on quote_labour_lines;
create policy "qll insert" on quote_labour_lines for insert to authenticated with check ( app_perm('quote') );
drop policy if exists "qll update" on quote_labour_lines;
create policy "qll update" on quote_labour_lines for update to authenticated using ( app_perm('quote') ) with check ( app_perm('quote') );
drop policy if exists "qll delete" on quote_labour_lines;
create policy "qll delete" on quote_labour_lines for delete to authenticated using ( app_perm('quote') );

-- quote_parts_lines
drop policy if exists "authenticated all quote_parts_lines" on quote_parts_lines;
drop policy if exists "qpl read" on quote_parts_lines;
create policy "qpl read"   on quote_parts_lines for select to authenticated using (true);
drop policy if exists "qpl insert" on quote_parts_lines;
create policy "qpl insert" on quote_parts_lines for insert to authenticated with check ( app_perm('quote') );
drop policy if exists "qpl update" on quote_parts_lines;
create policy "qpl update" on quote_parts_lines for update to authenticated using ( app_perm('quote') ) with check ( app_perm('quote') );
drop policy if exists "qpl delete" on quote_parts_lines;
create policy "qpl delete" on quote_parts_lines for delete to authenticated using ( app_perm('quote') );

-- quote_flat_fees
drop policy if exists "authenticated all quote_flat_fees" on quote_flat_fees;
drop policy if exists "qff read" on quote_flat_fees;
create policy "qff read"   on quote_flat_fees for select to authenticated using (true);
drop policy if exists "qff insert" on quote_flat_fees;
create policy "qff insert" on quote_flat_fees for insert to authenticated with check ( app_perm('quote') );
drop policy if exists "qff update" on quote_flat_fees;
create policy "qff update" on quote_flat_fees for update to authenticated using ( app_perm('quote') ) with check ( app_perm('quote') );
drop policy if exists "qff delete" on quote_flat_fees;
create policy "qff delete" on quote_flat_fees for delete to authenticated using ( app_perm('quote') );

-- quote_approvals: insert requires 'approve'
drop policy if exists "authenticated insert quote_approvals" on quote_approvals;
drop policy if exists "qap insert" on quote_approvals;
create policy "qap insert" on quote_approvals for insert to authenticated with check ( app_perm('approve') );

-- quote_revisions: insert requires 'quote'
drop policy if exists "authenticated insert quote_revisions" on quote_revisions;
drop policy if exists "qrev insert" on quote_revisions;
create policy "qrev insert" on quote_revisions for insert to authenticated with check ( app_perm('quote') );

-- ---------------------------------------------------------------------------
-- 5. CRF: insert requires 'crf'; converted rows are locked unless Admin
--    unlocked them; only Admin may toggle edit_unlocked. (Trigger-enforced.)
-- ---------------------------------------------------------------------------
create or replace function app_guard_crf() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if app_guard_bypass() or app_is_admin() then return NEW; end if;

  if TG_OP = 'INSERT' then
    if not app_perm('crf') then raise exception 'No permission to create a CRF'; end if;
    return NEW;
  end if;

  -- UPDATE
  if not app_perm('crf') then raise exception 'No permission to edit a CRF'; end if;
  if NEW.edit_unlocked is distinct from OLD.edit_unlocked then
    raise exception 'Only an Admin can lock/unlock a CRF';
  end if;
  if OLD.status = 'Converted' and not coalesce(OLD.edit_unlocked, false) then
    raise exception 'This CRF is converted to a WO — an Admin must unlock it first';
  end if;
  return NEW;
end $$;

drop trigger if exists trg_guard_crf on crf;
create trigger trg_guard_crf before insert or update on crf
  for each row execute function app_guard_crf();

-- ---------------------------------------------------------------------------
-- 6. Authoritative quote totals: recomputed by the DB whenever quote lines
--    change, so the browser can no longer store wrong totals. Bypasses the
--    work_orders guard via the transaction-local flag.
-- ---------------------------------------------------------------------------
create or replace function app_recalc_wo_totals(p_wo bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_lab numeric(18,2); v_fee numeric(18,2); v_parts numeric(18,2);
  v_before numeric(18,2); v_gstpct numeric(9,4); v_gst numeric(18,2);
  v_labcost numeric(18,2); v_partcost numeric(18,2); v_totcost numeric(18,2);
begin
  select coalesce(sum(amount),0) into v_lab   from quote_labour_lines where work_order_id = p_wo;
  select coalesce(sum(amount),0) into v_fee   from quote_flat_fees    where work_order_id = p_wo;
  select coalesce(sum(case when coalesce(flat_rate,false) then 0 else line_total end),0) into v_parts
         from quote_parts_lines where work_order_id = p_wo;
  select coalesce(sum(cost_amount),0) into v_labcost from quote_labour_lines where work_order_id = p_wo;
  select coalesce(sum(coalesce(qty,0)*coalesce(unit_cost,0)),0) into v_partcost from quote_parts_lines where work_order_id = p_wo;

  select coalesce(gst_pct,0) into v_gstpct from work_orders where id = p_wo;
  v_before  := v_lab + v_fee + v_parts;
  v_gst     := round(v_before * coalesce(v_gstpct,0), 2);
  v_totcost := v_labcost + v_partcost;

  perform set_config('app.bypass_guard', 'on', true);   -- allow guarded write
  update work_orders set
    quote_subtotal_labour   = v_lab,
    quote_subtotal_flatfees = v_fee,
    quote_subtotal_parts    = v_parts,
    quote_gst_amount        = v_gst,
    quoted_amount           = v_before + v_gst,
    quote_total_cost        = v_totcost,
    quote_margin            = v_before - v_totcost,
    updated_at              = now()
  where id = p_wo;
  perform set_config('app.bypass_guard', 'off', true);
end $$;

create or replace function app_trg_recalc_totals() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform app_recalc_wo_totals( coalesce(NEW.work_order_id, OLD.work_order_id) );
  return null;
end $$;

drop trigger if exists trg_recalc_qll on quote_labour_lines;
create trigger trg_recalc_qll after insert or update or delete on quote_labour_lines
  for each row execute function app_trg_recalc_totals();
drop trigger if exists trg_recalc_qpl on quote_parts_lines;
create trigger trg_recalc_qpl after insert or update or delete on quote_parts_lines
  for each row execute function app_trg_recalc_totals();
drop trigger if exists trg_recalc_qff on quote_flat_fees;
create trigger trg_recalc_qff after insert or update or delete on quote_flat_fees
  for each row execute function app_trg_recalc_totals();

-- ---------------------------------------------------------------------------
-- 7. Append-only audit log (who changed money / status / roles / CRF locks).
-- ---------------------------------------------------------------------------
create table if not exists audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor_id   uuid,
  actor      text,
  action     text not null,
  entity     text not null,
  entity_id  text,
  details    jsonb
);
alter table audit_log enable row level security;
drop policy if exists "audit read admin" on audit_log;
create policy "audit read admin" on audit_log for select to authenticated using ( app_is_admin() );
-- no insert/update/delete policy: only SECURITY DEFINER triggers write it.

create or replace function app_audit(p_action text, p_entity text, p_entity_id text, p_details jsonb)
returns void language sql security definer set search_path = public as $$
  insert into audit_log(actor_id, actor, action, entity, entity_id, details)
  values (auth.uid(), app_actor_email(), p_action, p_entity, p_entity_id, p_details);
$$;

create or replace function app_audit_work_orders() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if NEW.quote_status is distinct from OLD.quote_status then
    perform app_audit('quote_status', 'work_order', NEW.id::text,
      jsonb_build_object('from', OLD.quote_status, 'to', NEW.quote_status)); end if;
  if NEW.wo_status is distinct from OLD.wo_status then
    perform app_audit('wo_status', 'work_order', NEW.id::text,
      jsonb_build_object('from', OLD.wo_status, 'to', NEW.wo_status)); end if;
  if NEW.invoice_no is distinct from OLD.invoice_no then
    perform app_audit('invoiced', 'work_order', NEW.id::text,
      jsonb_build_object('invoice_no', NEW.invoice_no, 'amount', NEW.invoice_amount)); end if;
  if NEW.quoted_amount is distinct from OLD.quoted_amount then
    perform app_audit('quote_total', 'work_order', NEW.id::text,
      jsonb_build_object('from', OLD.quoted_amount, 'to', NEW.quoted_amount)); end if;
  return null;
end $$;
drop trigger if exists trg_audit_work_orders on work_orders;
create trigger trg_audit_work_orders after update on work_orders
  for each row execute function app_audit_work_orders();

create or replace function app_audit_profiles() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if NEW.roles is distinct from OLD.roles or NEW.role is distinct from OLD.role then
    perform app_audit('roles_change', 'profile', NEW.id::text,
      jsonb_build_object('from', OLD.roles, 'to', NEW.roles)); end if;
  if NEW.is_active is distinct from OLD.is_active then
    perform app_audit('active_change', 'profile', NEW.id::text,
      jsonb_build_object('to', NEW.is_active)); end if;
  return null;
end $$;
drop trigger if exists trg_audit_profiles on profiles;
create trigger trg_audit_profiles after update on profiles
  for each row execute function app_audit_profiles();

create or replace function app_audit_crf() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if NEW.edit_unlocked is distinct from OLD.edit_unlocked then
    perform app_audit('crf_unlock', 'crf', NEW.id::text,
      jsonb_build_object('unlocked', NEW.edit_unlocked)); end if;
  return null;
end $$;
drop trigger if exists trg_audit_crf on crf;
create trigger trg_audit_crf after update on crf
  for each row execute function app_audit_crf();

-- ---------------------------------------------------------------------------
-- Done. Verify: log in as a Viewer and confirm you CANNOT change a price,
-- invoice, approve a quote, or edit your own roles; Admin still can.
-- ---------------------------------------------------------------------------
