-- ============================================================
-- Step 19: multi-worker capture on job cards (Repair Process).
-- workers = [{name, hours}]; job_cards.hours holds the total so the
-- existing cost = hours * section_rate still applies.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table job_cards add column if not exists workers jsonb default '[]'::jsonb;
