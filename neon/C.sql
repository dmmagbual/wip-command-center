
-- ===== 33_materials_issued.sql =====
-- ============================================================================
-- Step 33 (Phase 1): MATERIALS ISSUED — imported from the standalone inventory
-- app. The standalone app stays the single system of record for stock; WIP only
-- stores the per-WO issuance SNAPSHOT for actual-vs-estimate variance.
--
--   * wo_materials_issued  = the imported summary lines for a WO (replace-per-WO)
--   * work_orders.materials_issued_na / _at = step state (N/A flag, last import)
--   * Guard: no issuance rows may be added/changed once the WO is INVOICED.
--   * Writes limited to Warehouse Manager + Accounting + Admin.
--
-- Requires sql/28 + sql/29 (uses app_is_admin / app_has_any). SAFE TO RE-RUN.
-- Nothing visible changes yet — this is the data foundation.
-- ============================================================================

alter table work_orders
  add column if not exists materials_issued_na boolean not null default false,
  add column if not exists materials_issued_at timestamptz;

create table if not exists wo_materials_issued (
  id            bigint generated always as identity primary key,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  pn            text,                       -- part / SKU
  description   text not null,
  qty           numeric(18,3) not null default 0,
  unit_cost     numeric(18,2) not null default 0,   -- weighted-avg cost from the standalone app
  line_total    numeric(18,2) generated always as (round(coalesce(qty,0)*coalesce(unit_cost,0),2)) stored,
  imported_by   text,
  imported_at   timestamptz not null default now()
);
create index if not exists idx_wmi_wo on wo_materials_issued(work_order_id);

alter table wo_materials_issued enable row level security;

drop policy if exists "wmi read" on wo_materials_issued;
create policy "wmi read" on wo_materials_issued for select to authenticated using (true);

drop policy if exists "wmi ins" on wo_materials_issued;
create policy "wmi ins" on wo_materials_issued for insert to authenticated
  with check ( app_has_any(array['Warehouse Manager','Accounting']) );

drop policy if exists "wmi upd" on wo_materials_issued;
create policy "wmi upd" on wo_materials_issued for update to authenticated
  using ( app_has_any(array['Warehouse Manager','Accounting']) )
  with check ( app_has_any(array['Warehouse Manager','Accounting']) );

drop policy if exists "wmi del" on wo_materials_issued;
create policy "wmi del" on wo_materials_issued for delete to authenticated
  using ( app_has_any(array['Warehouse Manager','Accounting']) );

-- Hard lock: once the WO is invoiced (COMPLETED), issuance rows can't change.
-- Admin and backend (SQL editor / service) may still correct.
create or replace function app_guard_wmi() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_status text; v_wo bigint;
begin
  if auth.uid() is null or app_is_admin() then return coalesce(NEW, OLD); end if;
  v_wo := coalesce(NEW.work_order_id, OLD.work_order_id);
  select wo_status into v_status from work_orders where id = v_wo;
  if v_status = 'COMPLETED' then
    raise exception 'This Work Order is invoiced — materials issued can no longer be changed.';
  end if;
  return coalesce(NEW, OLD);
end $$;

drop trigger if exists trg_guard_wmi on wo_materials_issued;
create trigger trg_guard_wmi before insert or update or delete on wo_materials_issued
  for each row execute function app_guard_wmi();

-- Audit: log each materials-issued import/change reference (light).
create or replace function app_audit_wmi() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform app_audit('materials_issued', 'work_order',
    coalesce(NEW.work_order_id, OLD.work_order_id)::text,
    jsonb_build_object('op', TG_OP, 'pn', coalesce(NEW.pn, OLD.pn), 'qty', coalesce(NEW.qty, OLD.qty)));
  return coalesce(NEW, OLD);
end $$;
drop trigger if exists trg_audit_wmi on wo_materials_issued;
create trigger trg_audit_wmi after insert or delete on wo_materials_issued
  for each row execute function app_audit_wmi();

-- ===== 34_sales_wo.sql =====
-- ============================================================================
-- Step 34: Sales Work Orders (NEW CYLINDER / REMAN CYLINDER / SCRAP).
-- Outright sales recorded in WIP for the sales record + warranty trace.
-- They skip repair; only Packing & Dispatch, Final Inspection, Invoicing apply.
--   * sale_* columns hold the simple sale line (COGS + sell -> margin)
--   * warranty_against_wo links a later warranty repair to the original sale WO
-- SAFE TO RE-RUN.
-- ============================================================================
alter table work_orders
  add column if not exists sale_description   text,
  add column if not exists sale_qty           numeric(18,3),
  add column if not exists sale_unit_cost      numeric(18,2),
  add column if not exists sale_unit_sell      numeric(18,2),
  add column if not exists warranty_against_wo text;

-- ===== 35_inventory.sql =====
-- ============================================================================
-- Step 35 (Phase 1): INVENTORY INSIDE WIP.
-- Retires the standalone inventory app. WIP becomes the single system of record
-- for stock. Issuance is posted on the shop floor (to a Work Order or a
-- cost-centre) and a WO's actual parts cost is DERIVED from the ledger -- no
-- more manual upload.
--
--   * inventory_items  = stock master. qty_on_hand = on hand, unit_cost = the
--                        weighted-average cost. (min_level added here.)
--   * inv_cost_centres = reasons for non-WO issues (Consumables, Rework, ...).
--   * inv_txn          = immutable movement ledger (OPENING/RECEIPT/ISSUE/RETURN).
--   * inv_counters     = sequential MIV / GRN numbers.
--   * fn_inv_post()    = the ONLY way to move stock: atomic, row-locked,
--                        recomputes WAC, blocks negative stock, blocks issuing
--                        to an invoiced WO, writes the ledger + audit.
--
-- Writes allowed to: Warehouse Manager, Accounting, Admin (checked in the RPC).
-- Direct writes to inv_txn are blocked -- everything goes through fn_inv_post.
-- Requires sql/28 + sql/29 (app_is_admin / app_has_any / app_audit).
-- SAFE TO RE-RUN. Run in Supabase -> SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Stock master: add reorder level. (qty_on_hand + unit_cost already exist.)
-- ---------------------------------------------------------------------------
alter table inventory_items
  add column if not exists min_level numeric(18,3) not null default 0;

-- ---------------------------------------------------------------------------
-- 1. Cost-centres for non-WO issues.
-- ---------------------------------------------------------------------------
create table if not exists inv_cost_centres (
  id       bigint generated always as identity primary key,
  code     text unique,
  name     text not null,
  active   boolean not null default true,
  sort     int not null default 0
);
insert into inv_cost_centres(code,name,sort)
select v.code, v.name, v.sort from (values
  ('CONS','Consumables',1),
  ('REWK','Rework',2),
  ('RND','R&D',3),
  ('DMG','Damaged / Write-off',4),
  ('OTH','Other',9)
) as v(code,name,sort)
where not exists (select 1 from inv_cost_centres c where c.code = v.code);

alter table inv_cost_centres enable row level security;
drop policy if exists "cc read" on inv_cost_centres;
create policy "cc read" on inv_cost_centres for select to authenticated using (true);
drop policy if exists "cc write admin" on inv_cost_centres;
create policy "cc write admin" on inv_cost_centres for all to authenticated
  using ( app_is_admin() ) with check ( app_is_admin() );

-- ---------------------------------------------------------------------------
-- 2. Sequential voucher numbers (MIV = issues/returns, GRN = receipts).
-- ---------------------------------------------------------------------------
create table if not exists inv_counters (
  prefix text not null,
  yr     int  not null,
  seq    int  not null default 0,
  primary key (prefix, yr)
);

create or replace function fn_inv_next_ref(p_prefix text) returns text
language plpgsql security definer set search_path = public as $$
declare v_yr int := extract(year from now())::int; v_seq int;
begin
  insert into inv_counters(prefix, yr, seq) values (p_prefix, v_yr, 1)
    on conflict (prefix, yr) do update set seq = inv_counters.seq + 1
    returning seq into v_seq;
  return p_prefix || '-' || to_char(v_yr % 100, 'FM00') || '-' || to_char(v_seq, 'FM0000');
end $$;

-- ---------------------------------------------------------------------------
-- 3. The movement ledger. Immutable: corrections are made by posting a reversal,
--    never by editing/deleting a row. direction: +1 into store, -1 out of store.
-- ---------------------------------------------------------------------------
create table if not exists inv_txn (
  id             bigint generated always as identity primary key,
  txn_type       text not null check (txn_type in ('OPENING','RECEIPT','ISSUE','RETURN')),
  item_id        bigint not null references inventory_items(id),
  qty            numeric(18,3) not null check (qty > 0),   -- magnitude
  direction      smallint not null check (direction in (-1, 1)),
  unit_cost      numeric(18,2) not null default 0,          -- cost applied to this move
  line_value     numeric(18,2) not null default 0,          -- qty * unit_cost (magnitude)
  wac_after      numeric(18,2),
  on_hand_after  numeric(18,3),
  work_order_id  bigint references work_orders(id),
  cost_centre_id bigint references inv_cost_centres(id),
  ref_no         text,
  note           text,
  reversal_of    bigint references inv_txn(id),
  created_by     text,
  created_at     timestamptz not null default now()
);
create index if not exists idx_inv_txn_item on inv_txn(item_id);
create index if not exists idx_inv_txn_wo   on inv_txn(work_order_id);

alter table inv_txn enable row level security;
-- Read is open; there are NO client write policies -- writes happen only through
-- fn_inv_post (SECURITY DEFINER runs as owner and bypasses RLS).
drop policy if exists "inv_txn read" on inv_txn;
create policy "inv_txn read" on inv_txn for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- 4. THE posting engine. Single entry point for every stock movement.
--    Returns the created ledger row as jsonb (incl. ref_no + new balances).
-- ---------------------------------------------------------------------------
create or replace function fn_inv_post(
  p_type           text,
  p_item_id        bigint,
  p_qty            numeric,
  p_unit_cost      numeric  default null,
  p_work_order_id  bigint   default null,
  p_cost_centre_id bigint   default null,
  p_note           text     default null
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
  v_row      inv_txn;
begin
  -- 4.1 authorisation
  if not app_has_any(array['Warehouse Manager','Accounting']) then
    raise exception 'You do not have permission to post inventory movements.';
  end if;

  -- 4.2 basic validation
  p_type := upper(coalesce(p_type,''));
  if p_type not in ('OPENING','RECEIPT','ISSUE','RETURN') then
    raise exception 'Unknown movement type: %', p_type;
  end if;
  if p_qty is null or p_qty <= 0 then
    raise exception 'Quantity must be greater than zero.';
  end if;

  -- 4.3 lock the item row (serialises concurrent posters -> WAC stays correct)
  select qty_on_hand, unit_cost into v_onhand, v_wac
    from inventory_items where id = p_item_id for update;
  if not found then raise exception 'Item not found.'; end if;
  v_onhand := coalesce(v_onhand,0);
  v_wac    := coalesce(v_wac,0);

  -- 4.4 WO guard: cannot move stock against an invoiced (COMPLETED) job
  if p_work_order_id is not null then
    select wo_status into v_wo_stat from work_orders where id = p_work_order_id;
    if v_wo_stat = 'COMPLETED' then
      raise exception 'That Work Order is invoiced -- stock can no longer be issued or returned to it.';
    end if;
  end if;

  -- 4.5 type-specific rules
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

  elsif p_type = 'ISSUE' then
    v_dir := -1;
    if (p_work_order_id is null) = (p_cost_centre_id is null) then
      raise exception 'An issue must go to EITHER a Work Order OR a cost-centre.';
    end if;
    if p_qty > v_onhand then
      raise exception 'Not enough stock: on hand %, requested %.', v_onhand, p_qty;
    end if;
    v_applied := v_wac;                 -- issue at weighted-average cost
    v_new_oh  := v_onhand - p_qty;
    v_new_wac := v_wac;                 -- issuing does not change WAC

  else -- RETURN
    v_dir := 1;
    if p_work_order_id is null then
      raise exception 'A return must reference the Work Order the parts came from.';
    end if;
    p_cost_centre_id := null;
    v_applied := v_wac;                 -- return at current WAC (keeps WAC stable)
    v_new_oh  := v_onhand + p_qty;
    v_new_wac := v_wac;
  end if;

  -- 4.6 voucher number
  v_ref := fn_inv_next_ref(case when p_type in ('OPENING','RECEIPT') then 'GRN' else 'MIV' end);

  -- 4.7 apply to master
  update inventory_items
     set qty_on_hand = v_new_oh, unit_cost = v_new_wac, updated_at = now()
   where id = p_item_id;

  -- 4.8 write the ledger
  insert into inv_txn(txn_type,item_id,qty,direction,unit_cost,line_value,
                      wac_after,on_hand_after,work_order_id,cost_centre_id,ref_no,note,created_by)
  values (p_type,p_item_id,p_qty,v_dir,v_applied,round(p_qty*v_applied,2),
          v_new_wac,v_new_oh,p_work_order_id,p_cost_centre_id,v_ref,p_note,app_actor_email())
  returning * into v_row;

  perform app_audit('inv_'||lower(p_type),'inventory_item',p_item_id::text,
    jsonb_build_object('ref',v_ref,'qty',p_qty,'unit_cost',v_applied,
      'wo',p_work_order_id,'cc',p_cost_centre_id,'on_hand_after',v_new_oh));

  return to_jsonb(v_row);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Reverse a movement (correction). Posts the mirror move and links it.
--    Same permissions + invoiced-WO guard as fn_inv_post.
-- ---------------------------------------------------------------------------
create or replace function fn_inv_reverse(p_txn_id bigint, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare o inv_txn; v_new jsonb; v_type text;
begin
  select * into o from inv_txn where id = p_txn_id;
  if not found then raise exception 'Movement not found.'; end if;
  if exists (select 1 from inv_txn where reversal_of = p_txn_id) then
    raise exception 'That movement was already reversed.';
  end if;
  -- opposite move: an out-move (ISSUE) is undone by a RETURN-like in-move and vice versa
  v_type := case o.txn_type when 'ISSUE' then 'RECEIPT'    -- add the stock back
                            when 'RETURN' then 'ISSUE'
                            when 'RECEIPT' then 'ISSUE'
                            when 'OPENING' then 'ISSUE' end;
  v_new := fn_inv_post(v_type, o.item_id, o.qty, o.unit_cost,
                       o.work_order_id, o.cost_centre_id,
                       coalesce(p_note,'Reversal of '||coalesce(o.ref_no,o.id::text)));
  update inv_txn set reversal_of = p_txn_id where id = (v_new->>'id')::bigint;
  return v_new;
end $$;

grant execute on function fn_inv_post(text,bigint,numeric,numeric,bigint,bigint,text) to authenticated;
grant execute on function fn_inv_reverse(bigint,text) to authenticated;
grant execute on function fn_inv_next_ref(text) to authenticated;

-- ============================================================================
-- End Step 35. Next: the Inventory dashboard in the app calls fn_inv_post for
-- every receive / issue / return, and reads inv_txn for the WO actual parts.
-- ============================================================================

-- ===== 36_suppliers.sql =====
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

-- ===== 37_grn.sql =====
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

-- ===== 38_miv.sql =====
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

-- ===== 39_doc_numbering.sql =====
-- ============================================================================
-- Step 39: Document numbering becomes PREFIX-YY-MM-0000.
--   e.g. GRN-26-05-0001, MIV-26-05-0001
-- The sequence restarts at 0001 each MONTH, per document type.
--
-- Requires sql/35 (inv_counters, fn_inv_next_ref). SAFE TO RE-RUN.
-- NOTE: documents already numbered under the old PREFIX-YY-0000 scheme keep
-- their existing numbers; new documents use the new format.
-- Run in Supabase -> SQL Editor.
-- ============================================================================

-- 1. Counter is now per prefix + year + month.
alter table inv_counters add column if not exists mo int not null default 0;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'inv_counters_pkey') then
    alter table inv_counters drop constraint inv_counters_pkey;
  end if;
end $$;

-- collapse any duplicate (prefix,yr,mo) rows that the default 0 may have created
delete from inv_counters a using inv_counters b
 where a.ctid < b.ctid and a.prefix = b.prefix and a.yr = b.yr and a.mo = b.mo;

alter table inv_counters add primary key (prefix, yr, mo);

-- 2. New reference format.
create or replace function fn_inv_next_ref(p_prefix text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_yr  int := extract(year  from now())::int;
  v_mo  int := extract(month from now())::int;
  v_seq int;
begin
  insert into inv_counters(prefix, yr, mo, seq) values (p_prefix, v_yr, v_mo, 1)
    on conflict (prefix, yr, mo) do update set seq = inv_counters.seq + 1
    returning seq into v_seq;
  return p_prefix || '-' || to_char(v_yr % 100, 'FM00')
                  || '-' || to_char(v_mo, 'FM00')
                  || '-' || to_char(v_seq, 'FM0000');
end $$;

grant execute on function fn_inv_next_ref(text) to authenticated;

-- ============================================================================
-- End Step 39.
-- ============================================================================

-- ===== 40_job_order_record.sql =====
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

-- ===== 41_stage_applicability.sql =====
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

-- ===== 42_stage_rate_names.sql =====
-- ============================================================================
-- Step 42: FIX LABOUR-RATE NAME MISMATCH (silent zero-cost bug).
--
-- Job card cost is a generated column: hours x section_rate. section_rate is
-- looked up by matching the labour item NAME to the repair stage NAME exactly.
--
--   Stage "Packing & Dispatch"  vs  labour item "Packing"   -> no match -> 0
--   Stage "Final Inspection"    vs  (no labour item at all) -> no match -> 0
--
-- So hours logged against those stages produced PGK 0.00 and understated both
-- the job's actual labour and its variance.
--
-- This migration aligns the names, adds the missing item, and backfills the
-- rate on job cards that were saved with a zero rate.
-- SAFE TO RE-RUN. Run in Supabase -> SQL Editor.
-- ============================================================================

-- 1) Rename 'Packing' -> 'Packing & Dispatch' (only if the target doesn't exist)
update labour_items
   set name = 'Packing & Dispatch'
 where name = 'Packing'
   and not exists (select 1 from labour_items l2 where l2.name = 'Packing & Dispatch');

-- 2) Add any stage that has no labour item yet, so nothing silently costs zero.
--    Rates are a starting point - set the real ones in Settings > Labour Items.
insert into labour_items (name, default_rate, sort_order)
select v.name, v.rate, v.sort from (values
  ('Packing & Dispatch', 80,  11),
  ('Final Inspection',   90,  12)
) as v(name, rate, sort)
where not exists (select 1 from labour_items l where l.name = v.name);

-- 3) Make sure the actual (cost) rate is populated, not just the sell rate.
update labour_items
   set actual_rate = coalesce(actual_rate, default_rate)
 where actual_rate is null;

-- 4) Backfill job cards that were written with a zero/missing rate while hours
--    were logged. The generated cost column recalculates automatically.
update job_cards jc
   set section_rate = li.actual_rate
  from labour_items li
 where li.name = jc.stage
   and coalesce(jc.hours,0) > 0
   and coalesce(jc.section_rate,0) = 0
   and coalesce(li.actual_rate,0) > 0;

-- Check what changed:
--   select stage, hours, section_rate, cost from job_cards order by id;
-- ============================================================================

-- ===== 43_packing_dispatch_split.sql =====
-- ============================================================================
-- Step 43: SPLIT PACKING FROM DISPATCH — closes the Gate 3 bypass.
--
-- THE HOLE: exportDeliveryDocket() had no gate, and lived in the "Packing &
-- Dispatch" stage which runs BEFORE Invoicing. So the document authorising
-- goods to leave could be printed before an invoice existed.
--
-- THE FIX:
--   * Stage "Packing & Dispatch" becomes "Packing" (packing slip only) and now
--     runs AFTER Final Inspection: ... Painting -> Final Inspection -> Packing
--     -> Invoicing.
--   * Dispatch is no longer a stage. It is an action on an INVOICED work order,
--     driven from the new "Pending Delivery" tab of the WIP Register.
--   * Two-step release: generating the Delivery Docket marks the job
--     DISPATCHED (awaiting signed docket); Mark Delivered records the true
--     delivery date from the signed copy.
--   * A trigger refuses to write dispatch/docket details unless the work order
--     is invoiced, so the gate holds even against direct API calls.
--
-- Requires sql/28 + sql/29 + sql/42. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Rename the stage everywhere it is stored as text.
-- ---------------------------------------------------------------------------
update job_cards    set stage = 'Packing' where stage = 'Packing & Dispatch';

-- Keep the labour item aligned with the stage name, or the rate lookup breaks
-- again and hours silently cost 0 (the bug fixed in sql/42).
update labour_items set name = 'Packing'
 where name = 'Packing & Dispatch'
   and not exists (select 1 from labour_items l2 where l2.name = 'Packing');

-- Make sure both end-stages have a labour item with a real cost rate.
insert into labour_items (name, default_rate, sort_order)
select v.name, v.rate, v.sort from (values
  ('Packing',          80, 12),
  ('Final Inspection', 90, 11)
) as v(name, rate, sort)
where not exists (select 1 from labour_items l where l.name = v.name);

update labour_items set actual_rate = coalesce(actual_rate, default_rate) where actual_rate is null;

update job_cards jc set section_rate = li.actual_rate
  from labour_items li
 where li.name = jc.stage
   and coalesce(jc.hours,0) > 0
   and coalesce(jc.section_rate,0) = 0
   and coalesce(li.actual_rate,0) > 0;

-- ---------------------------------------------------------------------------
-- 2. Track the dispatch step on the work order.
--    dispatched_at = docket generated / goods released, awaiting signed docket
--    delivery_date = confirmed delivered (from the signed docket)
-- ---------------------------------------------------------------------------
alter table work_orders
  add column if not exists dispatched_at timestamptz,
  add column if not exists dispatched_by text;

-- ---------------------------------------------------------------------------
-- 3. THE GATE: no dispatch/docket details before the work order is invoiced.
--    Packing fields stay open; only the release side is locked.
-- ---------------------------------------------------------------------------
create or replace function app_guard_dispatch() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  if auth.uid() is null or app_is_admin() then return NEW; end if;

  -- only check when a dispatch/release field is actually being set
  if NEW.delivery_docket_no is null and NEW.dispatch_date is null
     and NEW.released_by is null and NEW.received_by is null then
    return NEW;
  end if;

  if TG_OP = 'UPDATE'
     and NEW.delivery_docket_no is not distinct from OLD.delivery_docket_no
     and NEW.dispatch_date      is not distinct from OLD.dispatch_date
     and NEW.released_by        is not distinct from OLD.released_by
     and NEW.received_by        is not distinct from OLD.received_by then
    return NEW;   -- nothing on the release side changed
  end if;

  select wo_status into v_status from work_orders where id = NEW.work_order_id;
  if coalesce(v_status,'') <> 'COMPLETED' then
    raise exception 'Gate 3: this Work Order is not invoiced yet — the Delivery Docket and dispatch details cannot be recorded until it is.';
  end if;
  return NEW;
end $$;

drop trigger if exists trg_guard_dispatch on dispatch;
create trigger trg_guard_dispatch before insert or update on dispatch
  for each row execute function app_guard_dispatch();

-- ---------------------------------------------------------------------------
-- 4. Record the release. Marks the job DISPATCHED (awaiting signed docket).
--    Refuses if the work order is not invoiced.
-- ---------------------------------------------------------------------------
create or replace function fn_mark_dispatched(p_wo bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  if not app_perm('dispatch') then
    raise exception 'You do not have permission to dispatch work orders.';
  end if;
  select wo_status into v_status from work_orders where id = p_wo;
  if not found then raise exception 'Work Order not found.'; end if;
  if coalesce(v_status,'') <> 'COMPLETED' then
    raise exception 'Gate 3: invoice this Work Order before generating the Delivery Docket.';
  end if;

  update work_orders
     set dispatched_at = coalesce(dispatched_at, now()),
         dispatched_by = coalesce(dispatched_by, app_actor_email())
   where id = p_wo;

  perform app_audit('dispatched','work_order',p_wo::text,
    jsonb_build_object('at', now()));

  return jsonb_build_object('work_order_id', p_wo, 'dispatched', true);
end $$;

grant execute on function fn_mark_dispatched(bigint) to authenticated;

-- ============================================================================
-- End Step 43.
-- ============================================================================

-- ===== 44_sale_lines.sql =====
-- ============================================================================
-- Step 44: SALES PULL FROM STOCK.
--
-- Until now the Sale tab was entirely manual: description, qty, cost and sell
-- were typed. Nothing moved stock, so a cylinder sold from the store left the
-- on-hand figure overstated and the COGS was a guess.
--
-- Now a sale's items are the stock ISSUES posted against that work order:
--   * quantity and COGS come from the inventory ledger (weighted-average cost)
--   * this table holds only the SELL price per item, which is commercial
--   * scrap / direct-ship sales with no stock movement keep the manual
--     sale_qty / sale_unit_cost / sale_unit_sell fields as a fallback
--
-- Requires sql/35 (inv_txn) + sql/28/29. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

create table if not exists wo_sale_lines (
  id            bigint generated always as identity primary key,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  item_id       bigint not null references inventory_items(id),
  unit_sell     numeric(18,2) not null default 0,
  created_by    text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz,
  constraint uq_wo_sale_lines unique (work_order_id, item_id)
);
create index if not exists idx_wsl_wo on wo_sale_lines(work_order_id);

alter table wo_sale_lines enable row level security;

drop policy if exists "wsl read" on wo_sale_lines;
create policy "wsl read" on wo_sale_lines for select to authenticated using (true);

drop policy if exists "wsl ins" on wo_sale_lines;
create policy "wsl ins" on wo_sale_lines for insert to authenticated
  with check ( app_perm('quote') );

drop policy if exists "wsl upd" on wo_sale_lines;
create policy "wsl upd" on wo_sale_lines for update to authenticated
  using ( app_perm('quote') ) with check ( app_perm('quote') );

drop policy if exists "wsl del" on wo_sale_lines;
create policy "wsl del" on wo_sale_lines for delete to authenticated
  using ( app_perm('quote') );

-- Once the sale is invoiced the price is part of the record: lock it.
create or replace function app_guard_sale_lines() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_status text; v_wo bigint;
begin
  if auth.uid() is null or app_is_admin() then return coalesce(NEW, OLD); end if;
  v_wo := coalesce(NEW.work_order_id, OLD.work_order_id);
  select wo_status into v_status from work_orders where id = v_wo;
  if v_status = 'COMPLETED' then
    raise exception 'This sale is invoiced — the sell price can no longer be changed.';
  end if;
  return coalesce(NEW, OLD);
end $$;

drop trigger if exists trg_guard_sale_lines on wo_sale_lines;
create trigger trg_guard_sale_lines before insert or update or delete on wo_sale_lines
  for each row execute function app_guard_sale_lines();

-- ============================================================================
-- End Step 44.
-- ============================================================================

-- ===== 45_audit_fixes.sql =====
-- ============================================================================
-- Step 45: FIXES FROM THE FULL PROCESS AUDIT.
--
--   A) GATE 2 (server-side): a work order cannot be invoiced until the
--      Operations Director has APPROVED the costing. Previously this was only
--      a hidden button - the database allowed it.
--   B) production_cost: frozen at invoicing (actual labour + actual materials)
--      so the Completed register and Excel export show real margin. It was
--      declared and displayed but never written.
--   C) INTERNAL reman jobs: "Complete to Stock" - closes the job AND receives
--      the finished unit into inventory at its true build cost. Without this an
--      internal job could never close and produced no sellable stock.
--
-- Requires sql/28..sql/44. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Shared: what did this job actually cost?
--   labour    = job cards (excluding stages marked N/A)
--   materials = stock issued to the job, less anything returned
-- ---------------------------------------------------------------------------
create or replace function fn_wo_actual_cost(p_wo bigint) returns numeric
language sql stable security definer set search_path = public as $$
  select round(
    coalesce((select sum(coalesce(cost,0)) from job_cards
               where work_order_id = p_wo and coalesce(status,'') <> 'NA'), 0)
  + coalesce((select sum(case when txn_type='ISSUE' then coalesce(line_value,0)
                             when txn_type='RETURN' then -coalesce(line_value,0)
                             else 0 end)
                from inv_txn where work_order_id = p_wo), 0)
  , 2);
$$;
grant execute on function fn_wo_actual_cost(bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- A) GATE 2 - no invoice without OD approval.
--    Sales need no approval (no quote). Internal jobs are closed to stock, not
--    invoiced, and are handled by fn_complete_to_stock below.
-- ---------------------------------------------------------------------------
create or replace function app_guard_invoice_approval() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if app_guard_bypass() or app_is_admin() then return NEW; end if;

  if NEW.wo_status = 'COMPLETED' and coalesce(OLD.wo_status,'') <> 'COMPLETED' then
    -- outright sales carry no costing worksheet, so nothing to approve
    if NEW.wo_type in ('NEW CYLINDER','REMAN CYLINDER','PARTS','SCRAP') then return NEW; end if;
    -- internal reman closes to stock (see fn_complete_to_stock, which bypasses)
    if NEW.wo_type = 'INTERNAL' then return NEW; end if;

    if coalesce(NEW.quote_status,'') <> 'Approved' then
      raise exception 'Gate 2: this Work Order cannot be invoiced until the Operations Director has approved the costing worksheet.';
    end if;
  end if;
  return NEW;
end $$;

drop trigger if exists trg_guard_invoice_approval on work_orders;
create trigger trg_guard_invoice_approval before update on work_orders
  for each row execute function app_guard_invoice_approval();

-- ---------------------------------------------------------------------------
-- B) Freeze the production cost at the moment of invoicing.
-- ---------------------------------------------------------------------------
create or replace function fn_freeze_production_cost(p_wo bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_cost numeric;
begin
  v_cost := fn_wo_actual_cost(p_wo);
  perform set_config('app.bypass_guard','on',true);
  update work_orders set production_cost = v_cost where id = p_wo;
  perform set_config('app.bypass_guard','off',true);
  perform app_audit('production_cost','work_order',p_wo::text,
    jsonb_build_object('production_cost', v_cost));
  return jsonb_build_object('work_order_id',p_wo,'production_cost',v_cost);
end $$;
grant execute on function fn_freeze_production_cost(bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- C) INTERNAL reman: close the job and receive the finished unit into stock
--    at its true build cost (labour + materials). Weighted average is applied
--    exactly as a normal receipt would.
-- ---------------------------------------------------------------------------
create or replace function fn_complete_to_stock(p_wo bigint, p_item_id bigint, p_qty numeric)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status  text; v_type text;
  v_cost    numeric; v_unit numeric(18,2);
  v_onhand  numeric(18,3); v_wac numeric(18,2);
  v_new_oh  numeric(18,3); v_new_wac numeric(18,2);
  v_ref     text;
begin
  if not app_has_any(array['Workshop Manager','Warehouse Manager','Accounting']) then
    raise exception 'Only the Workshop Manager, Warehouse Manager or Accounting can complete a job to stock.';
  end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be greater than zero.'; end if;

  select wo_status, wo_type into v_status, v_type from work_orders where id = p_wo;
  if not found then raise exception 'Work Order not found.'; end if;
  if v_status = 'COMPLETED' then raise exception 'This job is already closed.'; end if;

  v_cost := fn_wo_actual_cost(p_wo);
  v_unit := round(v_cost / p_qty, 2);

  select qty_on_hand, unit_cost into v_onhand, v_wac
    from inventory_items where id = p_item_id for update;
  if not found then raise exception 'Finished item not found in the catalogue.'; end if;
  v_onhand := coalesce(v_onhand,0); v_wac := coalesce(v_wac,0);

  v_new_oh  := v_onhand + p_qty;
  v_new_wac := case when v_new_oh > 0
                    then round((v_onhand * v_wac + p_qty * v_unit) / v_new_oh, 2)
                    else v_unit end;

  v_ref := fn_inv_next_ref('GRN');

  update inventory_items
     set qty_on_hand = v_new_oh, unit_cost = v_new_wac, updated_at = now()
   where id = p_item_id;

  insert into inv_txn(txn_type,item_id,qty,direction,unit_cost,line_value,
                      wac_after,on_hand_after,work_order_id,ref_no,note,created_by)
  values ('RECEIPT',p_item_id,p_qty,1,v_unit,round(p_qty*v_unit,2),
          v_new_wac,v_new_oh,p_wo,v_ref,
          'Internal reman completed to stock from work order',app_actor_email());

  perform set_config('app.bypass_guard','on',true);
  update work_orders
     set wo_status = 'COMPLETED',
         production_cost = v_cost,
         output_inventory_item = p_item_id,
         updated_at = now()
   where id = p_wo;
  perform set_config('app.bypass_guard','off',true);

  perform app_audit('complete_to_stock','work_order',p_wo::text,
    jsonb_build_object('item_id',p_item_id,'qty',p_qty,'unit_cost',v_unit,'total_cost',v_cost,'ref',v_ref));

  return jsonb_build_object('work_order_id',p_wo,'item_id',p_item_id,'qty',p_qty,
                            'unit_cost',v_unit,'total_cost',v_cost,'ref_no',v_ref);
end $$;
grant execute on function fn_complete_to_stock(bigint,bigint,numeric) to authenticated;

-- ============================================================================
-- End Step 45.
-- ============================================================================

-- ===== 46_storage_files.sql =====
-- ============================================================================
-- Step 46: FILES MOVE TO SUPABASE STORAGE (out of the database rows).
--
-- Photos and attachments were stored as base64 `data_url` text inside table
-- rows. A single 2 MB photo becomes ~2.7 MB of text in the row, so a work order
-- with ten photos made every read of that job pull ~27 MB, bloated the database
-- and burned egress.
--
-- From now on the FILE lives in Storage and the row only keeps a short path.
-- Existing base64 rows keep working (the app falls back to data_url), so this
-- is safe to apply before the go-live reset clears the test data.
--
-- Requires sql/28 + sql/29. SAFE TO RE-RUN. Supabase -> SQL Editor.
-- ============================================================================

-- (Neon) Supabase storage bucket + storage.objects policies removed; files go to Neon Object Storage.
-- ---------------------------------------------------------------------------
-- 3. Rows now carry a storage path instead of the file itself.
--    data_url stays for the legacy test records until sql/99 clears them.
-- ---------------------------------------------------------------------------
alter table documents  add column if not exists storage_path text;
alter table crf_photos add column if not exists storage_path text;
alter table dar_photos add column if not exists storage_path text;

create index if not exists idx_documents_storage  on documents(storage_path);
create index if not exists idx_crf_photos_storage on crf_photos(storage_path);
create index if not exists idx_dar_photos_storage on dar_photos(storage_path);

-- dar_photos.data_url was NOT NULL — new rows store a path instead.
alter table dar_photos alter column data_url drop not null;

-- ---------------------------------------------------------------------------
-- 4. How much base64 is still sitting in the database? (informational)
--    select pg_size_pretty(sum(octet_length(coalesce(data_url,'')))::bigint)
--      from documents;
-- ---------------------------------------------------------------------------

-- ============================================================================
-- End Step 46.
-- ============================================================================
