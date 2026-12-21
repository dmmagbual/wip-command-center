-- ============================================================
-- Step 17: DAR component photos (embedded into the DAR export).
-- Up to 4 per area; Barrel has two areas (main + eye).
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists dar_photos (
  id         bigint generated always as identity primary key,
  dar_id     bigint not null references dar(id) on delete cascade,
  component  text not null,          -- Rod | Barrel | Gland | Piston | Bolts
  area       text not null default 'main',  -- 'main' | 'eye' (Barrel Eye)
  sort_order int  default 0,
  data_url   text not null,          -- base64 data URL (image/png or image/jpeg)
  created_at timestamptz default now()
);
create index if not exists dar_photos_dar_idx on dar_photos(dar_id);
alter table dar_photos enable row level security;
drop policy if exists "auth all dar_photos" on dar_photos;
create policy "auth all dar_photos" on dar_photos for all to authenticated using (true) with check (true);
