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
