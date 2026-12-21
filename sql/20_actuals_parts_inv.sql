-- ============================================================
-- Step 20: link issued parts to inventory (for stock decrement/return).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table actuals_parts add column if not exists inventory_item_id bigint references inventory_items(id);
