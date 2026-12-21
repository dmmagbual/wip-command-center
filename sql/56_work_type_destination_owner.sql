-- ============================================================================
-- Step 56: WORK TYPE, DESTINATION and OWNER (RRSC integration, Phase 1).
--
-- work_type tells the commercial story of the unit:
--   NEW, REMAN, REPAIR, CORE, EXCHANGE, COMPONENT, WARRANTY  (RRSC list)
--   SCRAP                                                     (scrap sale, kept
--                                                              from this app)
-- wo_type (from 41) still drives the stage routing and is unchanged. Each
-- wo_type allows only the work types that make sense for it:
--
--   wo_type          allowed work_type        default   planned destination
--   STANDARD         REPAIR, COMPONENT        REPAIR    CUSTOMER
--   WARRANTY         WARRANTY                 WARRANTY  CUSTOMER
--   INTERNAL         REMAN, CORE              REMAN     STOCK
--   FABRICATION      NEW                      NEW       CUSTOMER or STOCK
--   NEW CYLINDER     NEW                      NEW       CUSTOMER or CONSIGN
--   REMAN CYLINDER   REMAN, EXCHANGE          REMAN     CUSTOMER or CONSIGN
--   PARTS            COMPONENT                COMPONENT CUSTOMER or CONSIGN
--   SCRAP            SCRAP                    SCRAP     CUSTOMER
--
-- planned_destination is fixed when the WO is opened. Only an Admin can correct
-- it afterwards, and the correction is audited.
-- current_destination is the live target. When it differs from planned, the
-- WO carries destination_changed = true (the exception flag).
-- owner is worked out from work type and wo_type. Nobody types it.
-- work_type is fixed once the WO is opened (Admin correction, audited). A
-- Repair that becomes a Core will go through its own posting function once
-- the accounting rule (decision D4) is agreed.
--
-- Requires 55. SAFE TO RE-RUN.
-- ============================================================================

alter table work_orders
  add column if not exists work_type           text,
  add column if not exists planned_destination text,
  add column if not exists current_destination text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_work_type') then
    alter table work_orders add constraint ck_wo_work_type check (work_type in
      ('NEW','REMAN','REPAIR','CORE','EXCHANGE','COMPONENT','WARRANTY','SCRAP'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_planned_dest') then
    alter table work_orders add constraint ck_wo_planned_dest check (planned_destination in ('CUSTOMER','STOCK','CONSIGN'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_current_dest') then
    alter table work_orders add constraint ck_wo_current_dest check (current_destination in ('CUSTOMER','STOCK','CONSIGN'));
  end if;
end $$;

-- Allowed combinations live in one table so the app and the database agree.
create table if not exists wo_type_rules (
  wo_type          text not null,
  work_type        text not null,
  is_default       boolean not null default false,
  destinations     text[] not null,
  default_dest     text not null,
  owner            text not null check (owner in ('CUSTOMER','AKALIKO')),
  primary key (wo_type, work_type)
);

insert into wo_type_rules(wo_type, work_type, is_default, destinations, default_dest, owner) values
  ('STANDARD',       'REPAIR',    true,  array['CUSTOMER'],            'CUSTOMER', 'CUSTOMER'),
  ('STANDARD',       'COMPONENT', false, array['CUSTOMER'],            'CUSTOMER', 'CUSTOMER'),
  ('WARRANTY',       'WARRANTY',  true,  array['CUSTOMER'],            'CUSTOMER', 'CUSTOMER'),
  ('INTERNAL',       'REMAN',     true,  array['STOCK'],               'STOCK',    'AKALIKO'),
  ('INTERNAL',       'CORE',      false, array['STOCK'],               'STOCK',    'AKALIKO'),
  ('FABRICATION',    'NEW',       true,  array['CUSTOMER','STOCK'],    'CUSTOMER', 'AKALIKO'),
  ('NEW CYLINDER',   'NEW',       true,  array['CUSTOMER','CONSIGN'],  'CUSTOMER', 'AKALIKO'),
  ('REMAN CYLINDER', 'REMAN',     true,  array['CUSTOMER','CONSIGN'],  'CUSTOMER', 'AKALIKO'),
  ('REMAN CYLINDER', 'EXCHANGE',  false, array['CUSTOMER','CONSIGN'],  'CUSTOMER', 'AKALIKO'),
  ('PARTS',          'COMPONENT', true,  array['CUSTOMER','CONSIGN'],  'CUSTOMER', 'AKALIKO'),
  ('SCRAP',          'SCRAP',     true,  array['CUSTOMER'],            'CUSTOMER', 'AKALIKO')
on conflict (wo_type, work_type) do update
  set is_default = excluded.is_default, destinations = excluded.destinations,
      default_dest = excluded.default_dest, owner = excluded.owner;

alter table wo_type_rules enable row level security;
drop policy if exists "rules read"  on wo_type_rules;
drop policy if exists "rules write" on wo_type_rules;
create policy "rules read"  on wo_type_rules for select to authenticated using ( app_is_active() );
create policy "rules write" on wo_type_rules for all to authenticated
  using ( app_is_admin() ) with check ( app_is_admin() );
grant select, insert, update, delete on wo_type_rules to authenticated;
revoke all on wo_type_rules from anonymous;

-- Owner: stored, set only by the trigger below. ------------------------------------
alter table work_orders add column if not exists owner text;
alter table work_orders add column if not exists destination_changed boolean
  generated always as (current_destination is distinct from planned_destination) stored;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_owner') then
    alter table work_orders add constraint ck_wo_owner check (owner in ('CUSTOMER','AKALIKO'));
  end if;
end $$;

create index if not exists ix_wo_work_type on work_orders(work_type);
create index if not exists ix_wo_dest_flag on work_orders(destination_changed) where destination_changed;

-- The rules ----------------------------------------------------------------------
create or replace function app_wo_commercial() returns trigger
language plpgsql security definer set search_path = public as $$
declare r wo_type_rules%rowtype; v_admin boolean := app_is_admin(); v_backend boolean := auth.uid() is null;
begin
  -- Fill work type from the wo_type default when not given.
  if NEW.work_type is null then
    select work_type into NEW.work_type from wo_type_rules where wo_type = NEW.wo_type and is_default;
  end if;

  select * into r from wo_type_rules where wo_type = NEW.wo_type and work_type = NEW.work_type;
  if not found then
    raise exception 'Work type % is not allowed for a % job.', NEW.work_type, NEW.wo_type;
  end if;

  if TG_OP = 'INSERT' then
    NEW.planned_destination := coalesce(NEW.planned_destination, r.default_dest);
    NEW.current_destination := coalesce(NEW.current_destination, NEW.planned_destination);
  else
    if NEW.work_type is distinct from OLD.work_type and not (v_admin or v_backend) then
      raise exception 'Work type is fixed once the work order is opened. Ask an Admin to correct it.';
    end if;
    if NEW.planned_destination is distinct from OLD.planned_destination and not (v_admin or v_backend) then
      raise exception 'Planned destination is fixed once the work order is opened. Change the current destination instead.';
    end if;
    if NEW.current_destination is distinct from OLD.current_destination
       and not (v_admin or v_backend
                or app_has_any(array['Workshop Manager','Operations Director','Sales/Estimating'])) then
      raise exception 'Only the Workshop Manager, Operations Director or Sales can change the destination.';
    end if;
    if OLD.planned_destination is null then
      -- row opened before this migration: take the default once
      NEW.planned_destination := coalesce(NEW.planned_destination, r.default_dest);
    elsif NEW.planned_destination is null then
      raise exception 'Planned destination cannot be blank.';
    end if;
    NEW.current_destination := coalesce(NEW.current_destination, NEW.planned_destination);
  end if;

  if not (NEW.planned_destination = any(r.destinations)) then
    raise exception 'A % % job cannot be planned for %.', NEW.wo_type, NEW.work_type, NEW.planned_destination;
  end if;
  if not (NEW.current_destination = any(r.destinations)) then
    raise exception 'A % % job cannot be sent to %.', NEW.wo_type, NEW.work_type, NEW.current_destination;
  end if;

  NEW.owner := r.owner;      -- never taken from the client
  return NEW;
end $$;

drop trigger if exists trg_wo_commercial on work_orders;
create trigger trg_wo_commercial before insert or update on work_orders
  for each row execute function app_wo_commercial();

-- Audit every change to work type, owner or destination. ---------------------------
create or replace function app_audit_wo_commercial() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (NEW.work_type, NEW.planned_destination, NEW.current_destination, NEW.owner)
     is distinct from
     (OLD.work_type, OLD.planned_destination, OLD.current_destination, OLD.owner) then
    perform app_audit('wo_commercial', 'work_order', NEW.id::text, jsonb_build_object(
      'work_type',           jsonb_build_array(OLD.work_type, NEW.work_type),
      'planned_destination', jsonb_build_array(OLD.planned_destination, NEW.planned_destination),
      'current_destination', jsonb_build_array(OLD.current_destination, NEW.current_destination),
      'owner',               jsonb_build_array(OLD.owner, NEW.owner)));
  end if;
  return null;
end $$;

drop trigger if exists trg_audit_wo_commercial on work_orders;
create trigger trg_audit_wo_commercial after update on work_orders
  for each row execute function app_audit_wo_commercial();

-- Existing rows (none on the new Neon DB): fill from the rules. -------------------
update work_orders w
   set work_type = r.work_type
  from wo_type_rules r
 where w.work_type is null and r.wo_type = w.wo_type and r.is_default;

do $$
begin
  if not exists (select 1 from work_orders where work_type is null) then
    alter table work_orders alter column work_type set not null;
    alter table work_orders alter column planned_destination set not null;
    alter table work_orders alter column current_destination set not null;
    alter table work_orders alter column owner set not null;
  end if;
end $$;
