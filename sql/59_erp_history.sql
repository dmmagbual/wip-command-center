-- ============================================================================
-- Step 59: ERP HISTORY on work orders (RRSC integration, Phase 1).
--
-- Past jobs loaded from NetSuite sales order lines are stored as ordinary,
-- completed work orders so the register, part-number history and prior-WO
-- links work across old and new jobs. Each keeps where it came from:
--   source     APP (opened in this app) or ERP_HISTORY (loaded from NetSuite)
--   erp_so_no  the NetSuite sales order number
--   erp_line   the sales order line, when the export has one
--   erp_unit   1..n when one line carried more than one unit
-- These four are fixed once the row exists (Admin correction only).
-- The same SO line + unit can only be loaded once.
-- Requires 56. SAFE TO RE-RUN.
-- ============================================================================

alter table work_orders
  add column if not exists source    text not null default 'APP',
  add column if not exists erp_so_no text,
  add column if not exists erp_line  text,
  add column if not exists erp_unit  int;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_source') then
    alter table work_orders add constraint ck_wo_source check (source in ('APP','ERP_HISTORY'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_erp_unit') then
    alter table work_orders add constraint ck_wo_erp_unit check (erp_unit is null or erp_unit >= 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_history_has_so') then
    alter table work_orders add constraint ck_wo_history_has_so check (source <> 'ERP_HISTORY' or erp_so_no is not null);
  end if;
end $$;

create unique index if not exists uq_wo_erp_line
  on work_orders (erp_so_no, coalesce(erp_line, ''), coalesce(erp_unit, 1))
  where erp_so_no is not null;
create index if not exists ix_wo_source on work_orders(source);

create or replace function app_wo_erp_lock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (NEW.source, NEW.erp_so_no, NEW.erp_line, NEW.erp_unit)
     is distinct from (OLD.source, OLD.erp_so_no, OLD.erp_line, OLD.erp_unit)
     and not (auth.uid() is null or app_is_admin()) then
    raise exception 'The ERP source fields are fixed once the work order exists.';
  end if;
  return NEW;
end $$;

drop trigger if exists trg_wo_erp_lock on work_orders;
create trigger trg_wo_erp_lock before update on work_orders
  for each row execute function app_wo_erp_lock();
