-- ============================================================================
-- Step 52: AUDIT-REVIEW FIXES (round 2).
--
-- 1) dar_summary_lines.consumables_cost + consumables_note
--    ESTIMATED consumables per repair line (welding rods, acetylene...).
--    Cost-only: flows to the costing worksheet as a flat-rate parts line
--    (production cost, never quoted), giving the estimate side of the
--    consumables variance. Actual side stays MIV + job-card non-stock.
--
-- 2) dar.locked — DB-ENFORCED lock on completed DARs.
--    The UI lock existed but was client-side only. Now: completing a DAR sets
--    locked=true; while locked, ALL writes to the DAR header and its child
--    tables are refused by trigger. The Edit button unlocks (sets
--    locked=false, allowed for DAR editors, audited), re-lock sets it back.
--    Lock state is shared across users — no more per-browser edit override.
--
-- 3) actuals_parts.stage — non-stock consumables recorded on a job card are
--    tagged with the stage, so each printed stage form lists only its own.
--    Deleting a non-stock line is now AUDITED (audit_log).
--
-- 4) job_cards Hydraulic Test fields: test pressure, holding time, result.
--    These print into the F-PRO-022 report.
--
-- Requires sql/49 + sql/50. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- 1 ── estimated consumables ────────────────────────────────────────────────
alter table dar_summary_lines add column if not exists consumables_cost numeric(18,2) default 0;
alter table dar_summary_lines add column if not exists consumables_note text;

-- 2 ── DB-enforced DAR lock ─────────────────────────────────────────────────
alter table dar add column if not exists locked boolean not null default false;
update dar set locked = true where status = 'Complete' and locked = false;

create or replace function app_dar_child_lock_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_locked boolean;
begin
  select locked into v_locked from dar where id = coalesce(NEW.dar_id, OLD.dar_id);
  if coalesce(v_locked,false) and not app_is_admin() then
    raise exception 'DAR is completed and locked - click Edit to unlock it first.';
  end if;
  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end $$;

drop trigger if exists trg_dar_lock_summary on dar_summary_lines;
create trigger trg_dar_lock_summary before insert or update or delete on dar_summary_lines
  for each row execute function app_dar_child_lock_guard();
drop trigger if exists trg_dar_lock_components on dar_components;
create trigger trg_dar_lock_components before insert or update or delete on dar_components
  for each row execute function app_dar_child_lock_guard();
drop trigger if exists trg_dar_lock_photos on dar_photos;
create trigger trg_dar_lock_photos before insert or update or delete on dar_photos
  for each row execute function app_dar_child_lock_guard();

-- Header: while locked (and staying locked), no other change is allowed.
-- Unlocking (locked true->false) and locking (false->true) both pass.
create or replace function app_dar_hdr_lock_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if OLD.locked and NEW.locked and not app_is_admin() then
    raise exception 'DAR is completed and locked - click Edit to unlock it first.';
  end if;
  if OLD.locked is distinct from NEW.locked then
    perform app_audit(case when NEW.locked then 'DAR_LOCK' else 'DAR_UNLOCK' end,
                      'dar', NEW.id::text, jsonb_build_object('work_order_id', NEW.work_order_id));
  end if;
  return NEW;
end $$;

drop trigger if exists trg_dar_hdr_lock on dar;
create trigger trg_dar_hdr_lock before update on dar
  for each row execute function app_dar_hdr_lock_guard();

-- 3 ── stage tag + audited deletes on non-stock consumables ─────────────────
alter table actuals_parts add column if not exists stage text;

create or replace function app_audit_actuals_parts_del() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform app_audit('DELETE','actuals_parts', OLD.id::text,
    jsonb_build_object('work_order_id',OLD.work_order_id,'description',OLD.description,
                       'qty',OLD.actual_qty,'cost',OLD.actual_cost,'stage',OLD.stage));
  return OLD;
end $$;

drop trigger if exists trg_audit_ap_del on actuals_parts;
create trigger trg_audit_ap_del before delete on actuals_parts
  for each row execute function app_audit_actuals_parts_del();

-- 4 ── hydraulic test result fields ─────────────────────────────────────────
alter table job_cards add column if not exists ht_pressure numeric(18,2);
alter table job_cards add column if not exists ht_hold_min numeric(18,2);
alter table job_cards add column if not exists ht_result text;

-- ============================================================================
-- End Step 52.
-- ============================================================================
