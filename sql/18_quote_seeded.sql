-- ============================================================
-- Step 18: seed-once flag for the Costing Worksheet.
-- The DAR seeds the worksheet once; after that it is independently
-- amendable (negotiation). "Re-sync from DAR" adds new items only.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table work_orders add column if not exists quote_seeded boolean default false;
