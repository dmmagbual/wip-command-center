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
