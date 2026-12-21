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
  id          uuid primary key references auth.users(id) on delete cascade,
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
