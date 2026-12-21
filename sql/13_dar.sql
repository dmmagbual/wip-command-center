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
