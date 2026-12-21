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
