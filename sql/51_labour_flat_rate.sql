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
