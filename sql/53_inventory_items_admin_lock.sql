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
