-- ============================================================================
-- Step 36: SUPPLIERS master data + supplier on receipts.
--   * suppliers table (mirrors customers, plus address).
--   * inv_txn.supplier_id  -> which supplier a receipt came from (GRN trace).
--   * fn_inv_post() gains p_supplier_id (stored on RECEIPT/OPENING).
--   * Customers + Suppliers master data is editable by:
--       Admin, Warehouse Manager, Purchasing Officer, Accounting.
-- Requires sql/28 + sql/29 + sql/35. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Suppliers
-- ---------------------------------------------------------------------------
create table if not exists suppliers (
  id             bigint generated always as identity primary key,
  name           text not null,
  contact_person text,
  phone          text,
  email          text,
  address        text,
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz
);
alter table suppliers enable row level security;

drop policy if exists "suppliers_read" on suppliers;
create policy "suppliers_read" on suppliers for select to authenticated using (true);
drop policy if exists "suppliers_ins" on suppliers;
create policy "suppliers_ins" on suppliers for insert to authenticated
  with check ( app_has_any(array['Warehouse Manager','Purchasing Officer','Accounting']) );
drop policy if exists "suppliers_upd" on suppliers;
create policy "suppliers_upd" on suppliers for update to authenticated
  using ( app_has_any(array['Warehouse Manager','Purchasing Officer','Accounting']) )
  with check ( app_has_any(array['Warehouse Manager','Purchasing Officer','Accounting']) );
drop policy if exists "suppliers_del" on suppliers;
create policy "suppliers_del" on suppliers for delete to authenticated using ( app_is_admin() );

-- ---------------------------------------------------------------------------
-- 2. Widen CUSTOMER write access to the same four roles (was WM/Storeman/WA).
-- ---------------------------------------------------------------------------
drop policy if exists "customers_ins" on customers;
create policy "customers_ins" on customers for insert to authenticated
  with check ( app_has_any(array['Warehouse Manager','Purchasing Officer','Accounting']) );
drop policy if exists "customers_upd" on customers;
create policy "customers_upd" on customers for update to authenticated
  using ( app_has_any(array['Warehouse Manager','Purchasing Officer','Accounting']) )
  with check ( app_has_any(array['Warehouse Manager','Purchasing Officer','Accounting']) );

-- ---------------------------------------------------------------------------
-- 3. Add supplier to the inventory ledger.
-- ---------------------------------------------------------------------------
alter table inv_txn add column if not exists supplier_id bigint references suppliers(id);

-- ---------------------------------------------------------------------------
-- 4. Rebuild fn_inv_post with p_supplier_id (stored on receipts).
--    Drop the old 7-arg version first so there is exactly one function.
-- ---------------------------------------------------------------------------
drop function if exists fn_inv_post(text,bigint,numeric,numeric,bigint,bigint,text);

create or replace function fn_inv_post(
  p_type           text,
  p_item_id        bigint,
  p_qty            numeric,
  p_unit_cost      numeric  default null,
  p_work_order_id  bigint   default null,
  p_cost_centre_id bigint   default null,
  p_note           text     default null,
  p_supplier_id    bigint   default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_onhand   numeric(18,3);
  v_wac      numeric(18,2);
  v_dir      smallint;
  v_applied  numeric(18,2);
  v_new_oh   numeric(18,3);
  v_new_wac  numeric(18,2);
  v_ref      text;
  v_wo_stat  text;
  v_sup      bigint := null;
  v_row      inv_txn;
begin
  if not app_has_any(array['Warehouse Manager','Accounting']) then
    raise exception 'You do not have permission to post inventory movements.';
  end if;

  p_type := upper(coalesce(p_type,''));
  if p_type not in ('OPENING','RECEIPT','ISSUE','RETURN') then
    raise exception 'Unknown movement type: %', p_type;
  end if;
  if p_qty is null or p_qty <= 0 then
    raise exception 'Quantity must be greater than zero.';
  end if;

  select qty_on_hand, unit_cost into v_onhand, v_wac
    from inventory_items where id = p_item_id for update;
  if not found then raise exception 'Item not found.'; end if;
  v_onhand := coalesce(v_onhand,0);
  v_wac    := coalesce(v_wac,0);

  if p_work_order_id is not null then
    select wo_status into v_wo_stat from work_orders where id = p_work_order_id;
    if v_wo_stat = 'COMPLETED' then
      raise exception 'That Work Order is invoiced -- stock can no longer be issued or returned to it.';
    end if;
  end if;

  if p_type in ('OPENING','RECEIPT') then
    v_dir := 1;
    if p_unit_cost is null or p_unit_cost < 0 then
      raise exception 'Enter the unit cost of the received/opening stock.';
    end if;
    v_applied := p_unit_cost;
    v_new_oh  := v_onhand + p_qty;
    v_new_wac := case when v_new_oh > 0
                      then round((v_onhand * v_wac + p_qty * p_unit_cost) / v_new_oh, 2)
                      else p_unit_cost end;
    p_work_order_id := null; p_cost_centre_id := null;
    v_sup := p_supplier_id;

  elsif p_type = 'ISSUE' then
    v_dir := -1;
    if (p_work_order_id is null) = (p_cost_centre_id is null) then
      raise exception 'An issue must go to EITHER a Work Order OR a cost-centre.';
    end if;
    if p_qty > v_onhand then
      raise exception 'Not enough stock: on hand %, requested %.', v_onhand, p_qty;
    end if;
    v_applied := v_wac;
    v_new_oh  := v_onhand - p_qty;
    v_new_wac := v_wac;

  else -- RETURN
    v_dir := 1;
    if p_work_order_id is null then
      raise exception 'A return must reference the Work Order the parts came from.';
    end if;
    p_cost_centre_id := null;
    v_applied := v_wac;
    v_new_oh  := v_onhand + p_qty;
    v_new_wac := v_wac;
  end if;

  v_ref := fn_inv_next_ref(case when p_type in ('OPENING','RECEIPT') then 'GRN' else 'MIV' end);

  update inventory_items
     set qty_on_hand = v_new_oh, unit_cost = v_new_wac, updated_at = now()
   where id = p_item_id;

  insert into inv_txn(txn_type,item_id,qty,direction,unit_cost,line_value,
                      wac_after,on_hand_after,work_order_id,cost_centre_id,supplier_id,ref_no,note,created_by)
  values (p_type,p_item_id,p_qty,v_dir,v_applied,round(p_qty*v_applied,2),
          v_new_wac,v_new_oh,p_work_order_id,p_cost_centre_id,v_sup,v_ref,p_note,app_actor_email())
  returning * into v_row;

  perform app_audit('inv_'||lower(p_type),'inventory_item',p_item_id::text,
    jsonb_build_object('ref',v_ref,'qty',p_qty,'unit_cost',v_applied,
      'wo',p_work_order_id,'cc',p_cost_centre_id,'supplier',v_sup,'on_hand_after',v_new_oh));

  return to_jsonb(v_row);
end $$;

grant execute on function fn_inv_post(text,bigint,numeric,numeric,bigint,bigint,text,bigint) to authenticated;

-- ============================================================================
-- End Step 36.
-- ============================================================================
