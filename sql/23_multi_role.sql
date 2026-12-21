-- ============================================================
-- Step 23: multiple roles per user.
-- Adds profiles.roles (text[]) and seeds it from the existing single role.
-- The app now grants the permissions of ALL a user's roles.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table profiles add column if not exists roles text[] default '{}';
update profiles set roles = array[role]
  where (roles is null or array_length(roles,1) is null) and role is not null;
