-- ============================================================================
-- Step 40: CRF becomes the JOB ORDER RECORD — the single gate for every job.
--
-- Every work order now starts from a Job Order Record, whether or not a core
-- was physically received:
--   record_type = 'CORE'   -> a core/material was received (full receiving form)
--   record_type = 'NOCORE' -> nothing received (cylinder sale, internal /
--                             fabrication job). Requires a reason and is
--                             stamped "NO CORE OR MATERIAL RECEIVED".
--
--   job_order_no  = JO-00001 running number, issued by fn_next_job_order_no().
--
-- This also replaces the old count-based CRF numbering (CRF-AP-000001), which
-- could re-issue an existing number after a delete and trip the unique index.
--
-- Requires sql/39 (inv_counters with the mo column). SAFE TO RE-RUN.
-- Run in Supabase -> SQL Editor.
-- ============================================================================

alter table crf
  add column if not exists record_type    text not null default 'CORE',
  add column if not exists job_order_no   text,
  add column if not exists no_core_reason text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_crf_record_type') then
    alter table crf add constraint ck_crf_record_type check (record_type in ('CORE','NOCORE'));
  end if;
end $$;

create unique index if not exists ux_crf_job_order_no on crf(job_order_no) where job_order_no is not null;

-- Work orders carry the flag too, so the register/printouts can show it without
-- re-reading the Job Order Record.
alter table work_orders
  add column if not exists no_core        boolean not null default false,
  add column if not exists no_core_reason text;

-- Existing records keep their history: carry the old CRF number across.
update crf set job_order_no = crf_no where job_order_no is null;

-- ---------------------------------------------------------------------------
-- Running Job Order number: JO-00001. Uses the same counter table as GRN/MIV
-- but in a non-dated bucket (yr=0, mo=0) so it never resets.
-- ---------------------------------------------------------------------------
create or replace function fn_next_job_order_no() returns text
language plpgsql security definer set search_path = public as $$
declare v_seq int;
begin
  insert into inv_counters(prefix, yr, mo, seq) values ('JO', 0, 0, 1)
    on conflict (prefix, yr, mo) do update set seq = inv_counters.seq + 1
    returning seq into v_seq;
  return 'JO-' || to_char(v_seq, 'FM00000');
end $$;

grant execute on function fn_next_job_order_no() to authenticated;

-- Start the counter above anything already issued, so we never collide.
do $$
declare v_max int;
begin
  select coalesce(max(nullif(regexp_replace(coalesce(job_order_no,''), '\D', '', 'g'), ''))::int, 0)
    into v_max from crf;
  insert into inv_counters(prefix, yr, mo, seq) values ('JO', 0, 0, v_max)
    on conflict (prefix, yr, mo) do update set seq = greatest(inv_counters.seq, v_max);
end $$;

-- ============================================================================
-- End Step 40.
-- ============================================================================
