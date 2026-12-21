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
