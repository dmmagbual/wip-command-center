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
