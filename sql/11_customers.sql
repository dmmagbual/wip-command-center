-- ============================================================
-- Step 11: Customers master.
-- Managed in Settings; CRF/WO customer fields suggest from this list.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists customers (
  id             bigint generated always as identity primary key,
  name           text not null,
  contact_person text,
  phone          text,
  email          text,
  address        text,
  is_active      boolean default true,
  created_at     timestamptz default now()
);
alter table customers enable row level security;
create policy "auth all customers" on customers for all to authenticated using (true) with check (true);
