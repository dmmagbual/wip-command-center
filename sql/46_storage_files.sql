-- ============================================================================
-- Step 46: FILES MOVE TO SUPABASE STORAGE (out of the database rows).
--
-- Photos and attachments were stored as base64 `data_url` text inside table
-- rows. A single 2 MB photo becomes ~2.7 MB of text in the row, so a work order
-- with ten photos made every read of that job pull ~27 MB, bloated the database
-- and burned egress.
--
-- From now on the FILE lives in Storage and the row only keeps a short path.
-- Existing base64 rows keep working (the app falls back to data_url), so this
-- is safe to apply before the go-live reset clears the test data.
--
-- Requires sql/28 + sql/29. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Private bucket for every work-order file (photos, invoices, dockets...)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('wo-files', 'wo-files', false, 26214400)          -- 25 MB per file
on conflict (id) do update set public = false, file_size_limit = 26214400;

-- ---------------------------------------------------------------------------
-- 2. Access: any signed-in, active user may read; active users may upload.
--    Only Admin may delete outright (documents are voided, never destroyed).
-- ---------------------------------------------------------------------------
drop policy if exists "wo-files read"   on storage.objects;
create policy "wo-files read" on storage.objects for select to authenticated
  using ( bucket_id = 'wo-files' and app_is_active() );

drop policy if exists "wo-files insert" on storage.objects;
create policy "wo-files insert" on storage.objects for insert to authenticated
  with check ( bucket_id = 'wo-files' and app_is_active() );

drop policy if exists "wo-files update" on storage.objects;
create policy "wo-files update" on storage.objects for update to authenticated
  using ( bucket_id = 'wo-files' and app_is_active() );

drop policy if exists "wo-files delete" on storage.objects;
create policy "wo-files delete" on storage.objects for delete to authenticated
  using ( bucket_id = 'wo-files' and app_is_admin() );

-- ---------------------------------------------------------------------------
-- 3. Rows now carry a storage path instead of the file itself.
--    data_url stays for the legacy test records until sql/99 clears them.
-- ---------------------------------------------------------------------------
alter table documents  add column if not exists storage_path text;
alter table crf_photos add column if not exists storage_path text;
alter table dar_photos add column if not exists storage_path text;

create index if not exists idx_documents_storage  on documents(storage_path);
create index if not exists idx_crf_photos_storage on crf_photos(storage_path);
create index if not exists idx_dar_photos_storage on dar_photos(storage_path);

-- dar_photos.data_url was NOT NULL — new rows store a path instead.
alter table dar_photos alter column data_url drop not null;

-- ---------------------------------------------------------------------------
-- 4. How much base64 is still sitting in the database? (informational)
--    select pg_size_pretty(sum(octet_length(coalesce(data_url,'')))::bigint)
--      from documents;
-- ---------------------------------------------------------------------------

-- ============================================================================
-- End Step 46.
-- ============================================================================
