-- ============================================================================
-- Step 31: BETA MODE — open access so the whole team can explore every feature.
--
-- Does two things:
--  1) Ensures the profiles guard allows backend edits (same fix as sql/30), and
--     normalises every user's roles[] so role and roles agree (fixes "can't be
--     recognised as Admin / can't assign roles").
--  2) Opens the permission matrix: every workflow area is granted to every role,
--     so any tester can create CRFs, build/approve quotes, run all repair stages,
--     invoice, dispatch, and edit inventory. Admin still always has full access;
--     Viewer stays read-only.
--
-- Requires sql/28 + sql/29. SAFE TO RE-RUN.
-- To END beta and restore role limits: delete the app_settings row (see bottom)
-- or re-set the matrix in Settings ▸ Repair Permissions.
-- ============================================================================

-- 1a. Backend-safe profiles guard (so this script + the dashboard can edit users)
create or replace function app_guard_profiles() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or app_is_admin() then return NEW; end if;
  if NEW.id <> auth.uid() then
    raise exception 'Not allowed to edit another user''s profile';
  end if;
  if NEW.roles is distinct from OLD.roles
     or NEW.role is distinct from OLD.role
     or NEW.is_active is distinct from OLD.is_active then
    raise exception 'Only an Admin can change roles or active status';
  end if;
  return NEW;
end $$;

-- 1b. Make sure roles[] is never empty/stale (mirror the single role into it)
update profiles
   set roles = array[role]
 where role is not null
   and (roles is null or array_length(roles,1) is null);

-- 1c. Guarantee your Admin (edit the email if different)
update profiles
   set roles = array['Admin'], role = 'Admin', is_active = true
 where email ilike 'danilomagbual@gmail.com';

-- 2. Open the matrix: every area -> every role (beta).
--    Keeps each tester's own role identity, but lets any role edit everything.
insert into app_settings(key, value)
values ('repair_permissions', $json${
  "crf":      ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "wo":       ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "quote":    ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "approve":  ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "dat":      ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "dar":      ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "stage":    ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "dispatch": ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "parts":    ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"],
  "invoice":  ["Operations Director","Workshop Manager","Assistant Workshop Manager","Warehouse Manager","Workshop Assistant","Purchasing Officer","Storeman/Receiving","Quality & Inspection","Production Technician","Sales/Estimating","Accounting","Warehouse - Dispatch"]
}$json$)
on conflict (key) do update set value = excluded.value;

-- Confirm:
-- select key, value from app_settings where key='repair_permissions';
-- select email, role, roles, is_active from profiles order by email;

-- ----------------------------------------------------------------------------
-- OPTION B (fully open — everyone becomes Admin, incl. Settings/Users/delete):
--   update profiles set roles = array['Admin'], role = 'Admin', is_active = true;
--
-- END OF BETA (restore role limits to the app defaults):
--   delete from app_settings where key = 'repair_permissions';
-- ----------------------------------------------------------------------------
