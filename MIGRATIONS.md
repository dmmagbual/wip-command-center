# Database migrations — run order

Run these in **Supabase ▸ SQL Editor**, in the order listed. Every file is
written to be **safe to re-run**, so if you are unsure whether one was applied,
running it again does no harm.

> **Do NOT run** `28_rollback.sql`, `29_rollback.sql` or `31_beta_all_access.sql`
> unless you are deliberately undoing the security spine. `31` opens access up
> for testing and should stay unrun in production.
> `32_remove_wo_OTML-0726-0001.sql` was a one-off data cleanup — already done.

## 1 — Foundation (already applied)

| # | File | What it does |
|---|---|---|
| 01–03 | `01_create_work_orders`, `02_policy_workorders_read`, `03_build_work_orders` | Core work-order table and read policy |
| 04 | `04_quote_builder_and_roles` | Quote lines, inventory_items, roles |
| 05 | `05_seed_settings_and_labour_items` | Company defaults + labour rates |
| 06–09 | `06_crf_receiving_fields`, `07_job_cards`, `08_crf_table`, `09_quantity` | Receiving, job cards, CRF |
| 10–11 | `10_labour_two_rates`, `11_customers` | Cost vs sell rates; customers |
| 12–17 | `12_dat_disassembly` … `17_dar_photos` | DAT and DAR |
| 18–22 | `18_quote_seeded` … `22_dispatch` | Costing seed, actuals, delivery, dispatch |
| 23–27 | `23_multi_role` … `27_allow_viewer_role` | Multi-role users, customer fields, CRF unlock, Viewer role |

## 2 — Security spine (must be applied)

| # | File | What it does |
|---|---|---|
| 28 | `28_security_spine.sql` | RLS enforcement, column guards, authoritative quote totals, audit log |
| 29 | `29_security_spine_part2.sql` | Per-table policies driven by the permission matrix |
| 30 | `30_guard_backend_fix.sql` | Lets backend/SQL-editor work bypass the guards; re-asserts the Admin |

## 3 — Inventory brought in-house

| # | File | What it does |
|---|---|---|
| 33 | `33_materials_issued.sql` | Legacy imported materials (kept for old jobs) |
| 34 | `34_sales_wo.sql` | Sale columns on work orders |
| 35 | `35_inventory.sql` | **Stock ledger**: cost-centres, `inv_txn`, counters, `fn_inv_post` |
| 36 | `36_suppliers.sql` | Suppliers; supplier on receipts; widens customer write access |
| 37 | `37_grn.sql` | Goods Receiving Notice (multi-line, atomic) |
| 38 | `38_miv.sql` | Material Issue Voucher (multi-line, atomic) |
| 39 | `39_doc_numbering.sql` | `GRN-YY-MM-0000` / `MIV-YY-MM-0000` numbering |

## 4 — Process corrections

| # | File | What it does |
|---|---|---|
| 40 | `40_job_order_record.sql` | CRF becomes the **Job Order Record** (`JO-00001`), core / no-core types |
| 41 | `41_stage_applicability.sql` | Job types + stage routing; **fixes the `ck_wo_type` bug that blocked sales** |
| 42 | `42_stage_rate_names.sql` | Fixes the labour-rate name mismatch that made stages cost PGK 0.00 |
| 43 | `43_packing_dispatch_split.sql` | Splits Packing from Dispatch; **Gate 3** (no docket before invoice) |
| 44 | `44_sale_lines.sql` | Sale lines priced per item; sales pull from stock |
| 45 | `45_audit_fixes.sql` | **Gate 2** (no invoice without OD approval), production cost freeze, internal reman → stock |
| 46 | `46_storage_files.sql` | Photos/attachments move to the **`wo-files` Storage bucket** (out of database rows) |

## 5 — Go-live only

| # | File | What it does |
|---|---|---|
| 99 | `99_reset_example_data.sql` | **DESTRUCTIVE.** Wipes all test work orders, job orders, the stock ledger, GRNs, MIVs and voucher counters. Keeps customers, suppliers, labour rates, users, settings and cost-centres. |

### Hosting & platform
- **Netlify Pro** ($20/mo) — site hosting, builds, bandwidth.
- **Supabase Pro** ($25/mo) — database, auth, file storage. Gives 8 GB database,
  100 GB storage, **daily backups (7-day retention)** and no project pausing.
  Keep the default spend cap enabled.
- Backups: Supabase ▸ Database ▸ Backups. Daily is included; point-in-time
  recovery is a paid add-on and is not required at this volume.

### Go-live sequence
1. Take a manual backup in Supabase.
2. Confirm every migration above (except the "do not run" set) has been applied.
3. Run `99_reset_example_data.sql`.
4. In the app: **Inventory ▸ Items ▸ Import opening stock** with your real figures.
5. Verify: stock value ties to your opening sheet, and `JO`/`GRN`/`MIV` numbering restarts at 0001.

---

## Rebuilding from scratch
Run sections 1 → 2 → 3 → 4 in order (skipping the "do not run" files), then
seed master data (customers, suppliers, labour rates, users) before importing
opening stock. The order matters: 35 must precede 36–39, and 39 must precede 40.

| 49 | `49_dar_subcomponents.sql` | DAR sub-components (summary lines get SUB COMPONENT + COMPONENT), narrative damage summary on the DAR header, and Settings-managed DAR measurement items (seeds the corrected Bolts list: Socket Bolts, Cushion Sleeve, Seal Kit, Bleeder). Existing summary rows are remapped automatically. Run 47 and 48 first if not yet applied. |
| 50 | `50_job_card_time_consumables.sql` | Job card Time In/Out columns; RLS so stage editors can add/remove NON-STOCK consumables in actuals_parts (stock stays MIV-only). |
| 51 | `51_labour_flat_rate.sql` | Flat-rate tick on costing worksheet labour lines (excluded from quoted sell, cost kept in production cost — same Option A as parts). Replaces app_recalc_wo_totals; requires 48. |
| 52 | `52_audit_fixes_round2.sql` | Estimated consumables on DAR lines (cost-only → CONS-EST flat-rate parts line); DB-ENFORCED DAR lock (locked flag + triggers, audited lock/unlock); stage tag + audited deletes on non-stock consumables; Hydraulic Test result fields on job cards. Requires 49+50. |
| 53 | `53_inventory_items_admin_lock.sql` | `inventory_items` was still on the original open policy from `04` — brings it into the security spine. Editing an existing item and deleting one become **Admin-only at the database**, not just the UI; add/import stay Warehouse Manager or Admin. Audits deletes. |

> Note (2026-07-21): the Flat-Rate Register UI was removed — Part 3 fees are typed
> directly. The `flat_rates` table and its seed remain in the DB; harmless, unused.

## 6 — RRSC integration, Phase 1 (Dec 2026)

Run after the Neon setup (A to F), in order. Each file is safe to re-run.

| # | File | What it does |
|---|---|---|
| 54 | `54_workshops_billing_entities.sql` | Workshops (Port Moresby active, Lae inactive) and billing entities (Akaliko PNG LTD). Every WO carries both; the billing entity always follows the workshop. |
| 55 | `55_identity.sql` | Product group › product › type, machine brand › type › model, drawings. WO gets drawing, OEM part no (snapshot from the drawing), machine model, product type, machine/product serials, fleet no, hours, work scope, prior WO. Serials and part numbers are normalised. |
| 56 | `56_work_type_destination_owner.sql` | Work type (New, Reman, Repair, Core, Exchange, Component, Warranty, Scrap), planned vs current destination, owner set by the database. `wo_type_rules` holds the allowed combinations. Planned destination and work type are fixed once the WO is opened (Admin correction only, audited). |
| 57 | `57_fix_complete_to_stock_rounding.sql` | Complete to Stock posted qty × rounded unit cost, losing cents (PGK 1,000.00 for 3 units went in as 999.99). Now posts the full cost. |
| 58 | `58_fix_wo_guard_missing_columns.sql` | **Fixes a live bug.** The WO guard read six columns that don't exist on `work_orders`, so every WO update by a non-Admin failed with `record "new" has no field "delivery_address"`. Also guards the new identity fields with the Work Order permission. |

| 59 | `59_erp_history.sql` | `source` (APP / ERP_HISTORY), `erp_so_no`, `erp_line`, `erp_unit` on work orders for jobs loaded from NetSuite. The same SO line and unit can only be loaded once; the fields are fixed after insert (Admin correction only). |

The app (`rrsc.js`) checks for these tables at sign-in. Until 54 to 56 are run it shows the old screens.

**After any migration that adds tables or columns:** Neon console ▸ Data API ▸ **Refresh schema cache**, then wait a minute before reloading the app. Until the cache refreshes, the Data API returns new tables as empty.
