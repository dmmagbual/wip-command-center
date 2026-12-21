
-- ===== 01_create_work_orders.sql =====
-- ============================================================
-- WIP Command Center — Step 01: your first table
-- Run this in Supabase: SQL Editor → New query → paste → Run
-- ============================================================

-- Create a table called work_orders.
-- Think of a table as one sheet in Excel: each column below is a
-- column header, and each saved row is like a row in that sheet.
create table work_orders (
  id               bigint generated always as identity primary key,  -- auto row number, unique ID
  wo_number        text        not null unique,   -- e.g. BHP-0726-014 (required, no duplicates)
  customer_name    text        not null,          -- required
  core_description text        not null,          -- what came in for repair (required)
  status           text        not null default 'OPEN',  -- pre-filled with OPEN
  quote_value      numeric(18,2) default 0,        -- money, 2 decimals
  date_received    date,                           -- optional
  created_at       timestamptz not null default now()  -- auto-stamps the time it was saved
);

-- Put two sample rows in, so the table isn't empty.
insert into work_orders (wo_number, customer_name, core_description, status, quote_value, date_received)
values
  ('BHP-0726-014', 'BHP Ok Tedi',      '150mm bore hoist cylinder', 'IN REPAIR', 48250, '2026-07-03'),
  ('NEW-0726-013', 'Newcrest Lihir',   'Excavator boom cylinder',   'QUOTED',    31900, '2026-07-08');

-- See what we just created.
select * from work_orders;

-- ===== 02_policy_workorders_read.sql =====
-- ============================================================
-- Step 02: give logged-in users a "key" to read work_orders
-- Run in Supabase: SQL Editor -> New query -> paste -> Run
-- ------------------------------------------------------------
-- RLS keeps the table locked. This policy hands a key ONLY to
-- users who are logged in (authenticated). The public still
-- sees nothing. We'll refine by role in a later phase.
-- ============================================================

create policy "authenticated can read work_orders"
on work_orders
for select
to authenticated
using (true);

-- ===== 03_build_work_orders.sql =====
-- ============================================================
-- Step 03: build the REAL work_orders table (the one engine
-- behind all 7 views). Safe to run: it replaces the toy table
-- from Step 01 (only had 2 throwaway sample rows).
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.
-- ============================================================

-- 1) remove the old practice table (and its policy)
drop table if exists work_orders cascade;

-- 2) create the full table. It stores FACTS only.
--    "Job In Progress", margin, lead time, etc. are DERIVED later
--    (we calculate them from these fields — never store what we can compute).
create table work_orders (
  id                bigint generated always as identity primary key,

  -- identity + classification
  wo_number         text not null unique,                 -- CUST-MMYY-SEQ / AKP-MMYY-#### / ...-W1
  wo_type           text not null default 'STANDARD',     -- STANDARD | WARRANTY | INTERNAL
  wo_status         text not null default 'IN PROGRESS',  -- IN PROGRESS | ON HOLD | COMPLETED
  original_wo       text,                                 -- warranty: links to the original WO number

  -- job + item
  description       text,
  date_received     date,
  customer          text,
  unit              text,
  component         text,
  part_number       text,
  material_no       text,
  rfq_no            text,

  -- workflow milestone dates
  date_disassembly    date,
  date_inspection     date,
  date_dar_received   date,
  quotation_no        text,
  date_quoted         date,
  quoted_amount       numeric(18,2),
  po_number           text,
  po_date             date,
  date_assembly       date,
  invoice_date        date,
  invoice_no          text,
  invoice_amount      numeric(18,2),
  delivery_date       date,          -- released against signed Delivery Note (Gate 3b)

  -- on-hold tracking (excluded from workshop lead time)
  on_hold_date        date,
  on_hold_return_date date,
  followup_date       date,

  -- costing / notes
  production_cost   numeric(18,2),
  currency          char(3) not null default 'PGK',
  scope_of_repair   text,
  comments          text,
  output_inventory_item text,        -- internal WO: the rebuilt unit produced

  -- housekeeping
  created_at        timestamptz not null default now(),
  updated_at        timestamptz,

  constraint ck_wo_type   check (wo_type   in ('STANDARD','WARRANTY','INTERNAL')),
  constraint ck_wo_status check (wo_status in ('IN PROGRESS','ON HOLD','COMPLETED'))
);

-- 3) security: lock the table, then give logged-in users read + write.
--    (We'll refine to role-based access in a later phase.)
alter table work_orders enable row level security;

create policy "authenticated read"   on work_orders for select to authenticated using (true);
create policy "authenticated insert" on work_orders for insert to authenticated with check (true);
create policy "authenticated update" on work_orders for update to authenticated using (true) with check (true);
create policy "authenticated delete" on work_orders for delete to authenticated using (true);

-- 4) realistic sample data across states + types (so the dashboards look alive)
insert into work_orders
(wo_number, wo_type, wo_status, description, date_received, customer, unit, component,
 date_disassembly, date_inspection, date_dar_received, quotation_no, date_quoted, quoted_amount,
 po_number, po_date, date_assembly, invoice_date, invoice_no, invoice_amount, delivery_date,
 production_cost, scope_of_repair, comments, original_wo, on_hold_date, output_inventory_item)
values
-- STANDARD, awaiting PO (quote sent) -> "PO IN PROGRESS"
('SIP-0626-0001','STANDARD','IN PROGRESS','Cylinder rebuild','2026-06-09','SASIVA INDUSTRIAL PARK LIMITED','Everdigm EHB20','Rockbreaker',
 '2026-06-09','2026-06-10',null,'EST-AP-0000578','2026-06-16',19626.92,
 null,null,null,null,null,null,null, null,'Rebuild rock breaker cylinder',null,null,null,null),

-- STANDARD, PO received, work rolling -> "REPAIR IN PROGRESS"
('STL-0626-0001','STANDARD','IN PROGRESS','Cylinder rebuild','2026-06-05','STEAMSHIPS LIMITED','HEILA HLRM 140','Telescopic Cylinder',
 '2026-06-08','2026-06-09',null,'EST-AP-0000573','2026-06-10',65820.62,
 'STL-PO-00046565','2026-06-15',null,null,null,null,null, null,'Rebuild telescopic cylinder',null,null,null,null),

-- STANDARD, early stage -> "INSPECTION IN PROGRESS"
('MTIS-0726-0132','STANDARD','IN PROGRESS','Cylinder rebuild','2026-07-08','MTIS GROUP','300T Crane','Steering Cylinder',
 '2026-07-08','2026-07-09',null,null,null,null,
 null,null,null,null,null,null,null, null,'Assess steering cylinder',null,null,null,null),

-- STANDARD, ON HOLD (client asked to pause after quote)
('NPL-0626-0003','STANDARD','ON HOLD','Cylinder rebuild','2026-06-11','NEW PORGERA LIMITED','CAT 793','Hoist Cylinder',
 '2026-06-12','2026-06-13','2026-06-16','EST-AP-0000580','2026-06-18',88250.00,
 null,null,null,null,null,null,null, null,'Rebuild hoist cylinder','2026-06-20', null, '2026-06-20', null),

-- STANDARD, COMPLETED (full cycle, has production cost -> margin)
('OT-0521-0001','STANDARD','COMPLETED','Cylinder rebuild','2026-05-01','OK TEDI MINING LTD.','CAT 6050','Bucket Cylinder',
 '2026-05-03','2026-05-04','2026-05-06','EST-AP-0000540','2026-05-10',39606.30,
 '4500152044','2026-05-14','2026-05-28','2026-06-02','INV-AP-0001036',39606.30,'2026-06-05',
 27200.00,'Rebuild bucket cylinder','Delivered on time',null,null,null),

-- INTERNAL rebuild for stock (no customer/quote/PO/invoice)
('AKP-0126-0001','INTERNAL','IN PROGRESS','Reman cylinder from scrap','2026-01-15',null,'Generic 100mm','Hydraulic Cylinder',
 '2026-01-16','2026-01-18',null,null,null,null,
 null,null,null,null,null,null,null, 4300.00,'Rebuild scrap cylinder to sellable',null,null,null,'REMAN-CYL-100'),

-- WARRANTY (returns against a completed job, no charge, cost only)
('OT-0521-0001-W1','WARRANTY','IN PROGRESS','Warranty rework - seal leak','2026-06-20','OK TEDI MINING LTD.','CAT 6050','Bucket Cylinder',
 '2026-06-21','2026-06-22',null,null,null,null,
 null,null,null,null,null,null,null, 1850.00,'Reseal under warranty','Leak reported by customer','OT-0521-0001',null,null);

-- 5) see it
select wo_number, wo_type, wo_status, customer, quoted_amount from work_orders order by id;

-- ===== 04_quote_builder_and_roles.sql =====
-- ============================================================
-- WIP Command Center — Step 04: Quote Builder tables + roles
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to run once. Uses "if not exists" / "add column if not
-- exists" throughout so re-running won't error or duplicate data.
-- ------------------------------------------------------------
-- Builds on Step 03's work_orders table (the ONE register).
-- Adds everything needed for: DAR findings, the itemized quote
-- (labour / flat fees / parts), the two-tier approval workflow,
-- revisions, documents (void-not-delete), and post-invoice
-- actuals for variance tracking. Single workshop (Akaliko) —
-- no multi-tenant TenantId columns.
-- ============================================================

-- ------------------------------------------------------------
-- 1) PROFILES — one row per login, holds their operational role.
--    Created automatically the first time someone signs in, or
--    you can insert rows by hand for staff you set up in
--    Supabase Authentication first.
-- ------------------------------------------------------------
create table if not exists profiles (
  id          uuid primary key,
  email       text not null,
  full_name   text,
  role        text not null default 'Workshop Assistant',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint ck_profile_role check (role in (
    'Admin',                      -- you, backup for Operations Director, full override
    'Operations Director',
    'Workshop Manager',
    'Assistant Workshop Manager', -- backup for Workshop Manager
    'Warehouse Manager',
    'Workshop Assistant',
    'Purchasing Officer',
    -- roles for later phases (receiving, QC, production, sales, accounting, dispatch) —
    -- included now so profiles don't need another migration when those phases build out
    'Storeman/Receiving', 'Quality & Inspection', 'Production Technician',
    'Sales/Estimating', 'Accounting', 'Warehouse - Dispatch'
  ))
);
alter table profiles enable row level security;
drop policy if exists "authenticated read profiles" on profiles;
create policy "authenticated read profiles" on profiles for select to authenticated using (true);
drop policy if exists "self insert profile" on profiles;
create policy "self insert profile" on profiles for insert to authenticated with check (auth.uid() = id);
drop policy if exists "self update own profile" on profiles;
create policy "self update own profile" on profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
-- NOTE: any authenticated user can currently read all profiles (needed so the app can show
-- "who's who" for approvals) but can only edit their own row. An Admin needs to change
-- someone else's role directly in Supabase Table Editor for now — a proper "Admin can edit
-- any profile" policy is a good Phase 7 hardening step once there's more than one real user.

-- ------------------------------------------------------------
-- 2) SETTINGS — simple key/value store for tenant-wide defaults
-- ------------------------------------------------------------
create table if not exists app_settings (
  key   text primary key,
  value text
);
alter table app_settings enable row level security;
drop policy if exists "authenticated read settings" on app_settings;
create policy "authenticated read settings" on app_settings for select to authenticated using (true);
drop policy if exists "authenticated write settings" on app_settings;
create policy "authenticated write settings" on app_settings for all to authenticated using (true) with check (true);
-- App restricts the Settings screen to role = Admin client-side; same "harden later" note applies.

-- ------------------------------------------------------------
-- 3) LABOUR ITEMS — Settings master list, default rates
-- ------------------------------------------------------------
create table if not exists labour_items (
  id            bigint generated always as identity primary key,
  name          text not null,
  default_rate  numeric(18,2) not null default 0,
  sort_order    int not null default 0,
  created_at    timestamptz not null default now()
);
alter table labour_items enable row level security;
drop policy if exists "authenticated all labour_items" on labour_items;
create policy "authenticated all labour_items" on labour_items for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- 4) INVENTORY ITEMS — Warehouse Manager's costing list
-- ------------------------------------------------------------
create table if not exists inventory_items (
  id            bigint generated always as identity primary key,
  sku           text,
  description   text not null,
  uom           text default 'pc',
  qty_on_hand   numeric(18,3) not null default 0,
  unit_cost     numeric(18,2) not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz
);
alter table inventory_items enable row level security;
drop policy if exists "authenticated all inventory_items" on inventory_items;
create policy "authenticated all inventory_items" on inventory_items for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- 5) DAR FINDINGS — one row per damage finding on a work order
-- ------------------------------------------------------------
create table if not exists dar_findings (
  id            bigint generated always as identity primary key,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  component     text,
  description   text not null,
  category      text,     -- Disassembly / Inspection / Chroming / Honing / Polishing / Welding /
                           -- Machining / Line Boring / Assembly / Painting / Packing
  severity      text default 'Minor',
  photo_url     text,     -- data URL for now; move to Supabase Storage later for large images
  created_by    text,
  created_at    timestamptz not null default now(),
  constraint ck_finding_severity check (severity in ('Minor','Major','Critical'))
);
alter table dar_findings enable row level security;
drop policy if exists "authenticated all dar_findings" on dar_findings;
create policy "authenticated all dar_findings" on dar_findings for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- 6) QUOTE — extend the work_orders spine with workflow fields.
--    quotation_no / date_quoted / quoted_amount already exist
--    (Step 03) and remain the headline fields the WIP Register
--    views read — this just adds what the approval workflow and
--    quote builder need underneath.
-- ------------------------------------------------------------
alter table work_orders
  add column if not exists quote_status          text not null default 'Draft',
  add column if not exists quote_revision_no      int  not null default 0,
  add column if not exists currency               char(3) not null default 'PGK',
  add column if not exists gst_pct                numeric(9,4) not null default 0.10,
  add column if not exists parts_markup_pct        numeric(9,2) not null default 20,
  add column if not exists quote_validity_days     int  not null default 30,
  add column if not exists quote_extended_until    date,
  add column if not exists quote_extension_note    text,
  add column if not exists quote_locked            boolean not null default false,
  add column if not exists quote_approved_at       timestamptz,
  add column if not exists quote_subtotal_labour   numeric(18,2) not null default 0,
  add column if not exists quote_subtotal_flatfees numeric(18,2) not null default 0,
  add column if not exists quote_subtotal_parts    numeric(18,2) not null default 0,
  add column if not exists quote_gst_amount        numeric(18,2) not null default 0,
  add column if not exists inspector               text,
  add column if not exists vendor_po_reference      text,
  add column if not exists vendor_po_raised_by      text,
  add column if not exists vendor_po_date           date;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_quote_status') then
    alter table work_orders add constraint ck_wo_quote_status
      check (quote_status in ('Draft','PendingODApproval','Approved','Rejected'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_currency') then
    alter table work_orders add constraint ck_wo_currency
      check (currency in ('PGK','AUD','USD','EUR'));
  end if;
end $$;

-- ------------------------------------------------------------
-- 7) QUOTE LABOUR LINES — Part 1, itemized
-- ------------------------------------------------------------
create table if not exists quote_labour_lines (
  id              bigint generated always as identity primary key,
  work_order_id   bigint not null references work_orders(id) on delete cascade,
  revision_no     int not null default 0,
  item_name       text not null,
  hours           numeric(9,2) not null default 0,
  rate            numeric(18,2) not null default 0,
  amount          numeric(18,2) not null default 0,   -- hours * rate, set by the app on save
  dar_finding_id  bigint references dar_findings(id),
  note            text,
  sort_order      int default 0,
  created_at      timestamptz not null default now()
);
alter table quote_labour_lines enable row level security;
drop policy if exists "authenticated all quote_labour_lines" on quote_labour_lines;
create policy "authenticated all quote_labour_lines" on quote_labour_lines for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- 8) QUOTE FLAT FEES — variable, only if the job warrants one
-- ------------------------------------------------------------
create table if not exists quote_flat_fees (
  id              bigint generated always as identity primary key,
  work_order_id   bigint not null references work_orders(id) on delete cascade,
  revision_no     int not null default 0,
  description     text not null,
  amount          numeric(18,2) not null default 0,
  created_at      timestamptz not null default now()
);
alter table quote_flat_fees enable row level security;
drop policy if exists "authenticated all quote_flat_fees" on quote_flat_fees;
create policy "authenticated all quote_flat_fees" on quote_flat_fees for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- 9) QUOTE PARTS LINES — Part 2, itemized, 20% default markup
-- ------------------------------------------------------------
create table if not exists quote_parts_lines (
  id                     bigint generated always as identity primary key,
  work_order_id          bigint not null references work_orders(id) on delete cascade,
  revision_no            int not null default 0,
  inventory_item_id      bigint references inventory_items(id),
  description            text not null,
  qty                    numeric(18,3) not null default 0,
  unit_cost              numeric(18,2) not null default 0,
  markup_pct             numeric(9,2) not null default 20,
  unit_sell_price        numeric(18,2) not null default 0,  -- unit_cost * (1 + markup_pct/100), set by app
  line_total             numeric(18,2) not null default 0,  -- qty * unit_sell_price, set by app
  qty_available_at_pick  numeric(18,3),                     -- stock snapshot at draft time, for the flag
  created_at             timestamptz not null default now()
);
alter table quote_parts_lines enable row level security;
drop policy if exists "authenticated all quote_parts_lines" on quote_parts_lines;
create policy "authenticated all quote_parts_lines" on quote_parts_lines for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- 10) QUOTE APPROVALS — append-only log (submit / approve / reject / reopen)
-- ------------------------------------------------------------
create table if not exists quote_approvals (
  id              bigint generated always as identity primary key,
  work_order_id   bigint not null references work_orders(id) on delete cascade,
  revision_no     int not null default 0,
  actor_email     text,
  actor_role      text,
  action          text not null,
  from_status     text,
  to_status       text,
  reason          text,
  at              timestamptz not null default now()
);
alter table quote_approvals enable row level security;
drop policy if exists "authenticated read quote_approvals" on quote_approvals;
create policy "authenticated read quote_approvals" on quote_approvals for select to authenticated using (true);
drop policy if exists "authenticated insert quote_approvals" on quote_approvals;
create policy "authenticated insert quote_approvals" on quote_approvals for insert to authenticated with check (true);
-- append-only by convention: no update/delete policy is defined, so neither is possible via the API.

-- ------------------------------------------------------------
-- 11) QUOTE REVISIONS — archive of superseded quotes when reopened
-- ------------------------------------------------------------
create table if not exists quote_revisions (
  id              bigint generated always as identity primary key,
  work_order_id   bigint not null references work_orders(id) on delete cascade,
  revision_no     int not null,
  snapshot        jsonb not null,   -- labour/parts/fee lines + totals at time of archiving
  approved_at     timestamptz,
  archived_at     timestamptz not null default now()
);
alter table quote_revisions enable row level security;
drop policy if exists "authenticated read quote_revisions" on quote_revisions;
create policy "authenticated read quote_revisions" on quote_revisions for select to authenticated using (true);
drop policy if exists "authenticated insert quote_revisions" on quote_revisions;
create policy "authenticated insert quote_revisions" on quote_revisions for insert to authenticated with check (true);

-- ------------------------------------------------------------
-- 12) DOCUMENTS — attach anything, void-not-delete with a reason
-- ------------------------------------------------------------
create table if not exists documents (
  id              bigint generated always as identity primary key,
  work_order_id   bigint not null references work_orders(id) on delete cascade,
  label           text,
  file_name       text,
  data_url        text,   -- base64 for now; move to Supabase Storage once files get large
  uploaded_by     text,
  uploaded_at     timestamptz not null default now(),
  status          text not null default 'active',
  void_reason     text,
  voided_by       text,
  voided_at       timestamptz,
  constraint ck_doc_status check (status in ('active','void'))
);
alter table documents enable row level security;
drop policy if exists "authenticated read documents" on documents;
create policy "authenticated read documents" on documents for select to authenticated using (true);
drop policy if exists "authenticated insert documents" on documents;
create policy "authenticated insert documents" on documents for insert to authenticated with check (true);
drop policy if exists "authenticated update documents" on documents;
create policy "authenticated update documents" on documents for update to authenticated using (true) with check (true);
-- no delete policy — matches "never deleted, only voided".

-- ------------------------------------------------------------
-- 13) ACTUALS — post-invoice, internal only, freely correctable
-- ------------------------------------------------------------
create table if not exists actuals_labour (
  id              bigint generated always as identity primary key,
  work_order_id   bigint not null references work_orders(id) on delete cascade,
  category        text not null,
  actual_hours    numeric(9,2) default 0,
  actual_cost     numeric(18,2) default 0,
  entered_by      text,
  entered_at      timestamptz not null default now()
);
alter table actuals_labour enable row level security;
drop policy if exists "authenticated all actuals_labour" on actuals_labour;
create policy "authenticated all actuals_labour" on actuals_labour for all to authenticated using (true) with check (true);

create table if not exists actuals_parts (
  id              bigint generated always as identity primary key,
  work_order_id   bigint not null references work_orders(id) on delete cascade,
  description     text not null,
  actual_qty      numeric(18,3) default 0,
  actual_cost     numeric(18,2) default 0,
  entered_by      text,
  entered_at      timestamptz not null default now()
);
alter table actuals_parts enable row level security;
drop policy if exists "authenticated all actuals_parts" on actuals_parts;
create policy "authenticated all actuals_parts" on actuals_parts for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- 14) Helpful indexes
-- ------------------------------------------------------------
create index if not exists ix_dar_wo            on dar_findings(work_order_id);
create index if not exists ix_qll_wo            on quote_labour_lines(work_order_id);
create index if not exists ix_qff_wo            on quote_flat_fees(work_order_id);
create index if not exists ix_qpl_wo            on quote_parts_lines(work_order_id);
create index if not exists ix_qa_wo             on quote_approvals(work_order_id);
create index if not exists ix_qr_wo             on quote_revisions(work_order_id);
create index if not exists ix_docs_wo           on documents(work_order_id);
create index if not exists ix_actlab_wo         on actuals_labour(work_order_id);
create index if not exists ix_actparts_wo       on actuals_parts(work_order_id);

-- ------------------------------------------------------------
-- SECURITY NOTE (read this):
-- Every policy above is deliberately as open as the existing Step 03
-- policies on work_orders — any authenticated user can read/write.
-- That matches where the project is today (Phase 7 "control gates +
-- roles" is not built yet). The app enforces who-can-do-what in the
-- UI using each user's profiles.role. Real defense-in-depth (a Warehouse
-- Manager literally cannot approve a quote even via a direct API call,
-- not just hidden in the UI) needs role-aware RLS policies referencing
-- profiles.role — that is Phase 7 and is worth doing before this goes
-- to more than one or two trusted users.
-- ============================================================

-- ===== 05_seed_settings_and_labour_items.sql =====
-- ============================================================
-- WIP Command Center — Step 05: seed Settings + Labour Items
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run — uses ON CONFLICT so it won't duplicate rows.
-- ============================================================

-- Make labour item names unique so the seed (and the Settings
-- screen's "add item") can't create duplicates.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'uq_labour_items_name') then
    alter table labour_items add constraint uq_labour_items_name unique (name);
  end if;
end $$;

insert into labour_items (name, default_rate, sort_order) values
  ('Disassembly', 90,  1),
  ('Inspection',  90,  2),
  ('Chroming',    180, 3),
  ('Honing',      160, 4),
  ('Polishing',   140, 5),
  ('Welding',     170, 6),
  ('Machining',   190, 7),
  ('Line Boring', 200, 8),
  ('Assembly',    120, 9),
  ('Painting',    110, 10),
  ('Packing',     80,  11)
on conflict (name) do nothing;

-- Global defaults, editable later from the Settings screen without touching SQL.
insert into app_settings (key, value) values
  ('company_name',              'Akaliko PNG Limited'),
  ('company_address',           'Lae, Papua New Guinea'),   -- update in Settings if this isn't exact
  ('default_currency',          'PGK'),
  ('default_gst_pct',           '10'),
  ('default_parts_markup_pct',  '20'),
  ('default_quote_validity_days','30')
on conflict (key) do update set value = excluded.value;

-- See what's seeded.
select * from labour_items order by sort_order;
select * from app_settings order by key;

-- ===== 06_crf_receiving_fields.sql =====
-- ============================================================
-- Step 06: Core Receiving Form (CRF) fields on work_orders
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run (add column if not exists).
-- ============================================================
alter table work_orders add column if not exists model                text;
alter table work_orders add column if not exists serial_no            text;
alter table work_orders add column if not exists contact              text;
alter table work_orders add column if not exists crf_no               text;
alter table work_orders add column if not exists time_received        text;
alter table work_orders add column if not exists accessories          text;
alter table work_orders add column if not exists core_tagged          boolean default false;
alter table work_orders add column if not exists condition_on_arrival text;
alter table work_orders add column if not exists received_by          text;
alter table work_orders add column if not exists verified_by          text;

-- Photos are attached as base64 documents (existing 'documents' table),
-- tagged with label 'CRF Photo — ...'. No storage bucket required.

-- ===== 07_job_cards.sql =====
-- ============================================================
-- Step 07: job_cards — the Repair Process engine.
-- One row per work order x stage. Drives the stage queues,
-- Done/N/A completeness, and per-stage costing.
-- Run in Supabase: SQL Editor -> New query -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists job_cards (
  id             bigint generated always as identity primary key,
  work_order_id  bigint not null references work_orders(id) on delete cascade,
  stage          text   not null,
  status         text   not null default 'NotStarted',  -- NotStarted | InProgress | Done | NA
  applicable     boolean not null default true,
  date_in        date,
  date_out       date,
  hours          numeric(10,2) default 0,
  section_rate   numeric(18,2) default 0,
  cost           numeric(18,2) generated always as (round(coalesce(hours,0)*coalesce(section_rate,0),2)) stored,
  notes          text,
  filled_by      text,
  qc_signoff     text,
  updated_at     timestamptz default now(),
  constraint uq_job_cards unique (work_order_id, stage)
);

alter table job_cards enable row level security;
create policy "auth read jc"   on job_cards for select to authenticated using (true);
create policy "auth insert jc" on job_cards for insert to authenticated with check (true);
create policy "auth update jc" on job_cards for update to authenticated using (true) with check (true);
create policy "auth delete jc" on job_cards for delete to authenticated using (true);

create index if not exists ix_job_cards_wo    on job_cards(work_order_id);
create index if not exists ix_job_cards_stage on job_cards(stage);

-- ===== 08_crf_table.sql =====
-- ============================================================
-- Step 08: CRF as its own record (created before the WO).
-- Storeman logs a CRF; Workshop Assistant creates the WO from it.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists crf (
  id                   bigint generated always as identity primary key,
  crf_no               text unique,
  date_received        date,
  time_received        text,
  customer             text,
  core_description     text,
  model                text,
  serial_no            text,
  contact              text,
  accessories          text,
  condition_on_arrival text,
  core_tagged          boolean default false,
  received_by          text,
  verified_by          text,
  status               text not null default 'AwaitingWO',   -- AwaitingWO | Converted
  work_order_id        bigint references work_orders(id),
  created_by           text,
  created_at           timestamptz default now()
);

create table if not exists crf_photos (
  id          bigint generated always as identity primary key,
  crf_id      bigint not null references crf(id) on delete cascade,
  file_name   text,
  data_url    text,
  uploaded_by text,
  created_at  timestamptz default now()
);

-- link + N/A on the work order
alter table work_orders add column if not exists crf_id        bigint references crf(id);
alter table work_orders add column if not exists crf_na        boolean default false;
alter table work_orders add column if not exists crf_na_reason text;

alter table crf enable row level security;
alter table crf_photos enable row level security;
create policy "auth all crf"  on crf        for all to authenticated using (true) with check (true);
create policy "auth all crfp" on crf_photos for all to authenticated using (true) with check (true);

-- ===== 09_quantity.sql =====
-- ============================================================
-- Step 09: Quantity on CRF and Work Order.
-- One CRF/WO per serialized item (cylinders); one CRF/WO with a
-- quantity for a batch of identical non-serialized items (e.g.
-- 3 metal stands for welding).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table crf         add column if not exists quantity int default 1;
alter table work_orders add column if not exists quantity int default 1;

-- ===== 10_labour_two_rates.sql =====
-- ============================================================
-- Step 10: two rates per labour item.
--   actual_rate = real cost (for production cost + variance)
--   sell_rate   = cost + margin (used when drafting the quote)
-- Existing single rate (default_rate) migrates to sell_rate.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table labour_items add column if not exists actual_rate numeric(18,2) default 0;
alter table labour_items add column if not exists sell_rate   numeric(18,2);
update labour_items set sell_rate = default_rate where sell_rate is null;

-- ===== 11_customers.sql =====
-- ============================================================
-- Step 11: Customers master.
-- Managed in Settings; CRF/WO customer fields suggest from this list.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists customers (
  id             bigint generated always as identity primary key,
  name           text not null,
  contact_person text,
  phone          text,
  email          text,
  address        text,
  is_active      boolean default true,
  created_at     timestamptz default now()
);
alter table customers enable row level security;
create policy "auth all customers" on customers for all to authenticated using (true) with check (true);

-- ===== 12_dat_disassembly.sql =====
-- ============================================================
-- Step 12: DAT - Disassembly (Incoming Cylinder Checklist).
-- Doc DAT-DSY-001. One header per WO + one row per component.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists dat_disassembly (
  id                  bigint generated always as identity primary key,
  work_order_id       bigint not null references work_orders(id) on delete cascade unique,
  no_of_hours         numeric(10,2),
  revision            text,
  additional_comments text,
  prepared_by         text,   -- DAT Operator
  sighted_by          text,   -- DAT Supervisor
  status              text not null default 'Draft',  -- Draft | Complete
  created_at          timestamptz default now(),
  updated_at          timestamptz
);
create table if not exists dat_disassembly_lines (
  id             bigint generated always as identity primary key,
  dat_id         bigint not null references dat_disassembly(id) on delete cascade,
  sort_order     int default 0,
  component      text,
  part_no        text,
  availability   text,          -- Yes | No
  qty_available  numeric(10,2),
  qty_missing    numeric(10,2),
  condition      text
);
alter table dat_disassembly       enable row level security;
alter table dat_disassembly_lines enable row level security;
create policy "auth all dat"  on dat_disassembly       for all to authenticated using (true) with check (true);
create policy "auth all datl" on dat_disassembly_lines for all to authenticated using (true) with check (true);

-- ===== 13_dar.sql =====
-- ============================================================
-- Step 13: DAR (Damage Assessment Report).
-- Header per WO + damage-summary lines (19) + detailed component
-- inspection sub-cards (Rod, Barrel, Gland, Piston, Bolts).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists dar (
  id                bigint generated always as identity primary key,
  work_order_id     bigint not null references work_orders(id) on delete cascade unique,
  report_date       date,
  component_hour    numeric(12,2),
  smu_hour          numeric(12,2),
  position          text,
  bore_id_mm        numeric(12,2),
  rod_od_mm         numeric(12,2),
  component_history text,
  status            text not null default 'Draft',   -- Draft | Complete
  created_at        timestamptz default now(),
  updated_at        timestamptz
);
create table if not exists dar_summary_lines (
  id                    bigint generated always as identity primary key,
  dar_id                bigint not null references dar(id) on delete cascade,
  sort_order            int default 0,
  component             text,
  part_no               text,
  qty                   numeric(12,2),
  part_received         text,
  repair_recommendation text,
  comment               text
);
create table if not exists dar_components (
  id               bigint generated always as identity primary key,
  dar_id           bigint not null references dar(id) on delete cascade,
  sort_order       int default 0,
  component        text,
  applicable       boolean default true,
  inspection_hours numeric(12,2),
  meas1            numeric(12,2),
  meas2            numeric(12,2),
  inspection       text,
  remedy           text
);
alter table dar                enable row level security;
alter table dar_summary_lines  enable row level security;
alter table dar_components     enable row level security;
create policy "auth all dar"   on dar               for all to authenticated using (true) with check (true);
create policy "auth all darsl" on dar_summary_lines for all to authenticated using (true) with check (true);
create policy "auth all darc"  on dar_components     for all to authenticated using (true) with check (true);

-- ===== 14_dar_detail.sql =====
-- ============================================================
-- Step 14: per-component detailed measurements for the DAR.
-- Held as flexible JSON (each component page differs: Rod has
-- roughness/straightness/chrome/sizing/eye; Gland/Piston/Bolts
-- have pass/fail checks; etc.).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table dar_components add column if not exists detail jsonb default '{}'::jsonb;

-- ===== 15_costing_worksheet.sql =====
-- ============================================================
-- Step 15: Costing Worksheet (was "Draft Quote") + Flat-Rate table.
-- Adds cost/margin capture so the internal worksheet shows
-- COST | SELL | MARGIN, and the WM-owned flat-rate register.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================

-- Flat-Rate register (Warehouse/Workshop Manager owns this).
-- Keyed by cylinder type; flat rate has NO cost of its own
-- (its cost = the itemised flat-rate parts' carrying cost + labour).
create table if not exists flat_rates (
  id            bigint generated always as identity primary key,
  cylinder_type text not null,
  name          text not null,
  amount        numeric(14,2) not null default 0,
  sort_order    int default 0,
  active        boolean default true,
  created_at    timestamptz default now()
);
alter table flat_rates enable row level security;
drop policy if exists "auth all flatrates" on flat_rates;
create policy "auth all flatrates" on flat_rates for all to authenticated using (true) with check (true);

-- Labour lines: two-rate + category/description split.
-- category = labour item (dropdown); description = free text (repeatable category);
-- rate = SELL rate (price); actual_rate = ACTUAL cost rate; cost_amount = hours*actual_rate.
alter table quote_labour_lines add column if not exists category    text;
alter table quote_labour_lines add column if not exists description text;
alter table quote_labour_lines add column if not exists actual_rate numeric(14,2) default 0;
alter table quote_labour_lines add column if not exists cost_amount numeric(14,2) default 0;
alter table quote_labour_lines add column if not exists locked      boolean default false;

-- Parts lines: part number reference + flat-rate flag.
-- flat_rate=true -> EXCLUDED from sell (covered by the flat fee) but
-- INCLUDED in production cost (Option A) and always itemised for inventory.
alter table quote_parts_lines add column if not exists part_no   text;
alter table quote_parts_lines add column if not exists flat_rate boolean default false;

-- Work order rollups for the worksheet.
alter table work_orders add column if not exists quote_total_cost numeric(14,2) default 0;
alter table work_orders add column if not exists quote_margin     numeric(14,2) default 0;

-- ===== 16_dar_recommendation.sql =====
-- ============================================================
-- Step 16: DAR damage-summary drives labour + parts.
-- Recommendation dropdown (labour item | RE-USE | REPLACE),
-- per-line hours (labour) and inventory link (REPLACE).
-- Costing Worksheet aggregates hours per labour item and pulls
-- REPLACE parts; both overridable without being clobbered.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================

-- DAR summary line: labour hours + inventory link for REPLACE.
alter table dar_summary_lines add column if not exists hours             numeric(12,2);
alter table dar_summary_lines add column if not exists inventory_item_id bigint references inventory_items(id);

-- Costing labour lines: track DAR source + raw aggregated hours + manual override.
alter table quote_labour_lines add column if not exists source        text;          -- 'DAR' | 'DAT' | 'manual'
alter table quote_labour_lines add column if not exists dar_hours      numeric(12,2); -- raw sum from the DAR (reference)
alter table quote_labour_lines add column if not exists hrs_overridden boolean default false;

-- Costing parts lines: track DAR source line + manual qty override.
alter table quote_parts_lines add column if not exists source        text;    -- 'DAR' | 'manual'
alter table quote_parts_lines add column if not exists dar_line_id   bigint;  -- 1:1 with the REPLACE line
alter table quote_parts_lines add column if not exists qty_overridden boolean default false;

-- ===== 17_dar_photos.sql =====
-- ============================================================
-- Step 17: DAR component photos (embedded into the DAR export).
-- Up to 4 per area; Barrel has two areas (main + eye).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists dar_photos (
  id         bigint generated always as identity primary key,
  dar_id     bigint not null references dar(id) on delete cascade,
  component  text not null,          -- Rod | Barrel | Gland | Piston | Bolts
  area       text not null default 'main',  -- 'main' | 'eye' (Barrel Eye)
  sort_order int  default 0,
  data_url   text not null,          -- base64 data URL (image/png or image/jpeg)
  created_at timestamptz default now()
);
create index if not exists dar_photos_dar_idx on dar_photos(dar_id);
alter table dar_photos enable row level security;
drop policy if exists "auth all dar_photos" on dar_photos;
create policy "auth all dar_photos" on dar_photos for all to authenticated using (true) with check (true);

-- ===== 18_quote_seeded.sql =====
-- ============================================================
-- Step 18: seed-once flag for the Costing Worksheet.
-- The DAR seeds the worksheet once; after that it is independently
-- amendable (negotiation). "Re-sync from DAR" adds new items only.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table work_orders add column if not exists quote_seeded boolean default false;

-- ===== 19_job_card_workers.sql =====
-- ============================================================
-- Step 19: multi-worker capture on job cards (Repair Process).
-- workers = [{name, hours}]; job_cards.hours holds the total so the
-- existing cost = hours * section_rate still applies.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table job_cards add column if not exists workers jsonb default '[]'::jsonb;

-- ===== 20_actuals_parts_inv.sql =====
-- ============================================================
-- Step 20: link issued parts to inventory (for stock decrement/return).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table actuals_parts add column if not exists inventory_item_id bigint references inventory_items(id);

-- ===== 21_delivery_date.sql =====
-- ============================================================
-- Step 21: delivery/dispatch date (Gate 3b release-after-invoice).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table work_orders add column if not exists delivery_date date;

-- ===== 22_dispatch.sql =====
-- ============================================================
-- Step 22: Packing & Dispatch — packing slip + delivery docket data.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists dispatch (
  id                 bigint generated always as identity primary key,
  work_order_id      bigint not null references work_orders(id) on delete cascade unique,
  packing_slip_no    text,
  packing_date       date,
  packed_by          text,
  delivery_docket_no text,
  dispatch_date      date,
  delivery_address   text,
  released_by        text,
  received_by        text,
  delivery_method    text default 'delivered',   -- 'delivered' | 'pickup'
  vehicle_plate      text,
  driver_name        text,
  remarks            text,
  items              jsonb default '[]'::jsonb,   -- [{part_no, description, qty, remarks}]
  updated_at         timestamptz default now()
);
alter table dispatch enable row level security;
drop policy if exists "auth all dispatch" on dispatch;
create policy "auth all dispatch" on dispatch for all to authenticated using (true) with check (true);

-- ===== 23_multi_role.sql =====
-- ============================================================
-- Step 23: multiple roles per user.
-- Adds profiles.roles (text[]) and seeds it from the existing single role.
-- The app now grants the permissions of ALL a user's roles.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table profiles add column if not exists roles text[] default '{}';
update profiles set roles = array[role]
  where (roles is null or array_length(roles,1) is null) and role is not null;

-- ===== 24_admin_edit_profiles.sql =====
-- ============================================================
-- Step 24: let the app edit any user's roles (fixes "can't tick roles").
-- The old policy allowed a user to update only their OWN profile row,
-- so an Admin couldn't change a teammate's roles. This opens profile
-- updates to authenticated users (the app already gates the Users &
-- Access screen to Admin). Also re-ensures the roles column exists.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table profiles add column if not exists roles text[] default '{}';
update profiles set roles = array[role]
  where (roles is null or array_length(roles,1) is null) and role is not null;

drop policy if exists "self update own profile" on profiles;
drop policy if exists "auth update profiles" on profiles;
create policy "auth update profiles" on profiles
  for update to authenticated using (true) with check (true);

-- ===== 25_customer_fields.sql =====
-- ============================================================
-- Step 25: richer customer master.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table customers add column if not exists account_no    text;
alter table customers add column if not exists tin           text;   -- Tax ID / TIN
alter table customers add column if not exists payment_terms text;
alter table customers add column if not exists address       text;
alter table customers add column if not exists notes         text;

-- ===== 26_crf_unlock.sql =====
-- Allow Admin to unlock a Converted CRF so an allowed role can fix typos.
alter table crf add column if not exists edit_unlocked boolean default false;

-- ===== 27_allow_viewer_role.sql =====
-- ============================================================
-- Step 27: allow 'Viewer' (and an empty primary) in profiles.role.
-- Cause of "can't untick Workshop Assistant": the old CHECK constraint
-- ck_profile_role listed every role EXCEPT 'Viewer'. Unticking the last
-- non-Viewer role tried to set role='Viewer', which the constraint
-- rejected, so the change silently reverted.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table profiles drop constraint if exists ck_profile_role;
alter table profiles add constraint ck_profile_role check (
  role is null or role in (
    'Admin','Operations Director','Workshop Manager','Assistant Workshop Manager',
    'Warehouse Manager','Workshop Assistant','Purchasing Officer','Storeman/Receiving',
    'Quality & Inspection','Production Technician','Sales/Estimating','Accounting',
    'Warehouse - Dispatch','Viewer'
  )
);

-- Set Paul and Robert to Viewer-only now (only touches rows that already have Viewer).
update profiles
   set roles = array['Viewer'], role = 'Viewer'
 where 'Viewer' = any(roles)
   and (full_name ilike '%paul%' or full_name ilike '%robert%'
        or email ilike '%paul%' or email ilike '%robert%');
