-- ============================================================
-- WIP Command Center — Step 05: seed Settings + Labour Items
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run — uses ON CONFLICT so it won't duplicate rows.
-- ============================================================

-- Make labour item names unique so the seed (and the Settings
-- screen's "add item") can't create duplicates.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'uq_labour_items_name') then
    alter table labour_items add constraint uq_labour_items_name unique (name);
  end if;
end $$;

insert into labour_items (name, default_rate, sort_order) values
  ('Disassembly', 90,  1),
  ('Inspection',  90,  2),
  ('Chroming',    180, 3),
  ('Honing',      160, 4),
  ('Polishing',   140, 5),
  ('Welding',     170, 6),
  ('Machining',   190, 7),
  ('Line Boring', 200, 8),
  ('Assembly',    120, 9),
  ('Painting',    110, 10),
  ('Packing',     80,  11)
on conflict (name) do nothing;

-- Global defaults, editable later from the Settings screen without touching SQL.
insert into app_settings (key, value) values
  ('company_name',              'Akaliko PNG Limited'),
  ('company_address',           'Lae, Papua New Guinea'),   -- update in Settings if this isn't exact
  ('default_currency',          'PGK'),
  ('default_gst_pct',           '10'),
  ('default_parts_markup_pct',  '20'),
  ('default_quote_validity_days','30')
on conflict (key) do update set value = excluded.value;

-- See what's seeded.
select * from labour_items order by sort_order;
select * from app_settings order by key;
