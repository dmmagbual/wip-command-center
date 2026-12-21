-- ============================================================
-- Step 21: delivery/dispatch date (Gate 3b release-after-invoice).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table work_orders add column if not exists delivery_date date;
