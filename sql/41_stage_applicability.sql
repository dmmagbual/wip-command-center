-- ============================================================================
-- Step 41: JOB TYPES + STAGE APPLICABILITY.
--
-- 1) FIXES A LIVE BUG: ck_wo_type still only allowed STANDARD/WARRANTY/INTERNAL,
--    so creating any Sale work order (NEW CYLINDER / REMAN CYLINDER / SCRAP)
--    would fail with a check-constraint violation. The constraint is rebuilt
--    with every type the app offers.
--
-- 2) Adds the two new types:
--      FABRICATION - built from scratch, no core. Skips Disassembly &
--                    Inspection but STILL needs a Costing Worksheet and OD
--                    approval (it is a priced customer job, not a sale).
--      PARTS       - over-the-counter parts sale.
--
-- 3) stage_overrides: stages the Workshop Manager has pulled back in on a job
--    where they would normally be N/A. Set only through fn_stage_override(),
--    which enforces the role and writes an audit entry.
--
-- Requires sql/28 + sql/29. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

alter table work_orders drop constraint if exists ck_wo_type;
alter table work_orders add constraint ck_wo_type check (wo_type in (
  'STANDARD','WARRANTY','INTERNAL','FABRICATION',
  'NEW CYLINDER','REMAN CYLINDER','PARTS','SCRAP'
));

alter table work_orders
  add column if not exists stage_overrides text[] not null default '{}';

-- ---------------------------------------------------------------------------
-- fn_stage_override(work_order, stage, on)
--   Workshop Manager (or Admin) may mark a normally-skipped stage as applicable
--   for one job, or remove that override again. Every change is audited.
-- ---------------------------------------------------------------------------
create or replace function fn_stage_override(p_wo bigint, p_stage text, p_on boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_list text[];
begin
  if not app_has_any(array['Workshop Manager']) then
    raise exception 'Only the Workshop Manager (or an Admin) can change which stages apply to a job.';
  end if;
  if p_stage is null or length(trim(p_stage)) = 0 then
    raise exception 'Stage is required.';
  end if;

  select coalesce(stage_overrides,'{}') into v_list from work_orders where id = p_wo;
  if not found then raise exception 'Work Order not found.'; end if;

  if p_on then
    if not (p_stage = any(v_list)) then v_list := array_append(v_list, p_stage); end if;
  else
    v_list := array_remove(v_list, p_stage);
  end if;

  update work_orders set stage_overrides = v_list where id = p_wo;

  perform app_audit('stage_override','work_order',p_wo::text,
    jsonb_build_object('stage',p_stage,'applicable',p_on));

  return jsonb_build_object('work_order_id',p_wo,'stage_overrides',v_list);
end $$;

grant execute on function fn_stage_override(bigint,text,boolean) to authenticated;

-- ============================================================================
-- End Step 41.
-- ============================================================================
