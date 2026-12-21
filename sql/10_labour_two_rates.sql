-- ============================================================
-- Step 10: two rates per labour item.
--   actual_rate = real cost (for production cost + variance)
--   sell_rate   = cost + margin (used when drafting the quote)
-- Existing single rate (default_rate) migrates to sell_rate.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table labour_items add column if not exists actual_rate numeric(18,2) default 0;
alter table labour_items add column if not exists sell_rate   numeric(18,2);
update labour_items set sell_rate = default_rate where sell_rate is null;
