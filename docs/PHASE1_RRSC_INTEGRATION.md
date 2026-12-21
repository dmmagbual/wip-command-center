# Phase 1: RRSC integration design

Status: 54 to 56 built (plus fixes 57 and 58), tested on a local Postgres copy of the Neon schema. The serialised-unit migrations are renumbered 60 to 63 and wait on decisions D1 to D4.
Basis: WIP Command Center on Neon (commit d4c99e4, 21 Dec 2026), migrations 01 to 53, and the RRSC Platform Management Guide v0.2.196 PNG edition (Rev 16 Dec 2026).

## 1. Goal

Bring the RRSC unit model (identity, serials, ownership, Reman pool, several workshops) into WIP Command Center without losing what it already does better: quoting, job costing, the stock ledger and the invoice and dispatch gates.

The pitch to management is one system from receiving to invoice, with a value on every unit Akaliko owns.

## 2. Phase 0 status

| Item | State |
|---|---|
| Move to Neon, Neon Auth, Data API, files function | Done (commits 32a3653 to d4c99e4) |
| RLS policies carried over (A to D), sign-ups start inactive (E), inv_counters locked (F) | Done |
| Company profile (name, address) | Blank in the live app |
| Labour Items actual cost | All 12 items at 0.00, so every job would show 100% margin |
| Repo visibility | Public. The base64 form templates (Akaliko letterhead and layouts) are in it |

## 3. Design rules

1. One work order per physical unit. A sales order with several cylinders becomes several work orders that share the sales order number.
2. Stock and value change only through posting functions. No screen edits qty, cost or owner directly.
3. Serialised units are costed by specific identification (each serial carries its own cost). Bulk parts and consumables stay on weighted average cost in the existing `inv_txn` ledger.
4. Posted history is never edited. Corrections are reversing entries.
5. Field names follow Sean's guide where one exists, so data can move between the two systems.

## 4. Data model (migrations 54 to 56 built; 59 built (ERP history); 60 to 63 planned)

All new columns are nullable or defaulted, so existing rows and screens keep working. New tables get RLS using the existing `app_has_any()` and `app_is_admin()` helpers.

### 54 Workshops and billing entities
- `billing_entities` (code, legal name, NetSuite subsidiary id). Seed: Akaliko PNG LTD.
- `workshops` (code, name, billing_entity_id, wo_prefix, active). Seed: PM Port Moresby Cylinder Shop; LAE Lae (inactive).
- `work_orders.workshop_id`, `work_orders.billing_entity_id`. WO numbering per workshop prefix.

### 55 Identity
- `product_groups`, `products`, `product_types`: three levels, e.g. Hydraulic → Cylinder → Stick.
- `machine_brands`, `machine_types`, `machine_models`: forced cascade, e.g. Caterpillar → Excavator → 6050 FS.
- `drawings`: drawing_ref (unique), oem_part_no, machine_model_id, product_type_id, weight_kg, bom of component kinds.
- `work_orders` adds: product_type_id, drawing_id, oem_part_no (snapshot at receiving), machine_model_id, machine_sn, fleet_no, product_sn, product_hours, customer_description (verbatim, never used for classification), work_scope (WHOLE or COMPONENT), prior_wo_id.

### 56 Work type, destination, owner
- `work_orders.work_type`: NEW, REMAN, REPAIR, CORE, EXCHANGE, COMPONENT, WARRANTY. Mapped from the existing `wo_type` (STANDARD → REPAIR, WARRANTY → WARRANTY, INTERNAL and REMAN CYLINDER → REMAN, NEW CYLINDER → NEW, PARTS → COMPONENT). `wo_type` stays for the stage-routing rules in 41.
- `planned_destination` (CUSTOMER, STOCK, CONSIGN): set at receiving, locked by trigger after that.
- `current_destination`: live target. A difference from planned is the exception flag on the WIP Register.
- Owner is derived from work type and destination, never typed. A change of owner goes through `fn_change_owner()`, which posts a ledger event (section 5).

### 60 Serialised units
- `units`: serial (unique), kind (PRODUCT or COMPONENT), component_kind (ROD, BARREL, PISTON, GLAND, BOLTS), drawing_id, owner (CUSTOMER or AKALIKO), customer_id, status (IN_WIP, STOCK, ALLOCATED, QUARANTINE, CONSIGNED, SOLD, SCRAPPED), condition (READY, EVALUATE, QUARANTINE), location, parent_unit_id, carrying_cost numeric(18,2), current_wo_id.
- `unit_events`: append-only. event_type, unit_id, wo_id, value_change, carrying_cost_after, ref_no, actor, at. Carrying cost is the sum of value_change, so it can always be rebuilt from events.
- Serial rule from the guide: a serial found on the unit is keyed as found; the system issues its own only when none is found.

### 61 Component Register and Build Opportunity
- Component Register screen: units where kind = COMPONENT and owner = AKALIKO, with status, condition, location and carrying cost.
- `v_build_opportunities`: drawings where every component kind in the drawing's bom has a unit in STOCK and READY (green), or where one is EVALUATE (orange).
- `fn_activate_build(drawing_id, unit_ids[], outcome, destination)`: one transaction. Locks the units `for update`, checks they are still STOCK, creates the REMAN work order, issues the product serial, moves the components to ALLOCATED. A unit can't be promised to two builds.

### 62 Product Register and Product Pull
- Product Register screen: units where kind = PRODUCT and owner = AKALIKO, plus Build Opportunity rows.
- `fn_issue_unit(unit_id, customer_id, outcome SALE or CONSIGN, core_owed boolean)`: creates the issue work order entering at Packing, posts the ownership event, opens a core obligation if needed.

### 63 Core obligations
- `core_obligations`: customer_id, issued_unit_id, wo_id, core_charge, due_date, status (OWED, RECEIVED, CHARGED, WAIVED), received_unit_id.
- A Dashboard tile for cores owed, and an overdue list for Sales and Accounting.

## 5. Posting rules

Indicative GL accounts, to be mapped to the NetSuite COA.

| Event | Units effect | Value | Indicative entry |
|---|---|---|---|
| Customer Repair received | Unit IN_WIP, owner CUSTOMER | None | Memo only. Job costs collect in WIP as today |
| Core taken in (customer to Akaliko) | Unit owner AKALIKO | Core value (decision D1) | DR Inventory: Cores / CR Customer core credit (or nil) |
| Core stripped at Inspection | Product unit SCRAPPED as a shell; components created | Core value split across components (decision D2) | Transfer within Inventory: Cores to Inventory: Components |
| Processing on Akaliko-owned component | Carrying cost rises | Labour and materials from job cards and MIV | DR Inventory: Components / CR WIP |
| Reman build completed | Components consumed; product unit STOCK | Sum of component carrying cost + build labour and materials | DR Inventory: Reman units / CR Inventory: Components, CR WIP |
| Sale from stock | Unit SOLD, owner CUSTOMER | Carrying cost | DR COGS / CR Inventory: Reman units; revenue through invoice |
| Consign | Unit CONSIGNED, owner AKALIKO | None | Location change only. Stays on balance sheet |
| Core owed at issue | core_obligation OWED | core_charge | Decision D3: deposit liability or off-book until due |
| Core not returned by due date | Obligation CHARGED | core_charge | Invoice the core charge |
| Scrap | Unit SCRAPPED | Write off carrying cost | DR Scrap expense / CR Inventory, with approval |
| Repair converted to Core mid-job | Owner change CUSTOMER to AKALIKO | Decision D4 | Depends on D4 |

## 6. Screens

| Screen | Change |
|---|---|
| Receiving (Job Order Record) | Workshop, work type, planned destination, product type cascade, machine cascade (fills OEM part no and drawing), serials, hours, prior WO |
| Work order header | Route bar, owner, planned vs current destination, billing entity |
| WIP Register | Work type → destination pill, exception flag, filters by workshop and OEM part no |
| Inspection (DAR component pages) | Component serial assigned per component; disposition PASS, process or quarantine |
| Component Register | New |
| Product Register with Build Opportunity | New |
| Product Pull | New |
| Dashboard | Workshop switch; tiles for build opportunities, cores owed, Akaliko-owned stock value |

## 7. Link to Sean's platform and NetSuite

Sean names six shared keys but lists only the sales order line and the item receipt. Assumed set until he confirms: ERP customer number, ERP sales order + line, item receipt, OEM part no, drawing ref, product serial. Every one of these is a column in this design.

## 8. Backward compatibility and migration

- The live database is new and empty, so there is no data conversion. The `wo_type` to `work_type` mapping is still written into 56 for any future import.
- Each migration is idempotent, like 01 to 53, and run with `tools/neon.ps1`.
- `wo_type` and the stage routing in 41 stay in place, so existing screens don't break.

## 9. Verification checklist

- Two users activate the same Build Opportunity at once: the second gets "unit already allocated".
- Zero, negative and null qty, cost and core charge are rejected by the posting functions.
- A duplicate serial is rejected. A serial typed with different case or spaces is normalised first.
- A unit's carrying cost equals the sum of its `unit_events`. A nightly check query lists any difference.
- `inventory_items.qty_on_hand` and `unit_cost` equal what `inv_txn` derives. The same check query covers this.
- Planned destination can't change after receiving, including through the Data API.
- Owner can't change except through `fn_change_owner()`.
- Every new posting function writes to the audit log.

## 10. Pre-existing issues found

1. Fixed in 57. `fn_complete_to_stock` (45) rounded unit cost before multiplying, so value leaks. Example: production cost PGK 1,000.00 for 3 units posts 3 × 333.33 = PGK 999.99. Fix: post the last unit (or line_value) at the remainder.
2. `inventory_items` stores qty_on_hand and unit_cost as running balances. They are only changed by posting functions, but nothing checks them against `inv_txn`. The check in section 9 closes this.

## 10a. ERP history import (59, built)

Settings ▸ ERP History (Admin). Reads a NetSuite sales order lines export (.xlsx or .csv), matches its columns, checks every line and shows what will load and why the rest can't, before anything is saved. One completed WO per unit, numbered from the SO (SO-AP-0000062 → WO-AP-0000062; -1, -2 when an SO carries more than one unit). A line loads only when the customer is in the Customer list and the part number is on a drawing that settles to one machine model. Line amounts are split across units in whole cents, the last unit taking the remainder. Lines the ERP calls Reman load as Repair with a note, because the ERP does not separate repair, exchange and core. Re-running the same file skips what is already loaded.

## 11. Out of scope for Phase 1

8-stage warranty workflow, Machine Register and fleet by mine site, Processing view by component, Equipment, Measuring Tooling and Document registers. These are Phase 2.

## 12. Decisions needed before migrations 60 to 63

- D1. Core value on intake: the core credit given to the customer, a standard value per drawing, or zero.
- D2. How a core's value splits across its components: equal shares, or a standard ratio per drawing (for example rod 40%, barrel 40%, piston 10%, gland 10%).
- D3. Core owed: book the core charge as a deposit liability at issue, or keep it off the books until it falls due.
- D4. Repair converted to Core mid-job: costs to date go to the customer job (written off) or into the core's value.

Migrations 54 to 56 are built. 57 fixed the rounding issue in section 10, and 58 fixed the WO guard (see MIGRATIONS.md).
