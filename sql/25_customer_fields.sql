-- ============================================================
-- Step 25: richer customer master.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table customers add column if not exists account_no    text;
alter table customers add column if not exists tin           text;   -- Tax ID / TIN
alter table customers add column if not exists payment_terms text;
alter table customers add column if not exists address       text;
alter table customers add column if not exists notes         text;
