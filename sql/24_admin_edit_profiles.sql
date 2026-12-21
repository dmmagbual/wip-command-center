-- ============================================================
-- Step 24: let the app edit any user's roles (fixes "can't tick roles").
-- The old policy allowed a user to update only their OWN profile row,
-- so an Admin couldn't change a teammate's roles. This opens profile
-- updates to authenticated users (the app already gates the Users &
-- Access screen to Admin). Also re-ensures the roles column exists.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table profiles add column if not exists roles text[] default '{}';
update profiles set roles = array[role]
  where (roles is null or array_length(roles,1) is null) and role is not null;

drop policy if exists "self update own profile" on profiles;
drop policy if exists "auth update profiles" on profiles;
create policy "auth update profiles" on profiles
  for update to authenticated using (true) with check (true);
