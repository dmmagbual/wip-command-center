-- ============================================================================
-- Step 29: SECURITY SPINE PART 2 — close the remaining wide-open tables.
--
-- sql/28 secured the money columns, quote lines, profiles and CRF. But 18 other
-- tables were still `using(true)`, including the ones that could unwind 28:
--   * app_settings  — holds the permission matrix itself + GST + rates
--   * inventory_items / labour_items / flat_rates — pricing that feeds quotes
--   * dar* / dat* / job_cards / dispatch / documents / actuals* — the repair
--     process (previously enforced in the browser only)
--   * customers, crf_photos, dar_photos
--
-- This migration gates every write to the Admin permission matrix (same rules
-- as the app), keeps VIEW open to all, requires the user be active, hardens
-- app_perm() against bad JSON, and extends the audit log to matrix + pricing.
--
-- REQUIRES sql/28 (uses its helper functions). SAFE TO RE-RUN.
-- Run in Supabase ▸ SQL Editor. Rollback: sql/29_rollback.sql
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Harden app_perm(): never let a malformed matrix JSON block all writes.
-- ---------------------------------------------------------------------------
create or replace function app_perm(area text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_json    jsonb;
  v_allowed text[];
begin
  if app_is_admin() then return true; end if;
  if not app_is_active() then return false; end if;

  begin
    select (value::jsonb) -> area into v_json
      from app_settings where key = 'repair_permissions';
  exception when others then
    v_json := null;                 -- corrupt JSON -> fall back to defaults
  end;

  if v_json is null or jsonb_typeof(v_json) <> 'array' then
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

  return app_roles() && v_allowed;
end $$;

-- Helper: does the caller hold any of these roles (and is active)? (for tables
-- whose owners don't map to a single matrix area, e.g. customers).
create or replace function app_has_any(p_roles text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select app_is_admin() or (app_is_active() and app_roles() && p_roles);
$$;

-- ---------------------------------------------------------------------------
-- 1. Matrix-area-gated tables: drop ALL existing policies, recreate a clean
--    set — read open to all; insert/update/delete require the area permission.
-- ---------------------------------------------------------------------------
do $$
declare
  r   record;
  pol record;
begin
  for r in select * from (values
      ('inventory_items','parts'),
      ('flat_rates','quote'),
      ('crf_photos','crf'),
      ('dat_disassembly','dat'),
      ('dat_disassembly_lines','dat'),
      ('dar','dar'),
      ('dar_components','dar'),
      ('dar_summary_lines','dar'),
      ('dar_findings','dar'),
      ('dar_photos','dar'),
      ('job_cards','stage'),
      ('actuals_labour','stage'),
      ('actuals_parts','parts'),
      ('dispatch','dispatch')
    ) as t(tbl, area)
  loop
    for pol in select policyname from pg_policies
               where schemaname='public' and tablename=r.tbl
    loop
      execute format('drop policy if exists %I on %I', pol.policyname, r.tbl);
    end loop;
    execute format('alter table %I enable row level security', r.tbl);
    execute format('create policy %I on %I for select to authenticated using (true)',
                   r.tbl||'_read', r.tbl);
    execute format('create policy %I on %I for insert to authenticated with check (app_perm(%L))',
                   r.tbl||'_ins', r.tbl, r.area);
    execute format('create policy %I on %I for update to authenticated using (app_perm(%L)) with check (app_perm(%L))',
                   r.tbl||'_upd', r.tbl, r.area, r.area);
    execute format('create policy %I on %I for delete to authenticated using (app_perm(%L))',
                   r.tbl||'_del', r.tbl, r.area);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Admin-only config/pricing: app_settings (holds the matrix!) + labour_items.
--    Read open (the app loads these for everyone); writes Admin only.
-- ---------------------------------------------------------------------------
do $$
declare r record; pol record;
begin
  for r in select unnest(array['app_settings','labour_items']) as tbl loop
    for pol in select policyname from pg_policies where schemaname='public' and tablename=r.tbl loop
      execute format('drop policy if exists %I on %I', pol.policyname, r.tbl);
    end loop;
    execute format('alter table %I enable row level security', r.tbl);
    execute format('create policy %I on %I for select to authenticated using (true)', r.tbl||'_read', r.tbl);
    execute format('create policy %I on %I for insert to authenticated with check (app_is_admin())', r.tbl||'_ins', r.tbl);
    execute format('create policy %I on %I for update to authenticated using (app_is_admin()) with check (app_is_admin())', r.tbl||'_upd', r.tbl);
    execute format('create policy %I on %I for delete to authenticated using (app_is_admin())', r.tbl||'_del', r.tbl);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. customers: add by Admin / Warehouse Manager / Storeman / Workshop Assistant
--    (matches the app). Delete Admin-only. View open.
-- ---------------------------------------------------------------------------
do $$
declare pol record;
begin
  for pol in select policyname from pg_policies where schemaname='public' and tablename='customers' loop
    execute format('drop policy if exists %I on customers', pol.policyname);
  end loop;
end $$;
alter table customers enable row level security;
create policy "customers_read" on customers for select to authenticated using (true);
create policy "customers_ins"  on customers for insert to authenticated
  with check ( app_has_any(array['Warehouse Manager','Storeman/Receiving','Workshop Assistant']) );
create policy "customers_upd"  on customers for update to authenticated
  using ( app_has_any(array['Warehouse Manager','Storeman/Receiving','Workshop Assistant']) )
  with check ( app_has_any(array['Warehouse Manager','Storeman/Receiving','Workshop Assistant']) );
create policy "customers_del"  on customers for delete to authenticated using ( app_is_admin() );

-- ---------------------------------------------------------------------------
-- 4. documents: any active user may attach/annotate; only Admin may delete
--    (invoice/CRF attachments are evidence — the app "voids" via update).
-- ---------------------------------------------------------------------------
do $$
declare pol record;
begin
  for pol in select policyname from pg_policies where schemaname='public' and tablename='documents' loop
    execute format('drop policy if exists %I on documents', pol.policyname);
  end loop;
end $$;
alter table documents enable row level security;
create policy "documents_read" on documents for select to authenticated using (true);
create policy "documents_ins"  on documents for insert to authenticated with check ( app_is_active() );
create policy "documents_upd"  on documents for update to authenticated using ( app_is_active() ) with check ( app_is_active() );
create policy "documents_del"  on documents for delete to authenticated using ( app_is_admin() );

-- ---------------------------------------------------------------------------
-- 5. Extend the audit log to matrix + pricing changes.
-- ---------------------------------------------------------------------------
create or replace function app_audit_settings() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if NEW.value is distinct from OLD.value then
    perform app_audit('setting_change', 'app_settings', NEW.key,
      jsonb_build_object('from', OLD.value, 'to', NEW.value));
  end if;
  return null;
end $$;
drop trigger if exists trg_audit_settings on app_settings;
create trigger trg_audit_settings after update on app_settings
  for each row execute function app_audit_settings();

create or replace function app_audit_inventory() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if NEW.unit_cost is distinct from OLD.unit_cost then
    perform app_audit('price_change', 'inventory_item', NEW.id::text,
      jsonb_build_object('sku', NEW.sku, 'from', OLD.unit_cost, 'to', NEW.unit_cost));
  end if;
  return null;
end $$;
drop trigger if exists trg_audit_inventory on inventory_items;
create trigger trg_audit_inventory after update on inventory_items
  for each row execute function app_audit_inventory();

create or replace function app_audit_labour() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if NEW.sell_rate is distinct from OLD.sell_rate or NEW.actual_rate is distinct from OLD.actual_rate then
    perform app_audit('rate_change', 'labour_item', NEW.id::text,
      jsonb_build_object('name', NEW.name,
                         'sell_from', OLD.sell_rate, 'sell_to', NEW.sell_rate,
                         'cost_from', OLD.actual_rate, 'cost_to', NEW.actual_rate));
  end if;
  return null;
end $$;
drop trigger if exists trg_audit_labour on labour_items;
create trigger trg_audit_labour after update on labour_items
  for each row execute function app_audit_labour();

-- ---------------------------------------------------------------------------
-- Done. Now every table enforces the matrix at the database, not just the UI.
-- Verify: as a Viewer, you cannot (via API or UI) change inventory prices,
-- the permission matrix, DAR/DAT/job cards/dispatch, or customers.
-- ---------------------------------------------------------------------------
