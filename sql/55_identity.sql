-- ============================================================================
-- Step 55: UNIT IDENTITY (RRSC integration, Phase 1).
--
-- Every unit is described the same way, whatever it is:
--   Product Group -> Product -> Product Type   e.g. Hydraulic -> Cylinder -> Stick
--   Machine Brand -> Machine Type -> Model      e.g. Caterpillar -> Excavator -> 6050 FS
--   Drawing  (drawing_ref, OEM part no, model, product type, weight)
--
-- Picking a drawing on a work order fills in the OEM part no, machine model and
-- product type from the drawing (snapshot at that moment). Free text is kept
-- only in customer_description, verbatim, and is never used to classify.
--
-- Work orders also get: machine serial, fleet no, product serial, product
-- hours, work scope (WHOLE unit or a single COMPONENT) and a link to the prior
-- WO on the same unit (service history, warranty grounds).
--
-- Master lists: read by every active user; written by Admin and Workshop
-- Manager / Assistant Workshop Manager.
-- Requires 54. SAFE TO RE-RUN.
-- ============================================================================

-- Text normaliser for codes and serials: trim, collapse spaces, upper case.
create or replace function app_norm_code(p text) returns text
language sql immutable as $$
  select nullif(upper(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g')), '');
$$;

-- Product identity ------------------------------------------------------------
create table if not exists product_groups (
  id     bigint generated always as identity primary key,
  name   text not null,
  sort   int not null default 0,
  active boolean not null default true,
  constraint uq_product_group unique (name)
);
create table if not exists products (
  id               bigint generated always as identity primary key,
  product_group_id bigint not null references product_groups(id),
  name             text not null,
  sort             int not null default 0,
  active           boolean not null default true,
  constraint uq_product unique (product_group_id, name)
);
create table if not exists product_types (
  id         bigint generated always as identity primary key,
  product_id bigint not null references products(id),
  name       text not null,
  sort       int not null default 0,
  active     boolean not null default true,
  constraint uq_product_type unique (product_id, name)
);

-- Machine identity ------------------------------------------------------------
create table if not exists machine_brands (
  id     bigint generated always as identity primary key,
  name   text not null unique,
  active boolean not null default true
);
create table if not exists machine_types (
  id     bigint generated always as identity primary key,
  name   text not null unique,
  active boolean not null default true
);
create table if not exists machine_models (
  id              bigint generated always as identity primary key,
  brand_id        bigint not null references machine_brands(id),
  machine_type_id bigint not null references machine_types(id),
  name            text not null,
  active          boolean not null default true,
  constraint uq_machine_model unique (brand_id, machine_type_id, name)
);

-- Drawings ---------------------------------------------------------------------
create table if not exists drawings (
  id               bigint generated always as identity primary key,
  drawing_ref      text not null unique,
  oem_part_no      text,
  machine_model_id bigint references machine_models(id),
  product_type_id  bigint references product_types(id),
  description      text,
  weight_kg        numeric(10,2),
  component_kinds  text[] not null default array['ROD','BARREL','PISTON','GLAND'],
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint ck_dwg_weight check (weight_kg is null or weight_kg > 0),
  constraint ck_dwg_kinds  check (component_kinds <@ array['ROD','BARREL','PISTON','GLAND','BOLTS','OTHER'])
);
create index if not exists ix_dwg_part  on drawings(oem_part_no);
create index if not exists ix_dwg_model on drawings(machine_model_id, product_type_id);

create or replace function app_drawing_norm() returns trigger
language plpgsql as $$
begin
  NEW.drawing_ref := app_norm_code(NEW.drawing_ref);
  NEW.oem_part_no := app_norm_code(NEW.oem_part_no);
  if NEW.drawing_ref is null then raise exception 'Drawing ref is required.'; end if;
  NEW.updated_at := now();
  return NEW;
end $$;
drop trigger if exists trg_drawing_norm on drawings;
create trigger trg_drawing_norm before insert or update on drawings
  for each row execute function app_drawing_norm();

-- Seeds (lists only; models and drawings come from Akaliko's drawing database) --
insert into product_groups(name, sort) select v.n, v.s
  from (values ('Hydraulic',1),('Heat Exchanger',2),('Drivetrain',3)) v(n,s)
 where not exists (select 1 from product_groups g where g.name = v.n);

insert into products(product_group_id, name, sort)
select g.id, v.p, v.s
  from (values ('Hydraulic','Cylinder',1),('Hydraulic','Pump',2),('Hydraulic','Motor',3),
               ('Heat Exchanger','Radiator',1),('Heat Exchanger','Oil Cooler',2),
               ('Drivetrain','Final Drive',1),('Drivetrain','Transmission',2)) v(g,p,s)
  join product_groups g on g.name = v.g
 where not exists (select 1 from products p where p.product_group_id = g.id and p.name = v.p);

insert into product_types(product_id, name, sort)
select p.id, v.t, v.s
  from (values ('Boom',1),('Stick',2),('Bucket',3),('Clam',4),('Lift',5),('Tilt',6),
               ('Steering',7),('Hoist',8),('Front Suspension',9),('Rear Suspension',10)) v(t,s)
  join products p on p.name = 'Cylinder'
  join product_groups g on g.id = p.product_group_id and g.name = 'Hydraulic'
 where not exists (select 1 from product_types t where t.product_id = p.id and t.name = v.t);

insert into machine_brands(name) select v.n
  from (values ('Caterpillar'),('Komatsu'),('Liebherr'),('Hitachi'),('XCMG')) v(n)
 where not exists (select 1 from machine_brands b where b.name = v.n);

insert into machine_types(name) select v.n
  from (values ('Excavator'),('Haul Truck'),('Dozer'),('Wheel Loader'),('Grader'),('Drill')) v(n)
 where not exists (select 1 from machine_types t where t.name = v.n);

-- RLS on the master lists ---------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['product_groups','products','product_types',
                           'machine_brands','machine_types','machine_models','drawings']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "id read" on %I', t);
    execute format('drop policy if exists "id write" on %I', t);
    execute format('create policy "id read" on %I for select to authenticated using ( app_is_active() )', t);
    execute format($p$create policy "id write" on %I for all to authenticated
                     using ( app_has_any(array['Workshop Manager','Assistant Workshop Manager']) )
                     with check ( app_has_any(array['Workshop Manager','Assistant Workshop Manager']) )$p$, t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('revoke all on %I from anonymous', t);
  end loop;
end $$;

-- Work orders ------------------------------------------------------------------
alter table work_orders
  add column if not exists product_type_id      bigint references product_types(id),
  add column if not exists drawing_id           bigint references drawings(id),
  add column if not exists oem_part_no          text,
  add column if not exists machine_model_id     bigint references machine_models(id),
  add column if not exists machine_sn           text,
  add column if not exists fleet_no             text,
  add column if not exists product_sn           text,
  add column if not exists product_hours        numeric(10,1),
  add column if not exists customer_description text,
  add column if not exists work_scope           text not null default 'WHOLE',
  add column if not exists prior_wo_id          bigint references work_orders(id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_scope') then
    alter table work_orders add constraint ck_wo_scope check (work_scope in ('WHOLE','COMPONENT'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_hours') then
    alter table work_orders add constraint ck_wo_hours check (product_hours is null or product_hours >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_prior_self') then
    alter table work_orders add constraint ck_wo_prior_self check (prior_wo_id is null or prior_wo_id <> id);
  end if;
end $$;

create index if not exists ix_wo_drawing    on work_orders(drawing_id);
create index if not exists ix_wo_oem_part   on work_orders(oem_part_no);
create index if not exists ix_wo_product_sn on work_orders(product_sn);
create index if not exists ix_wo_prior      on work_orders(prior_wo_id);

-- Identity rules on every insert/update:
--   * serials and part numbers are normalised
--   * a drawing fills (and overrides) OEM part no, machine model, product type
--   * a model or product type that contradicts the drawing is refused
create or replace function app_wo_identity() returns trigger
language plpgsql security definer set search_path = public as $$
declare d record;
begin
  NEW.machine_sn  := app_norm_code(NEW.machine_sn);
  NEW.product_sn  := app_norm_code(NEW.product_sn);
  NEW.fleet_no    := app_norm_code(NEW.fleet_no);
  NEW.oem_part_no := app_norm_code(NEW.oem_part_no);

  if NEW.drawing_id is not null
     and (TG_OP = 'INSERT' or NEW.drawing_id is distinct from OLD.drawing_id
          or NEW.oem_part_no is distinct from OLD.oem_part_no
          or NEW.machine_model_id is distinct from OLD.machine_model_id
          or NEW.product_type_id is distinct from OLD.product_type_id) then
    select * into d from drawings where id = NEW.drawing_id;
    if not found then raise exception 'Drawing not found.'; end if;
    if d.machine_model_id is not null and NEW.machine_model_id is not null
       and NEW.machine_model_id <> d.machine_model_id
       and (TG_OP = 'INSERT' or NEW.drawing_id is not distinct from OLD.drawing_id) then
      raise exception 'Machine model does not match drawing %.', d.drawing_ref;
    end if;
    if d.product_type_id is not null and NEW.product_type_id is not null
       and NEW.product_type_id <> d.product_type_id
       and (TG_OP = 'INSERT' or NEW.drawing_id is not distinct from OLD.drawing_id) then
      raise exception 'Product type does not match drawing %.', d.drawing_ref;
    end if;
    NEW.oem_part_no      := coalesce(d.oem_part_no, NEW.oem_part_no);
    NEW.machine_model_id := coalesce(d.machine_model_id, NEW.machine_model_id);
    NEW.product_type_id  := coalesce(d.product_type_id, NEW.product_type_id);
  end if;
  return NEW;
end $$;

drop trigger if exists trg_wo_identity on work_orders;
create trigger trg_wo_identity before insert or update on work_orders
  for each row execute function app_wo_identity();

-- Identity changes after the WO is opened are audited.
create or replace function app_audit_wo_identity() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (NEW.drawing_id, NEW.product_type_id, NEW.machine_model_id, NEW.product_sn, NEW.machine_sn, NEW.prior_wo_id)
     is distinct from
     (OLD.drawing_id, OLD.product_type_id, OLD.machine_model_id, OLD.product_sn, OLD.machine_sn, OLD.prior_wo_id) then
    perform app_audit('wo_identity', 'work_order', NEW.id::text, jsonb_build_object(
      'drawing_id',       jsonb_build_array(OLD.drawing_id, NEW.drawing_id),
      'product_type_id',  jsonb_build_array(OLD.product_type_id, NEW.product_type_id),
      'machine_model_id', jsonb_build_array(OLD.machine_model_id, NEW.machine_model_id),
      'product_sn',       jsonb_build_array(OLD.product_sn, NEW.product_sn),
      'machine_sn',       jsonb_build_array(OLD.machine_sn, NEW.machine_sn),
      'prior_wo_id',      jsonb_build_array(OLD.prior_wo_id, NEW.prior_wo_id)));
  end if;
  return null;
end $$;

drop trigger if exists trg_audit_wo_identity on work_orders;
create trigger trg_audit_wo_identity after update on work_orders
  for each row execute function app_audit_wo_identity();
