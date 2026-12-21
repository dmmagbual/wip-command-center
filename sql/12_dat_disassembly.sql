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
