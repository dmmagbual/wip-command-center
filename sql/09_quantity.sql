-- ============================================================
-- Step 09: Quantity on CRF and Work Order.
-- One CRF/WO per serialized item (cylinders); one CRF/WO with a
-- quantity for a batch of identical non-serialized items (e.g.
-- 3 metal stands for welding).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table crf         add column if not exists quantity int default 1;
alter table work_orders add column if not exists quantity int default 1;
