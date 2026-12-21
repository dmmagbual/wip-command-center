-- ============================================================================
-- Step 42: FIX LABOUR-RATE NAME MISMATCH (silent zero-cost bug).
--
-- Job card cost is a generated column: hours x section_rate. section_rate is
-- looked up by matching the labour item NAME to the repair stage NAME exactly.
--
--   Stage "Packing & Dispatch"  vs  labour item "Packing"   -> no match -> 0
--   Stage "Final Inspection"    vs  (no labour item at all) -> no match -> 0
--
-- So hours logged against those stages produced PGK 0.00 and understated both
-- the job's actual labour and its variance.
--
-- This migration aligns the names, adds the missing item, and backfills the
-- rate on job cards that were saved with a zero rate.
-- SAFE TO RE-RUN. Run in Supabase -> SQL Editor.
-- ============================================================================

-- 1) Rename 'Packing' -> 'Packing & Dispatch' (only if the target doesn't exist)
update labour_items
   set name = 'Packing & Dispatch'
 where name = 'Packing'
   and not exists (select 1 from labour_items l2 where l2.name = 'Packing & Dispatch');

-- 2) Add any stage that has no labour item yet, so nothing silently costs zero.
--    Rates are a starting point - set the real ones in Settings > Labour Items.
insert into labour_items (name, default_rate, sort_order)
select v.name, v.rate, v.sort from (values
  ('Packing & Dispatch', 80,  11),
  ('Final Inspection',   90,  12)
) as v(name, rate, sort)
where not exists (select 1 from labour_items l where l.name = v.name);

-- 3) Make sure the actual (cost) rate is populated, not just the sell rate.
update labour_items
   set actual_rate = coalesce(actual_rate, default_rate)
 where actual_rate is null;

-- 4) Backfill job cards that were written with a zero/missing rate while hours
--    were logged. The generated cost column recalculates automatically.
update job_cards jc
   set section_rate = li.actual_rate
  from labour_items li
 where li.name = jc.stage
   and coalesce(jc.hours,0) > 0
   and coalesce(jc.section_rate,0) = 0
   and coalesce(li.actual_rate,0) > 0;

-- Check what changed:
--   select stage, hours, section_rate, cost from job_cards order by id;
-- ============================================================================
