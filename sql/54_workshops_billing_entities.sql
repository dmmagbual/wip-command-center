-- ============================================================================
-- Step 54: WORKSHOPS and BILLING ENTITIES (RRSC integration, Phase 1).
--
-- A workshop is the physical shop floor. A billing entity is the legal company
-- that invoices. One shop floor can bill for more than one company, so the two
-- are kept apart. Every work order carries both:
--   * workshop_id        - chosen when the WO is opened (defaults to the only
--                           active workshop when there is just one)
--   * billing_entity_id  - always taken from the workshop by the trigger below,
--                           never typed by a user
--
-- Seeds: Akaliko PNG LTD; Port Moresby Cylinder Shop (PM, active);
--        Lae Workshop (LAE, inactive until it opens).
-- Read: every active user. Write: Admin only.
-- Requires the Neon setup (A to F). SAFE TO RE-RUN.
-- ============================================================================

create table if not exists billing_entities (
  id                     bigint generated always as identity primary key,
  code                   text not null unique,
  legal_name             text not null,
  netsuite_subsidiary_id text,
  active                 boolean not null default true,
  created_at             timestamptz not null default now(),
  constraint ck_be_code check (code = upper(btrim(code)) and code <> '')
);

create table if not exists workshops (
  id                bigint generated always as identity primary key,
  code              text not null unique,
  name              text not null,
  billing_entity_id bigint not null references billing_entities(id),
  wo_prefix         text not null unique,
  active            boolean not null default true,
  sort              int not null default 0,
  created_at        timestamptz not null default now(),
  constraint ck_ws_code   check (code = upper(btrim(code)) and code <> ''),
  constraint ck_ws_prefix check (wo_prefix = upper(btrim(wo_prefix)) and wo_prefix <> '')
);

insert into billing_entities(code, legal_name)
select 'AKPNG', 'Akaliko PNG LTD'
where not exists (select 1 from billing_entities where code = 'AKPNG');

insert into workshops(code, name, billing_entity_id, wo_prefix, active, sort)
select v.code, v.name, (select id from billing_entities where code = 'AKPNG'), v.prefix, v.active, v.sort
  from (values ('PM',  'Port Moresby Cylinder Shop', 'PM',  true,  1),
               ('LAE', 'Lae Workshop',               'LAE', false, 2)) as v(code, name, prefix, active, sort)
 where not exists (select 1 from workshops w where w.code = v.code);

-- RLS ---------------------------------------------------------------------------
alter table billing_entities enable row level security;
alter table workshops        enable row level security;

drop policy if exists "be read"  on billing_entities;
drop policy if exists "be write" on billing_entities;
create policy "be read"  on billing_entities for select to authenticated using ( app_is_active() );
create policy "be write" on billing_entities for all    to authenticated
  using ( app_is_admin() ) with check ( app_is_admin() );

drop policy if exists "ws read"  on workshops;
drop policy if exists "ws write" on workshops;
create policy "ws read"  on workshops for select to authenticated using ( app_is_active() );
create policy "ws write" on workshops for all    to authenticated
  using ( app_is_admin() ) with check ( app_is_admin() );

grant select, insert, update, delete on billing_entities, workshops to authenticated;
revoke all on billing_entities, workshops from anonymous;

-- Work orders -------------------------------------------------------------------
alter table work_orders
  add column if not exists workshop_id       bigint references workshops(id),
  add column if not exists billing_entity_id bigint references billing_entities(id);

create index if not exists ix_wo_workshop on work_orders(workshop_id);

-- Workshop defaults to the only active one; billing entity always follows the
-- workshop. A WO can't move to an inactive workshop.
create or replace function app_wo_set_workshop() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_active boolean; v_be bigint; v_n int;
begin
  if NEW.workshop_id is null then
    select count(*) into v_n from workshops where active;
    if v_n = 1 then
      select id into NEW.workshop_id from workshops where active;
    end if;
  end if;

  if NEW.workshop_id is null then
    NEW.billing_entity_id := null;
    return NEW;
  end if;

  select active, billing_entity_id into v_active, v_be from workshops where id = NEW.workshop_id;
  if not found then raise exception 'Workshop not found.'; end if;
  if not v_active and (TG_OP = 'INSERT' or NEW.workshop_id is distinct from OLD.workshop_id) then
    raise exception 'That workshop is not active yet.';
  end if;
  NEW.billing_entity_id := v_be;
  return NEW;
end $$;

drop trigger if exists trg_wo_set_workshop on work_orders;
create trigger trg_wo_set_workshop
  before insert or update of workshop_id, billing_entity_id on work_orders
  for each row execute function app_wo_set_workshop();

-- Moving a WO between workshops is audited.
create or replace function app_audit_wo_workshop() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if NEW.workshop_id is distinct from OLD.workshop_id then
    perform app_audit('wo_workshop', 'work_order', NEW.id::text,
      jsonb_build_object('from', OLD.workshop_id, 'to', NEW.workshop_id));
  end if;
  return null;
end $$;

drop trigger if exists trg_audit_wo_workshop on work_orders;
create trigger trg_audit_wo_workshop after update of workshop_id on work_orders
  for each row execute function app_audit_wo_workshop();

-- Existing rows: put them in the only active workshop (no-op on an empty DB).
update work_orders set workshop_id = (select id from workshops where code = 'PM')
 where workshop_id is null;
