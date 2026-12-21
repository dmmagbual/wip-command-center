-- ============================================================================
-- Step 37: GOODS RECEIVING NOTICE (GRN) — a proper multi-line receiving
-- document instead of one-line-at-a-time receipts.
--
--   * inv_grn        = the GRN header (supplier, PO no., delivery date,
--                      contact, email, bill/delivery note).
--   * inv_txn.grn_id = each received line links back to its GRN.
--   * fn_grn_post()  = posts the WHOLE GRN atomically: one GRN number for the
--                      document, every line valued and weighted-averaged in,
--                      stock updated, ledger written, audited.
--
-- Requires sql/28 + sql/29 + sql/35 + sql/36. SAFE TO RE-RUN.
-- Run in Supabase -> SQL Editor.
-- ============================================================================

create table if not exists inv_grn (
  id             bigint generated always as identity primary key,
  grn_no         text unique,
  supplier_id    bigint references suppliers(id),
  supplier_name  text,                 -- snapshot at time of receipt
  po_no          text,
  delivery_date  date,
  contact_person text,
  email          text,
  bill_no        text,                 -- Bill No. / Delivery Note
  note           text,
  total_value    numeric(18,2) not null default 0,
  created_by     text,
  created_at     timestamptz not null default now()
);
create index if not exists idx_inv_grn_supplier on inv_grn(supplier_id);

alter table inv_txn add column if not exists grn_id bigint references inv_grn(id);
create index if not exists idx_inv_txn_grn on inv_txn(grn_id);

alter table inv_grn enable row level security;
-- Read open; writes only through fn_grn_post (SECURITY DEFINER).
drop policy if exists "grn read" on inv_grn;
create policy "grn read" on inv_grn for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- fn_grn_post(header jsonb, lines jsonb)
--   header: {supplier_id, po_no, delivery_date, contact_person, email, bill_no, note}
--   lines : [{item_id, qty, unit_cost, uom}, ...]
--   Returns: {id, grn_no, lines, total}
-- ---------------------------------------------------------------------------
create or replace function fn_grn_post(p_header jsonb, p_lines jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ref     text;
  v_grn_id  bigint;
  v_sup_id  bigint;
  v_sup_nm  text;
  ln        jsonb;
  v_item    bigint;
  v_qty     numeric(18,3);
  v_cost    numeric(18,2);
  v_uom     text;
  v_onhand  numeric(18,3);
  v_wac     numeric(18,2);
  v_new_oh  numeric(18,3);
  v_new_wac numeric(18,2);
  v_total   numeric(18,2) := 0;
  v_count   int := 0;
begin
  if not app_has_any(array['Warehouse Manager','Accounting']) then
    raise exception 'You do not have permission to receive stock.';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item line before posting the GRN.';
  end if;

  v_sup_id := nullif(p_header->>'supplier_id','')::bigint;
  if v_sup_id is not null then
    select name into v_sup_nm from suppliers where id = v_sup_id;
  end if;
  v_sup_nm := coalesce(v_sup_nm, p_header->>'supplier_name');

  v_ref := fn_inv_next_ref('GRN');

  insert into inv_grn(grn_no, supplier_id, supplier_name, po_no, delivery_date,
                      contact_person, email, bill_no, note, created_by)
  values (v_ref, v_sup_id, v_sup_nm,
          nullif(p_header->>'po_no',''),
          nullif(p_header->>'delivery_date','')::date,
          nullif(p_header->>'contact_person',''),
          nullif(p_header->>'email',''),
          nullif(p_header->>'bill_no',''),
          nullif(p_header->>'note',''),
          app_actor_email())
  returning id into v_grn_id;

  for ln in select * from jsonb_array_elements(p_lines) loop
    v_item := nullif(ln->>'item_id','')::bigint;
    v_qty  := coalesce(nullif(ln->>'qty','')::numeric, 0);
    v_cost := coalesce(nullif(ln->>'unit_cost','')::numeric, 0);
    v_uom  := nullif(ln->>'uom','');

    if v_item is null then raise exception 'Every line must have an item.'; end if;
    if v_qty <= 0 then raise exception 'Line quantity must be greater than zero.'; end if;
    if v_cost < 0 then raise exception 'Line unit cost cannot be negative.'; end if;

    select qty_on_hand, unit_cost into v_onhand, v_wac
      from inventory_items where id = v_item for update;
    if not found then raise exception 'Item not found (id %).', v_item; end if;
    v_onhand := coalesce(v_onhand,0); v_wac := coalesce(v_wac,0);

    v_new_oh  := v_onhand + v_qty;
    v_new_wac := case when v_new_oh > 0
                      then round((v_onhand * v_wac + v_qty * v_cost) / v_new_oh, 2)
                      else v_cost end;

    update inventory_items
       set qty_on_hand = v_new_oh,
           unit_cost   = v_new_wac,
           uom         = coalesce(v_uom, uom),
           updated_at  = now()
     where id = v_item;

    insert into inv_txn(txn_type,item_id,qty,direction,unit_cost,line_value,
                        wac_after,on_hand_after,supplier_id,grn_id,ref_no,note,created_by)
    values ('RECEIPT',v_item,v_qty,1,v_cost,round(v_qty*v_cost,2),
            v_new_wac,v_new_oh,v_sup_id,v_grn_id,v_ref,nullif(p_header->>'note',''),app_actor_email());

    v_total := v_total + round(v_qty*v_cost,2);
    v_count := v_count + 1;
  end loop;

  update inv_grn set total_value = v_total where id = v_grn_id;

  perform app_audit('grn_post','inv_grn',v_grn_id::text,
    jsonb_build_object('grn_no',v_ref,'supplier',v_sup_nm,'lines',v_count,'total',v_total));

  return jsonb_build_object('id',v_grn_id,'grn_no',v_ref,'lines',v_count,'total',v_total);
end $$;

grant execute on function fn_grn_post(jsonb,jsonb) to authenticated;

-- ============================================================================
-- End Step 37.
-- ============================================================================
