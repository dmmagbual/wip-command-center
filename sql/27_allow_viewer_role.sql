-- ============================================================
-- Step 27: allow 'Viewer' (and an empty primary) in profiles.role.
-- Cause of "can't untick Workshop Assistant": the old CHECK constraint
-- ck_profile_role listed every role EXCEPT 'Viewer'. Unticking the last
-- non-Viewer role tried to set role='Viewer', which the constraint
-- rejected, so the change silently reverted.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
alter table profiles drop constraint if exists ck_profile_role;
alter table profiles add constraint ck_profile_role check (
  role is null or role in (
    'Admin','Operations Director','Workshop Manager','Assistant Workshop Manager',
    'Warehouse Manager','Workshop Assistant','Purchasing Officer','Storeman/Receiving',
    'Quality & Inspection','Production Technician','Sales/Estimating','Accounting',
    'Warehouse - Dispatch','Viewer'
  )
);

-- Set Paul and Robert to Viewer-only now (only touches rows that already have Viewer).
update profiles
   set roles = array['Viewer'], role = 'Viewer'
 where 'Viewer' = any(roles)
   and (full_name ilike '%paul%' or full_name ilike '%robert%'
        or email ilike '%paul%' or email ilike '%robert%');
