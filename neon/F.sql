-- ============================================================================
-- Neon follow-up: lock the voucher counters.
-- inv_counters holds the GRN / MIV / JO running numbers. It had no access rules,
-- so any signed-in user could edit it directly. Only the numbering functions
-- (security definer) need it, so signed-in users get no direct access.
-- SAFE TO RE-RUN.
-- ============================================================================
alter table inv_counters enable row level security;
revoke all on inv_counters from authenticated;
