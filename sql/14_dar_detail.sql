-- ============================================================
-- Step 14: per-component detailed measurements for the DAR.
-- Held as flexible JSON (each component page differs: Rod has
-- roughness/straightness/chrome/sizing/eye; Gland/Piston/Bolts
-- have pass/fail checks; etc.).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table dar_components add column if not exists detail jsonb default '{}'::jsonb;
