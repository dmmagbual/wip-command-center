-- ============================================================================
-- Step 39: Document numbering becomes PREFIX-YY-MM-0000.
--   e.g. GRN-26-05-0001, MIV-26-05-0001
-- The sequence restarts at 0001 each MONTH, per document type.
--
-- Requires sql/35 (inv_counters, fn_inv_next_ref). SAFE TO RE-RUN.
-- NOTE: documents already numbered under the old PREFIX-YY-0000 scheme keep
-- their existing numbers; new documents use the new format.
-- Run in Supabase -> SQL Editor.
-- ============================================================================

-- 1. Counter is now per prefix + year + month.
alter table inv_counters add column if not exists mo int not null default 0;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'inv_counters_pkey') then
    alter table inv_counters drop constraint inv_counters_pkey;
  end if;
end $$;

-- collapse any duplicate (prefix,yr,mo) rows that the default 0 may have created
delete from inv_counters a using inv_counters b
 where a.ctid < b.ctid and a.prefix = b.prefix and a.yr = b.yr and a.mo = b.mo;

alter table inv_counters add primary key (prefix, yr, mo);

-- 2. New reference format.
create or replace function fn_inv_next_ref(p_prefix text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_yr  int := extract(year  from now())::int;
  v_mo  int := extract(month from now())::int;
  v_seq int;
begin
  insert into inv_counters(prefix, yr, mo, seq) values (p_prefix, v_yr, v_mo, 1)
    on conflict (prefix, yr, mo) do update set seq = inv_counters.seq + 1
    returning seq into v_seq;
  return p_prefix || '-' || to_char(v_yr % 100, 'FM00')
                  || '-' || to_char(v_mo, 'FM00')
                  || '-' || to_char(v_seq, 'FM0000');
end $$;

grant execute on function fn_inv_next_ref(text) to authenticated;

-- ============================================================================
-- End Step 39.
-- ============================================================================
