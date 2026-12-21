-- ============================================================
-- Step 02: give logged-in users a "key" to read work_orders
-- Run in Supabase: SQL Editor -> New query -> paste -> Run
-- ------------------------------------------------------------
-- RLS keeps the table locked. This policy hands a key ONLY to
-- users who are logged in (authenticated). The public still
-- sees nothing. We'll refine by role in a later phase.
-- ============================================================

create policy "authenticated can read work_orders"
on work_orders
for select
to authenticated
using (true);
