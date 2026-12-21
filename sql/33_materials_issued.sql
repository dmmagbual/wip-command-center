-- ============================================================================
-- Step 33 (Phase 1): MATERIALS ISSUED — imported from the standalone inventory
-- app. The standalone app stays the single system of record for stock; WIP only
-- stores the per-WO issuance SNAPSHOT for actual-vs-estimate variance.
--
--   * wo_materials_issued  = the imported summary lines for a WO (replace-per-WO)
--   * work_orders.materials_issued_na / _at = step state (N/A flag, last import)
--   * Guard: no issuance rows may be added/changed once the WO is INVOICED.
--   * Writes limited to Warehouse Manager + Accounting + Admin.
--
-- Requires sql/28 + sql/29 (uses app_is_admin / app_has_any). SAFE TO RE-RUN.
-- Nothing visible changes yet — this is the data foundation.
-- ============================================================================

alter table work_orders
  add column if not exists materials_issued_na boolean not null default false,
  add column if not exists materials_issued_at timestamptz;

create table if not exists wo_materials_issued (
  id            bigint generated always as identity primary key,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  pn            text,                       -- part / SKU
  description   text not null,
  qty           numeric(18,3) not null default 0,
  unit_cost     numeric(18,2) not null default 0,   -- weighted-avg cost from the standalone app
  line_total    numeric(18,2) generated always as (round(coalesce(qty,0)*coalesce(unit_cost,0),2)) stored,
  imported_by   text,
  imported_at   timestamptz not null default now()
);
create index if not exists idx_wmi_wo on wo_materials_issued(work_order_id);

alter table wo_materials_issued enable row level security;

drop policy if exists "wmi read" on wo_materials_issued;
create policy "wmi read" on wo_materials_issued for select to authenticated using (true);

drop policy if exists "wmi ins" on wo_materials_issued;
create policy "wmi ins" on wo_materials_issued for insert to authenticated
  with check ( app_has_any(array['Warehouse Manager','Accounting']) );

drop policy if exists "wmi upd" on wo_materials_issued;
create policy "wmi upd" on wo_materials_issued for update to authenticated
  using ( app_has_any(array['Warehouse Manager','Accounting']) )
  with check ( app_has_any(array['Warehouse Manager','Accounting']) );

drop policy if exists "wmi del" on wo_materials_issued;
create policy "wmi del" on wo_materials_issued for delete to authenticated
  using ( app_has_any(array['Warehouse Manager','Accounting']) );

-- Hard lock: once the WO is invoiced (COMPLETED), issuance rows can't change.
-- Admin and backend (SQL editor / service) may still correct.
create or replace function app_guard_wmi() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_status text; v_wo bigint;
begin
  if auth.uid() is null or app_is_admin() then return coalesce(NEW, OLD); end if;
  v_wo := coalesce(NEW.work_order_id, OLD.work_order_id);
  select wo_status into v_status from work_orders where id = v_wo;
  if v_status = 'COMPLETED' then
    raise exception 'This Work Order is invoiced — materials issued can no longer be changed.';
  end if;
  return coalesce(NEW, OLD);
end $$;

drop trigger if exists trg_guard_wmi on wo_materials_issued;
create trigger trg_guard_wmi before insert or update or delete on wo_materials_issued
  for each row execute function app_guard_wmi();

-- Audit: log each materials-issued import/change reference (light).
create or replace function app_audit_wmi() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform app_audit('materials_issued', 'work_order',
    coalesce(NEW.work_order_id, OLD.work_order_id)::text,
    jsonb_build_object('op', TG_OP, 'pn', coalesce(NEW.pn, OLD.pn), 'qty', coalesce(NEW.qty, OLD.qty)));
  return coalesce(NEW, OLD);
end $$;
drop trigger if exists trg_audit_wmi on wo_materials_issued;
create trigger trg_audit_wmi after insert or delete on wo_materials_issued
  for each row execute function app_audit_wmi();
