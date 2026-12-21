-- ============================================================================
-- Step 50: JOB CARD TIME IN/OUT + NON-STOCK CONSUMABLES.
--
-- 1) job_cards.time_in / time_out ("HH:MM") — the paper job card forms have
--    Time In / Time OUT; the app previously had nowhere to record them.
--
-- 2) Non-stock consumables (gas, shared shop supplies) recorded on the job
--    card go into actuals_parts with inventory_item_id NULL so they flow into
--    ACTUAL COST through the existing pipeline — no second ledger.
--    Stock-tracked consumables keep flowing ONLY via the MIV (one pipe;
--    the job card just displays them).
--
--    RLS: stage editors (app_perm('stage')) may insert/delete ONLY non-stock
--    rows (inventory_item_id is null). Stock rows remain parts-permission.
--
-- SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

alter table job_cards add column if not exists time_in  text;
alter table job_cards add column if not exists time_out text;

drop policy if exists "ap ins nonstock stage" on actuals_parts;
create policy "ap ins nonstock stage" on actuals_parts for insert to authenticated
  with check ( app_perm('stage') and inventory_item_id is null );

drop policy if exists "ap del nonstock stage" on actuals_parts;
create policy "ap del nonstock stage" on actuals_parts for delete to authenticated
  using ( app_perm('stage') and inventory_item_id is null );
