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
