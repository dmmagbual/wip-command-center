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
