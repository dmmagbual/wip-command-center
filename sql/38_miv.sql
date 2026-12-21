-- ============================================================================
-- Step 38: MATERIAL ISSUE VOUCHER (MIV) — a proper multi-line issuing document,
-- the mirror of the GRN.
--
--   * inv_miv        = the MIV header (issued to, work order OR cost-centre,
--                      date of issuance).
--   * inv_txn.miv_id = each issued line links back to its MIV.
--   * fn_miv_post()  = posts the WHOLE voucher atomically: one MIV number,
--                      every line valued at the current weighted-average cost,
--                      stock decremented (never negative), ledger + audit.
--
-- Requires sql/28 + sql/29 + sql/35 + sql/36 + sql/37. SAFE TO RE-RUN.
-- Run in Supabase -> SQL Editor.
-- ============================================================================

create table if not exists inv_miv (
  id             bigint generated always as identity primary key,
  miv_no         text unique,
  work_order_id  bigint references work_orders(id),
  cost_centre_id bigint references inv_cost_centres(id),
  issued_to      text,
  date_of_issue  date,
  note           text,
  total_value    numeric(18,2) not null default 0,
  created_by     text,
  created_at     timestamptz not null default now()
);
create index if not exists idx_inv_miv_wo on inv_miv(work_order_id);

alter table inv_txn add column if not exists miv_id bigint references inv_miv(id);
create index if not exists idx_inv_txn_miv on inv_txn(miv_id);

alter table inv_miv enable row level security;
drop policy if exists "miv read" on inv_miv;
create policy "miv read" on inv_miv for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- fn_miv_post(header jsonb, lines jsonb)
--   header: {work_order_id, cost_centre_id, issued_to, date_of_issue, note}
--           -> exactly ONE of work_order_id / cost_centre_id
--   lines : [{item_id, qty, uom}, ...]   (cost is always the current WAC)
--   Returns: {id, miv_no, lines, total}
-- ---------------------------------------------------------------------------
create or replace function fn_miv_post(p_header jsonb, p_lines jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ref     text;
  v_miv_id  bigint;
  v_wo      bigint;
  v_cc      bigint;
  v_stat    text;
  ln        jsonb;
  v_item    bigint;
  v_qty     numeric(18,3);
  v_uom     text;
  v_onhand  numeric(18,3);
  v_wac     numeric(18,2);
  v_new_oh  numeric(18,3);
  v_desc    text;
  v_total   numeric(18,2) := 0;
  v_count   int := 0;
begin
  if not app_has_any(array['Warehouse Manager','Accounting']) then
    raise exception 'You do not have permission to issue stock.';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item line before posting the voucher.';
  end if;

  v_wo := nullif(p_header->>'work_order_id','')::bigint;
  v_cc := nullif(p_header->>'cost_centre_id','')::bigint;
  if (v_wo is null) = (v_cc is null) then
    raise exception 'Issue to EITHER a Work Order OR a cost-centre.';
  end if;

  if v_wo is not null then
    select wo_status into v_stat from work_orders where id = v_wo;
    if not found then raise exception 'Work Order not found.'; end if;
    if v_stat = 'COMPLETED' then
      raise exception 'That Work Order is invoiced -- stock can no longer be issued to it.';
    end if;
  end if;

  v_ref := fn_inv_next_ref('MIV');

  insert into inv_miv(miv_no, work_order_id, cost_centre_id, issued_to, date_of_issue, note, created_by)
  values (v_ref, v_wo, v_cc,
          nullif(p_header->>'issued_to',''),
          coalesce(nullif(p_header->>'date_of_issue','')::date, current_date),
          nullif(p_header->>'note',''),
          app_actor_email())
  returning id into v_miv_id;

  for ln in select * from jsonb_array_elements(p_lines) loop
    v_item := nullif(ln->>'item_id','')::bigint;
    v_qty  := coalesce(nullif(ln->>'qty','')::numeric, 0);
    v_uom  := nullif(ln->>'uom','');

    if v_item is null then raise exception 'Every line must have an item.'; end if;
    if v_qty <= 0 then raise exception 'Line quantity must be greater than zero.'; end if;

    select qty_on_hand, unit_cost, description into v_onhand, v_wac, v_desc
      from inventory_items where id = v_item for update;
    if not found then raise exception 'Item not found (id %).', v_item; end if;
    v_onhand := coalesce(v_onhand,0); v_wac := coalesce(v_wac,0);

    if v_qty > v_onhand then
      raise exception 'Not enough stock for %: on hand %, requested %.', coalesce(v_desc,'item'), v_onhand, v_qty;
    end if;

    v_new_oh := v_onhand - v_qty;

    -- issuing does not change the weighted-average cost
    update inventory_items
       set qty_on_hand = v_new_oh,
           uom         = coalesce(v_uom, uom),
           updated_at  = now()
     where id = v_item;

    insert into inv_txn(txn_type,item_id,qty,direction,unit_cost,line_value,
                        wac_after,on_hand_after,work_order_id,cost_centre_id,miv_id,ref_no,note,created_by)
    values ('ISSUE',v_item,v_qty,-1,v_wac,round(v_qty*v_wac,2),
            v_wac,v_new_oh,v_wo,v_cc,v_miv_id,v_ref,nullif(p_header->>'note',''),app_actor_email());

    v_total := v_total + round(v_qty*v_wac,2);
    v_count := v_count + 1;
  end loop;

  update inv_miv set total_value = v_total where id = v_miv_id;

  perform app_audit('miv_post','inv_miv',v_miv_id::text,
    jsonb_build_object('miv_no',v_ref,'wo',v_wo,'cc',v_cc,'lines',v_count,'total',v_total));

  return jsonb_build_object('id',v_miv_id,'miv_no',v_ref,'lines',v_count,'total',v_total);
end $$;

grant execute on function fn_miv_post(jsonb,jsonb) to authenticated;

-- ============================================================================
-- End Step 38.
-- ============================================================================
