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
