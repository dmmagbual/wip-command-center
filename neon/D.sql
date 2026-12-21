
-- ===== 47_costing_method.sql =====
-- ============================================================================
-- Step 47: MANUAL COSTING METHOD on the Costing Worksheet.
--
-- Some jobs cannot be structured line-by-line (prices vary, one-off work). The
-- worksheet now has two methods:
--
--   ITEMISED (default) - today's behaviour: seeded from the DAR, labour +
--                        parts + flat fees all count toward the quote.
--   MANUAL             - not linked to the DAR or the repair process. The
--                        Workshop Manager types description + amount lines and
--                        their sum IS the quoted sell price. Any itemised lines
--                        are kept but EXCLUDED from the total, so switching
--                        back loses nothing.
--
-- In MANUAL there is no cost estimate, so quote_total_cost and quote_margin are
-- set to NULL rather than pretending the whole sell price is profit. Actual
-- cost still comes from job cards + the inventory ledger, and the Actuals tab
-- shows REALISED margin instead of variance.
--
-- Requires sql/28 (app_recalc_wo_totals). SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

alter table work_orders
  add column if not exists costing_method text not null default 'ITEMISED';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_wo_costing_method') then
    alter table work_orders add constraint ck_wo_costing_method
      check (costing_method in ('ITEMISED','MANUAL'));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- The authoritative totals engine must respect the method, otherwise it would
-- recompute using the itemised lines and overwrite the manual price.
-- ---------------------------------------------------------------------------
create or replace function app_recalc_wo_totals(p_wo bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_lab numeric(18,2); v_fee numeric(18,2); v_parts numeric(18,2);
  v_before numeric(18,2); v_gstpct numeric(9,4); v_gst numeric(18,2);
  v_labcost numeric(18,2); v_partcost numeric(18,2); v_totcost numeric(18,2);
  v_method text;
begin
  select coalesce(costing_method,'ITEMISED'), coalesce(gst_pct,0)
    into v_method, v_gstpct
    from work_orders where id = p_wo;

  select coalesce(sum(amount),0) into v_fee from quote_flat_fees where work_order_id = p_wo;

  if v_method = 'MANUAL' then
    -- Only the manual description+amount lines count. Itemised lines are kept
    -- on the record but contribute nothing, and there is no cost estimate.
    v_lab := 0; v_parts := 0;
    v_before := v_fee;
    v_gst := round(v_before * v_gstpct, 2);

    perform set_config('app.bypass_guard','on',true);
    update work_orders set
      quote_subtotal_labour   = 0,
      quote_subtotal_flatfees = v_fee,
      quote_subtotal_parts    = 0,
      quote_gst_amount        = v_gst,
      quoted_amount           = v_before + v_gst,
      quote_total_cost        = null,     -- no estimate in manual mode
      quote_margin            = null,     -- margin is only known from actuals
      updated_at              = now()
    where id = p_wo;
    perform set_config('app.bypass_guard','off',true);
    return;
  end if;

  -- ITEMISED (unchanged behaviour)
  select coalesce(sum(amount),0) into v_lab from quote_labour_lines where work_order_id = p_wo;
  select coalesce(sum(case when coalesce(flat_rate,false) then 0 else line_total end),0) into v_parts
         from quote_parts_lines where work_order_id = p_wo;
  select coalesce(sum(cost_amount),0) into v_labcost from quote_labour_lines where work_order_id = p_wo;
  select coalesce(sum(coalesce(qty,0)*coalesce(unit_cost,0)),0) into v_partcost from quote_parts_lines where work_order_id = p_wo;

  v_before  := v_lab + v_fee + v_parts;
  v_gst     := round(v_before * v_gstpct, 2);
  v_totcost := v_labcost + v_partcost;

  perform set_config('app.bypass_guard','on',true);
  update work_orders set
    quote_subtotal_labour   = v_lab,
    quote_subtotal_flatfees = v_fee,
    quote_subtotal_parts    = v_parts,
    quote_gst_amount        = v_gst,
    quoted_amount           = v_before + v_gst,
    quote_total_cost        = v_totcost,
    quote_margin            = v_before - v_totcost,
    updated_at              = now()
  where id = p_wo;
  perform set_config('app.bypass_guard','off',true);
end $$;

-- ---------------------------------------------------------------------------
-- Switching the method: quote-builders only, audited, and refused once the
-- quote is approved or the job invoiced.
-- ---------------------------------------------------------------------------
create or replace function fn_set_costing_method(p_wo bigint, p_method text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_status text; v_qstatus text;
begin
  if not app_perm('quote') then
    raise exception 'You do not have permission to change the costing method.';
  end if;
  p_method := upper(coalesce(p_method,''));
  if p_method not in ('ITEMISED','MANUAL') then
    raise exception 'Unknown costing method: %', p_method;
  end if;

  select wo_status, quote_status into v_status, v_qstatus from work_orders where id = p_wo;
  if not found then raise exception 'Work Order not found.'; end if;
  if v_status = 'COMPLETED' then
    raise exception 'This job is invoiced — the costing method can no longer be changed.';
  end if;
  if coalesce(v_qstatus,'') = 'Approved' then
    raise exception 'The quote is approved — reopen it for revision before changing the costing method.';
  end if;

  perform set_config('app.bypass_guard','on',true);
  update work_orders set costing_method = p_method, updated_at = now() where id = p_wo;
  perform set_config('app.bypass_guard','off',true);

  perform app_recalc_wo_totals(p_wo);

  perform app_audit('costing_method','work_order',p_wo::text,
    jsonb_build_object('method',p_method));

  return jsonb_build_object('work_order_id',p_wo,'costing_method',p_method);
end $$;

grant execute on function fn_set_costing_method(bigint,text) to authenticated;

-- ============================================================================
-- End Step 47.
-- ============================================================================

-- ===== 48_manual_costing_fix.sql =====
-- ============================================================================
-- Step 48: CORRECT THE MANUAL COSTING MODEL.
--
-- Step 47 treated MANUAL as "flat fees only" and excluded the labour and parts
-- sections. That was wrong. Manual costing is still ITEMISED - the estimator
-- types the lines by hand - it simply is not LINKED to anything:
--
--   * labour lines: description + amount typed by hand (no hours, no rates)
--   * parts lines : description + qty + price typed by hand (no inventory link)
--   * other charges: as before
--   -> the sum of all three IS the quoted sell price.
--
-- There is still no COST estimate in manual mode (nothing carries a cost rate
-- or a carrying cost), so quote_total_cost and quote_margin stay NULL and the
-- Actuals tab shows realised margin from actual labour + actual materials.
--
-- Requires sql/47. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

create or replace function app_recalc_wo_totals(p_wo bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_lab numeric(18,2); v_fee numeric(18,2); v_parts numeric(18,2);
  v_before numeric(18,2); v_gstpct numeric(9,4); v_gst numeric(18,2);
  v_labcost numeric(18,2); v_partcost numeric(18,2); v_totcost numeric(18,2);
  v_method text;
begin
  select coalesce(costing_method,'ITEMISED'), coalesce(gst_pct,0)
    into v_method, v_gstpct
    from work_orders where id = p_wo;

  select coalesce(sum(amount),0) into v_lab from quote_labour_lines where work_order_id = p_wo;
  select coalesce(sum(amount),0) into v_fee from quote_flat_fees    where work_order_id = p_wo;
  select coalesce(sum(case when coalesce(flat_rate,false) then 0 else line_total end),0) into v_parts
         from quote_parts_lines where work_order_id = p_wo;

  v_before := v_lab + v_fee + v_parts;
  v_gst    := round(v_before * v_gstpct, 2);

  if v_method = 'MANUAL' then
    -- Everything is typed by hand and carries no cost basis, so the sell total
    -- is the sum of all three parts and the cost/margin are simply unknown.
    perform set_config('app.bypass_guard','on',true);
    update work_orders set
      quote_subtotal_labour   = v_lab,
      quote_subtotal_flatfees = v_fee,
      quote_subtotal_parts    = v_parts,
      quote_gst_amount        = v_gst,
      quoted_amount           = v_before + v_gst,
      quote_total_cost        = null,
      quote_margin            = null,
      updated_at              = now()
    where id = p_wo;
    perform set_config('app.bypass_guard','off',true);
    return;
  end if;

  -- ITEMISED: lines carry cost rates and carrying costs, so margin is known.
  select coalesce(sum(cost_amount),0) into v_labcost from quote_labour_lines where work_order_id = p_wo;
  select coalesce(sum(coalesce(qty,0)*coalesce(unit_cost,0)),0) into v_partcost from quote_parts_lines where work_order_id = p_wo;
  v_totcost := v_labcost + v_partcost;

  perform set_config('app.bypass_guard','on',true);
  update work_orders set
    quote_subtotal_labour   = v_lab,
    quote_subtotal_flatfees = v_fee,
    quote_subtotal_parts    = v_parts,
    quote_gst_amount        = v_gst,
    quoted_amount           = v_before + v_gst,
    quote_total_cost        = v_totcost,
    quote_margin            = v_before - v_totcost,
    updated_at              = now()
  where id = p_wo;
  perform set_config('app.bypass_guard','off',true);
end $$;

-- Re-sync any work orders already switched to manual under the old rules.
do $$
declare r record;
begin
  for r in select id from work_orders where costing_method = 'MANUAL' loop
    perform app_recalc_wo_totals(r.id);
  end loop;
end $$;

-- ============================================================================
-- End Step 48.
-- ============================================================================

-- ===== 49_dar_subcomponents.sql =====
-- ============================================================================
-- Step 49: DAR SUB-COMPONENTS + NARRATIVE DAMAGE SUMMARY + MEASUREMENT ITEMS.
--
-- 1) dar_summary_lines.sub_component
--    Repair actions differ per sub-component (Rod vs Rod eye). The summary now
--    carries SUB COMPONENT (the specific item, matches the Excel printout) and
--    COMPONENT (the main assembly: Rod / Barrel / Gland / Piston / Bolts).
--    Sub-components are OPTIONAL rows — a simple job keeps one row per
--    component and looks exactly like before.
--
-- 2) dar.damage_summary
--    Free-text narrative "DAMAGE SUMMARY & REPAIR RECOMMENDATION" under
--    Component Information. Narrative only — pricing stays on the itemised
--    summary lines.
--
-- 3) dar_meas_items
--    Settings-managed measurement/checklist items per component page
--    (replaces the hard-coded lists). Admin edits them centrally so the DAR
--    printout stays a controlled document. Seeded with the current defaults,
--    including the corrected BOLTS list (Socket Bolts, Cushion Sleeve,
--    Seal Kit, Bleeder).
--
-- SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- 1 ── sub-component column ─────────────────────────────────────────────────
alter table dar_summary_lines
  add column if not exists sub_component text;

-- Existing rows: the old single "component" value becomes the sub-component,
-- and the main component is remapped where the assembly is unambiguous.
-- Runs only where sub_component is still null, so re-running changes nothing.
update dar_summary_lines set
  sub_component = component,
  component = case
    when component in ('Rod','Rod eye','Bushing RE','Pin Wiper RE') then 'Rod'
    when component in ('Barrel','Barrel eye','Bushing BE','Pin Wiper BE','Air Vent') then 'Barrel'
    when component in ('Gland','Snap ring') then 'Gland'
    when component in ('Piston','Piston Nut','Ball Steel','Grub screw') then 'Piston'
    when component in ('Socket bolt','Cushion sleeve','Seals') then 'Bolts'
    else component
  end
where sub_component is null;

-- 2 ── narrative damage summary ─────────────────────────────────────────────
alter table dar
  add column if not exists damage_summary text;

-- 3 ── measurement / checklist items (Settings-managed) ─────────────────────
create table if not exists dar_meas_items (
  id bigint generated by default as identity primary key,
  component text not null,          -- Rod / Barrel / Gland / Piston / Bolts
  title text not null,              -- e.g. 'Socket Bolts'
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

alter table dar_meas_items enable row level security;

drop policy if exists "dmi read" on dar_meas_items;
create policy "dmi read" on dar_meas_items for select to authenticated using (true);

drop policy if exists "dmi ins" on dar_meas_items;
create policy "dmi ins" on dar_meas_items for insert to authenticated
  with check ( app_is_admin() );

drop policy if exists "dmi upd" on dar_meas_items;
create policy "dmi upd" on dar_meas_items for update to authenticated
  using ( app_is_admin() ) with check ( app_is_admin() );

drop policy if exists "dmi del" on dar_meas_items;
create policy "dmi del" on dar_meas_items for delete to authenticated
  using ( app_is_admin() );

-- Seed defaults once (skip if any rows exist so admin edits are never undone).
insert into dar_meas_items (component, title, sort_order)
select * from (values
  ('Gland','Sizing',1),
  ('Gland','Oil Port',2),
  ('Gland','Collar',3),
  ('Piston','Sizing',1),
  ('Piston','Thread Condition',2),
  ('Bolts','Socket Bolts',1),
  ('Bolts','Cushion Sleeve',2),
  ('Bolts','Seal Kit',3),
  ('Bolts','Bleeder',4)
) as v(component, title, sort_order)
where not exists (select 1 from dar_meas_items);

-- ===== 50_job_card_time_consumables.sql =====
-- ============================================================================
-- Step 50: JOB CARD TIME IN/OUT + NON-STOCK CONSUMABLES.
--
-- 1) job_cards.time_in / time_out ("HH:MM") — the paper job card forms have
--    Time In / Time OUT; the app previously had nowhere to record them.
--
-- 2) Non-stock consumables (gas, shared shop supplies) recorded on the job
--    card go into actuals_parts with inventory_item_id NULL so they flow into
--    ACTUAL COST through the existing pipeline — no second ledger.
--    Stock-tracked consumables keep flowing ONLY via the MIV (one pipe;
--    the job card just displays them).
--
--    RLS: stage editors (app_perm('stage')) may insert/delete ONLY non-stock
--    rows (inventory_item_id is null). Stock rows remain parts-permission.
--
-- SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

alter table job_cards add column if not exists time_in  text;
alter table job_cards add column if not exists time_out text;

drop policy if exists "ap ins nonstock stage" on actuals_parts;
create policy "ap ins nonstock stage" on actuals_parts for insert to authenticated
  with check ( app_perm('stage') and inventory_item_id is null );

drop policy if exists "ap del nonstock stage" on actuals_parts;
create policy "ap del nonstock stage" on actuals_parts for delete to authenticated
  using ( app_perm('stage') and inventory_item_id is null );

-- ===== 51_labour_flat_rate.sql =====
-- ============================================================================
-- Step 51: FLAT-RATE TICK ON LABOUR LINES (Costing Worksheet Part 1).
--
-- Same Option-A model as parts: a labour line ticked "flat-rate" is covered
-- by the flat fee, so it is EXCLUDED from the quoted sell subtotal but its
-- cost (hours x actual rate) stays INSIDE production cost — margin stays
-- honest, the customer is not double-charged.
--
-- Requires sql/48 (this replaces app_recalc_wo_totals with a version that
-- excludes flat-rate labour from the sell side). SAFE TO RE-RUN.
-- ============================================================================

alter table quote_labour_lines
  add column if not exists flat_rate boolean not null default false;

create or replace function app_recalc_wo_totals(p_wo bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_lab numeric(18,2); v_fee numeric(18,2); v_parts numeric(18,2);
  v_before numeric(18,2); v_gstpct numeric(9,4); v_gst numeric(18,2);
  v_labcost numeric(18,2); v_partcost numeric(18,2); v_totcost numeric(18,2);
  v_method text;
begin
  select coalesce(costing_method,'ITEMISED'), coalesce(gst_pct,0)
    into v_method, v_gstpct
    from work_orders where id = p_wo;

  -- Charged labour only: flat-rate labour is covered by the flat fee.
  select coalesce(sum(case when coalesce(flat_rate,false) then 0 else amount end),0)
    into v_lab from quote_labour_lines where work_order_id = p_wo;
  select coalesce(sum(amount),0) into v_fee from quote_flat_fees    where work_order_id = p_wo;
  select coalesce(sum(case when coalesce(flat_rate,false) then 0 else line_total end),0) into v_parts
         from quote_parts_lines where work_order_id = p_wo;

  v_before := v_lab + v_fee + v_parts;
  v_gst    := round(v_before * v_gstpct, 2);

  if v_method = 'MANUAL' then
    perform set_config('app.bypass_guard','on',true);
    update work_orders set
      quote_subtotal_labour   = v_lab,
      quote_subtotal_flatfees = v_fee,
      quote_subtotal_parts    = v_parts,
      quote_gst_amount        = v_gst,
      quoted_amount           = v_before + v_gst,
      quote_total_cost        = null,
      quote_margin            = null,
      updated_at              = now()
    where id = p_wo;
    perform set_config('app.bypass_guard','off',true);
    return;
  end if;

  -- ITEMISED: production cost includes ALL labour and ALL parts (flat-rate too).
  select coalesce(sum(cost_amount),0) into v_labcost from quote_labour_lines where work_order_id = p_wo;
  select coalesce(sum(coalesce(qty,0)*coalesce(unit_cost,0)),0) into v_partcost from quote_parts_lines where work_order_id = p_wo;
  v_totcost := v_labcost + v_partcost;

  perform set_config('app.bypass_guard','on',true);
  update work_orders set
    quote_subtotal_labour   = v_lab,
    quote_subtotal_flatfees = v_fee,
    quote_subtotal_parts    = v_parts,
    quote_gst_amount        = v_gst,
    quoted_amount           = v_before + v_gst,
    quote_total_cost        = v_totcost,
    quote_margin            = v_before - v_totcost,
    updated_at              = now()
  where id = p_wo;
  perform set_config('app.bypass_guard','off',true);
end $$;

-- ============================================================================
-- End Step 51.
-- ============================================================================

-- ===== 52_audit_fixes_round2.sql =====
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

-- ===== 53_inventory_items_admin_lock.sql =====
-- ============================================================================
-- Step 53: LOCK DOWN inventory_items EDIT/DELETE TO ADMIN AT THE DATABASE.
--
-- inventory_items has carried the original wide-open policy from sql/04
-- ("authenticated all ... using(true) with check(true)") the whole time — it
-- was never brought into the security spine (sql/28-29) the way customers,
-- documents, app_settings and labour_items were. That means any authenticated
-- user, of any role, can currently edit or delete a catalogue item via the API,
-- even though the app UI only shows those controls to Warehouse Manager/Admin.
--
-- This migration matches the app change (2026-07-21): editing an existing
-- item's fields and deleting an item become Admin-only. Adding a new item and
-- importing opening stock stay available to Warehouse Manager or Admin, same
-- as before. Read stays open (everyone with Inventory access needs to see stock).
--
-- Also audits deletes, the same way sql/52 audits actuals_parts deletes — an
-- append-only trail of which item was removed, by who, and what it looked like.
--
-- Requires sql/28 + sql/29 (app_is_admin / app_has_any / app_audit).
-- SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

do $$
declare pol record;
begin
  for pol in select policyname from pg_policies where schemaname='public' and tablename='inventory_items' loop
    execute format('drop policy if exists %I on inventory_items', pol.policyname);
  end loop;
end $$;

alter table inventory_items enable row level security;

create policy "inventory_items_read" on inventory_items for select to authenticated using (true);

create policy "inventory_items_ins" on inventory_items for insert to authenticated
  with check ( app_has_any(array['Warehouse Manager']) or app_is_admin() );

create policy "inventory_items_upd" on inventory_items for update to authenticated
  using ( app_is_admin() ) with check ( app_is_admin() );

create policy "inventory_items_del" on inventory_items for delete to authenticated
  using ( app_is_admin() );

-- ---------------------------------------------------------------------------
-- Audit deletes (the existing trg_audit_inventory trigger from sql/29 already
-- logs unit_cost changes on update; this adds the delete side).
-- ---------------------------------------------------------------------------
create or replace function app_audit_inventory_del() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform app_audit('DELETE','inventory_item', OLD.id::text,
    jsonb_build_object('sku',OLD.sku,'description',OLD.description,'uom',OLD.uom,
                       'qty_on_hand',OLD.qty_on_hand,'unit_cost',OLD.unit_cost));
  return OLD;
end $$;

drop trigger if exists trg_audit_inventory_del on inventory_items;
create trigger trg_audit_inventory_del before delete on inventory_items
  for each row execute function app_audit_inventory_del();

-- ============================================================================
-- Verify: as a non-Admin role, you cannot edit or delete an existing inventory
-- item via the API or UI (only Admin sees the row-edit inputs and the delete
-- button). Warehouse Manager can still add a new item / import opening stock.
-- End Step 53.
-- ============================================================================
