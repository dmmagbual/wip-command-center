-- ============================================================================
-- Rollback for Step 28 (security spine). Restores the previous wide-open
-- policies and removes the guard/audit/totals triggers + helper functions.
-- Run only if Step 28 locks people out and you need to revert fast.
-- ============================================================================

-- triggers
drop trigger if exists trg_guard_profiles   on profiles;
drop trigger if exists trg_guard_work_orders on work_orders;
drop trigger if exists trg_guard_crf         on crf;
drop trigger if exists trg_recalc_qll        on quote_labour_lines;
drop trigger if exists trg_recalc_qpl        on quote_parts_lines;
drop trigger if exists trg_recalc_qff        on quote_flat_fees;
drop trigger if exists trg_audit_work_orders on work_orders;
drop trigger if exists trg_audit_profiles    on profiles;
drop trigger if exists trg_audit_crf         on crf;

-- restore open policies on quote line tables
drop policy if exists "qll read" on quote_labour_lines;
drop policy if exists "qll insert" on quote_labour_lines;
drop policy if exists "qll update" on quote_labour_lines;
drop policy if exists "qll delete" on quote_labour_lines;
drop policy if exists "authenticated all quote_labour_lines" on quote_labour_lines;
create policy "authenticated all quote_labour_lines" on quote_labour_lines for all to authenticated using (true) with check (true);

drop policy if exists "qpl read" on quote_parts_lines;
drop policy if exists "qpl insert" on quote_parts_lines;
drop policy if exists "qpl update" on quote_parts_lines;
drop policy if exists "qpl delete" on quote_parts_lines;
drop policy if exists "authenticated all quote_parts_lines" on quote_parts_lines;
create policy "authenticated all quote_parts_lines" on quote_parts_lines for all to authenticated using (true) with check (true);

drop policy if exists "qff read" on quote_flat_fees;
drop policy if exists "qff insert" on quote_flat_fees;
drop policy if exists "qff update" on quote_flat_fees;
drop policy if exists "qff delete" on quote_flat_fees;
drop policy if exists "authenticated all quote_flat_fees" on quote_flat_fees;
create policy "authenticated all quote_flat_fees" on quote_flat_fees for all to authenticated using (true) with check (true);

drop policy if exists "qap insert" on quote_approvals;
drop policy if exists "authenticated insert quote_approvals" on quote_approvals;
create policy "authenticated insert quote_approvals" on quote_approvals for insert to authenticated with check (true);

drop policy if exists "qrev insert" on quote_revisions;
drop policy if exists "authenticated insert quote_revisions" on quote_revisions;
create policy "authenticated insert quote_revisions" on quote_revisions for insert to authenticated with check (true);

-- restore work_orders insert/delete
drop policy if exists "wo insert perm" on work_orders;
drop policy if exists "authenticated insert" on work_orders;
create policy "authenticated insert" on work_orders for insert to authenticated with check (true);
drop policy if exists "wo delete admin" on work_orders;
drop policy if exists "authenticated delete" on work_orders;
create policy "authenticated delete" on work_orders for delete to authenticated using (true);

-- (audit_log table is left in place; harmless. Drop manually if you insist.)
