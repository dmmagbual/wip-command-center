# WIP Command Center — Corrected & Consolidated Specification (v1.1)

**Prepared for:** Akaliko PNG Limited — Hydraulic Cylinder Repair Workshop
**System author / vendor:** Danilo M. Magbual
**Status:** Blueprint for sign-off. Supersedes the earlier brief; merges it with the workshop SOP flowchart and all review decisions. **v1.1 adds** multi-tenancy, a commercial/licensing model, and administration. Items marked **[PROPOSED]** await your accept/change.

---

## 1. Purpose & scope

WIP Command Center is a **cloud-hosted, multi-tenant web application** that replaces paper forms and the Excel WIP Register for hydraulic core repair workshops. It enforces four control gates, runs the quotation-to-dispatch workflow per the SOP flowchart, and maintains a costing-grade WIP register.

It is designed as a **commercial product for sale to multiple workshops**, delivered two ways (SaaS and self-hosted licence — §3) from a single reusable core. For each workshop it is a deliberate **standalone island** from NetSuite (own inventory qty/cost for costing only), with the schema built so a NetSuite feed can be switched on later without redesign.

---

## 2. Architecture

| Layer | Choice |
|-------|--------|
| Client | Browser-based web app (desktop + tablet); no installation |
| Application | Secure Web API (ASP.NET Core [PROPOSED]); enforces tenancy, gates, approvals, RBAC, numbering, licensing, and audit **server-side** |
| Database | Azure SQL (cloud), multi-tenant |
| Auth | Per-user login (username = email), token-based; role-based access control |
| Secrets | DB connection string in server config / Key Vault — never on any client |

**Swappable client:** the API + DB is the product IP. A browser front-end ships now; a native Windows (WPF) client could be added later on the same core without rework. Native desktop is **not** recommended as the first release — a browser already runs on every device, and a second UI codebase is a poor use of a solo maintainer's time.

---

## 3. Multi-tenancy & deployment models (NEW)

**Tenancy model:** single application, one database, **`TenantId` on every business table** (shared-schema multi-tenant). Every query is tenant-scoped at the API; no workshop can see another's data. (Alternative — database-per-tenant — is available if a buyer contractually requires physical data separation; the code supports both via connection routing. **[PROPOSED]** default = shared-schema.)

**Two commercial delivery models from the same codebase:**

| | SaaS (hosted by you) | Self-hosted licence (hosted by customer) |
|---|---|---|
| Revenue | Recurring subscription (per workshop / per seat) | One-time licence + annual support |
| Delivery | Customer signs up; nothing to install | Deployment package onto their server/PC; staff reach it via browser on their LAN |
| Updates | You push once | You push per customer |
| Data location | Your cloud | Customer premises |
| Unlocked by | Active subscription | Licence key (§4) |

Both run the identical web app; self-hosted is the same product gated by a licence key. Your copyright and licence notice appear in both.

---

## 4. Licensing, activation & copyright enforcement (NEW)

- **Licence key per tenant**: encodes tenant ID, plan (seats/modules), issue + expiry dates, signed by your private key and validated server-side.
- **Activation**: on first run (self-hosted) or sign-up (SaaS), the tenant is bound to a licence. Expired/invalid licence → read-only or locked, per policy **[PROPOSED]**.
- **Seat enforcement**: active user count checked against the licence seat limit.
- **Copyright**: the mandatory notice (footer of this doc) appears on the login screen, About dialog, status bar, and all printed reports.
- Licence issuance/revocation is a **Provider Super-Admin** function (§8).

---

## 5. Work Order lifecycle (from the SOP flowchart)

Nothing moves without a **WO number** (`CUST-MMYY-SEQ`), assigned at receiving, closed at dispatch.

| # | Stage | Owner | WO Status on exit |
|---|-------|-------|-------------------|
| 1 | Receive core, issue **CRR**, tag core, open WO in WIP | Storeman/Receiving, Workshop Assistant | OPEN |
| 2 | Disassembly — sign WO Traveler in/out, record consumables via **MRS** | Disassembly (Production) | IN DISASSEMBLY |
| 3 | Inspection — measurements, NDT; prepare **DAR**, submit to WM | Quality & Inspection | INSPECTED |
| 4 | Assess damage, define Scope; internal quote approval; issue **Quotation** to customer; core to holding, work stops | Sales, WM, OPS | QUOTED |
| 5 | Await customer **PO**. Follow up 14 days (ON HOLD). No PO by 30 days → return core at customer cost, storage fee may apply | Sales | ON HOLD / (return) |
| 6 | Verify PO vs quotation, raise **Sales Order**; issue **Vendor PO** if parts required; WM signs release | Sales, WM | RELEASED FOR REPAIR |
| 7 | Repair per Scope: Machining, Welding, Honing & Polishing, Chroming, Line Boring. Each stage on WO Traveler (date/time in/out, technician, parts/consumables via MRS). HOLD POINT after each — Section Lead checks, Quality verifies; core cannot move unsigned | Production, Section Lead, Quality | IN REPAIR |
| 8 | Final inspection: assembly check, pressure/function test; issue **QC Certificate**; record Date of Assembly | Quality | QC PASSED |
| 9 | Painting & Packing — sign WO Traveler | Painting & Packing (Production) | PACKED |
| 10 | Compile document pack, verify completeness; WM countersigns | Workshop Assistant, WM | READY – AWAITING INVOICE |
| 11 | Verify pack, issue **Invoice** + **Delivery Note**, record invoice in WIP | Accounting | INVOICED |
| 12 | Release only against Invoice / signed DN; customer/courier signs DN | Warehouse – Dispatch | CLOSED |

**Parallel — Parts Procurement:** Vendor PO to supplier; track Status of Parts, Ordered Date, Arrival Date. **Additional damage found → STOP work, inform WM → supplementary quotation → resume only on customer approval** (attached to WO Traveler).

---

## 6. Control gates (server-enforced)

| Gate | Rule | Blocks until | Override |
|------|------|--------------|----------|
| **Gate 1** | No WO number, no entry | Valid WO exists before any downstream record | none — hard rule |
| **Gate 2** | No parts issued without WO **+ active Sales Order** | SO exists and WM signed "Released for Repair" before any MRS/parts issue or repair stage | OPS, logged |
| **Gate 3** | All documents in, invoice out | Document pack complete (CRR + DAR + Quotation(s) + PO + SO + WO Traveler + MRS copies + QC Certificate) before invoicing | OPS, logged |
| **Gate 3b** | No invoice, no release | Invoice issued and DN signed before release/dispatch | OPS, logged |

Every override logs actor, reason, timestamp.

---

## 7. Quotation lifecycle & approvals

**Internal two-tier (before the quote leaves the building):** Sales drafts header → WM edits labour and approves (**1st tier**) → OPS approves (**2nd tier**) → Sales issues quotation (`EST-AP-XXXXXX`).
**External (starts work):** Customer **PO** received → Sales verifies PO vs quotation, raises **SO** (`SO-AP-XXXXXX`) → WM signs "Released for Repair" (Gate 2).

**Immutability & variation control:** an issued quotation is locked. Any change — including mid-repair damage — goes only through a **supplementary quotation** with its own internal + customer approval before work resumes.

**Zero / negative quote quantities permitted** — estimates only; Gate 2 stops work until the part is actually available.

---

## 8. Roles & permission matrix

Your **11 operational roles** are unchanged. Administration is a separate system function, so v1.1 adds a **Tenant Administrator** and, at the SaaS level, a **Provider Super-Administrator** (you). Operational roles = 11; system roles = 2.

| # | Role | Code | Rights |
|---|------|------|--------|
| 1 | Storeman / Receiving | STORE | Core receiving, issue CRR, tag core. No quote/financial edit |
| 2 | Workshop Assistant | WA | Open/edit WIP, assign WO numbers, move rows, compile document packs. No quotation editing |
| 3 | Quality & Inspection | QUAL | Prepare DAR, sign hold points, issue QC Certificate |
| 4 | Production Technician(s) | PROD | View only assigned WOs; sign routing steps (read-only WIP) |
| 5 | Workshop Manager | WM | Full labour quote editing; approve labour draft; **1st-tier** quote approval; release for repair (Gate 2) |
| 6 | Sales / Estimating | SALES | Create quotation headers, issue quotation, raise SO, follow up POs |
| 7 | Warehouse Manager | WHM | Stock availability, finalise draft materials, flag "Requires Purchase" |
| 8 | Procurement Officer | PROC | Raise Vendor PO from flagged lines, update parts arrival |
| 9 | Operations Director | OPS | **2nd-tier** quote approval; gate overrides |
| 10 | Accounting | ACCT | Issue invoice & DN, record invoice, view document packs |
| 11 | Warehouse – Dispatch | DISP | Release core against invoice & signed DN (Gate 3b) |
| S1 | **Tenant Administrator** | ADMIN | Manage users/roles/settings **within their workshop**; issue initial passwords; deactivate/delete users; configure numbering & rates. **Cannot** edit the audit log |
| S2 | **Provider Super-Administrator** | PROV | Vendor-level: create/suspend tenants, issue/revoke licences, seat limits. **No access to tenant business data** unless granted for support |

**Control-action grid** (✔ = permitted):

| Action | STORE | WA | QUAL | PROD | WM | SALES | WHM | PROC | OPS | ACCT | DISP | ADMIN |
|--------|:---:|:--:|:---:|:---:|:--:|:---:|:---:|:---:|:--:|:---:|:---:|:---:|
| Issue CRR / receive core | ✔ | | | | | | | | | | | |
| Assign WO / edit WIP / compile pack | | ✔ | | | | | | | | | | |
| Prepare DAR / hold point / QC cert | | | ✔ | | | | | | | | | |
| Sign routing step (own WO) | | | | ✔ | | | | | | | | |
| Edit labour quote | | | | | ✔ | | | | | | | |
| Create/issue quote / raise SO | | | | | | ✔ | | | | | | |
| Finalise materials / stock check / flag purchase | | | | | | | ✔ | | | | | |
| Raise Vendor PO / update arrival | | | | | | | | ✔ | | | | |
| Approve quote — 1st tier | | | | | ✔ | | | | | | | |
| Approve quote — 2nd tier | | | | | | | | | ✔ | | | |
| Release for repair (Gate 2) | | | | | ✔ | | | | | | | |
| Issue invoice + DN | | | | | | | | | | ✔ | | |
| Release/dispatch (Gate 3b) | | | | | | | | | | | ✔ | |
| Gate override | | | | | | | | | ✔ | | | |
| Manage users / settings | | | | | | | | | | | | ✔ |

---

## 9. User accounts, authentication & lifecycle (NEW)

- **Username = the user's email address** (unique within a tenant).
- **Account creation:** the Tenant Administrator creates the user, assigns role(s), and the system issues an **initial temporary password** (admin-set or system-generated). The user is **forced to change it on first login**.
- **Password policy [PROPOSED]:** minimum length + complexity, no reuse of last N, optional expiry; secure reset via email; account lockout after repeated failures.
- **Resignation / offboarding:** the Administrator can **deactivate** a user (login disabled, records retained — this is the default and preserves the audit trail and referential integrity) or **delete** a user (hard delete only when no linked records exist; otherwise the system enforces deactivate).
- **Reactivation:** a deactivated user can be re-enabled.
- All account actions (create, role change, deactivate, delete, password reset) are written to the audit log.
- Passwords stored **salted + hashed** (never plaintext, never recoverable — only reset).

---

## 10. Document objects & numbering

Server-generated numbers (transactional, no duplicates), configurable prefixes per tenant.

| Document | Code | Format |
|----------|------|--------|
| Work Order | WO | `CUST-MMYY-SEQ` |
| Core Receiving Report | CRR | `CRR-AP-000000` **[PROPOSED]** |
| Damage Assessment Report | DAR | `DAR-AP-000000` **[PROPOSED]** |
| Quotation | EST | `EST-AP-XXXXXX` |
| Sales Order | SO | `SO-AP-XXXXXX` |
| Vendor PO | PO | `PO-AP-0000000` |
| Material Requisition Slip | MRS | `MRS-AP-000000` **[PROPOSED]** |
| QC Certificate | QC | `QC-AP-000000` **[PROPOSED]** |
| Invoice | INV | `INV-AP-0000000` |
| Delivery Note | DN | `DN-AP-000000` **[PROPOSED]** |
| WO Traveler | — | tied to WO number |

---

## 11. Inventory & costing

- **Island model.** WHM maintains item qty and unit cost for **costing only**; the app does not control physical stock. `NetSuiteRef` on each item for future integration.
- **Reconciliation.** Periodic report lists items where WIP qty/cost differs from a NetSuite export; qty variance affects only the costing figure, never a gate.
- **Excel bulk upload** (WHM): `Item Code | Description | Category | Unit | Qty on Hand | Unit Cost | Supplier | Minimum Stock`, validated with a row-level error report.
- **Effective-dated cost.** Re-upload creates a new cost record; never overwrites history. Quote material lines **snapshot** unit cost at capture.
- **Actual costing.** WIP value = confirmed material actuals + (labour hours × rate). WM estimate stands until PROC posts the actual.
- **Multi-currency.** Configurable in Settings; **default PGK**. Each cost line stores txn currency, FX rate, PGK-equivalent. **GST 10%** at total level; line costs GST-exclusive.
- **Non-inventory items.** WM can add an item not in the master (blank/temp code + own estimate), flagged for WHM to quick-add or flag "Requires Purchase."

---

## 12. Procurement (no PR)

WHM flags a line **"Requires Purchase"** → PROC raises a **Vendor PO** (`PO-AP-0000000`) directly → PROC tracks Ordered / Partially Received / Fully Received + dates. Actual unit cost posted by PROC updates the quote line **subject to the variation rule** (material change re-opens the quote via supplementary quotation, not a silent edit of an approved total).

---

## 13. WIP register fields (costing-grade)

Per WO: WO No., Customer, Core description, Status (§5), links to CRR/DAR/Quote/PO/SO/Vendor PO/QC/Invoice/DN, Scope, Labour est vs actual (hrs & cost), Material est vs actual, Currency & FX, GST, Total value, Dates (received/quoted/released/assembly/invoiced/closed), Parts status & arrival, zero-cost/variance flags, assigned technicians, `TenantId`.

---

## 14. Data model (tables — DDL is the next deliverable)

`Tenants`, `Licenses`, `WorkOrders`, `WorkOrderStatusHistory`, `Customers`, `Cores`, `Quotes`, `QuoteLabourLines`, `QuoteMaterialLines` (cost snapshot), `QuoteApprovals` (immutable, 1st/2nd tier), `SupplementaryQuotes`, `SalesOrders`, `InventoryItems`, `InventoryCostHistory` (effective-dated, `NetSuiteRef`), `Suppliers`, `VendorPurchaseOrders`, `PoReceipts`, `MaterialRequisitions` (MRS), `WOTravelerSteps` (per-stage sign-off + hold point), `Documents`/`Attachments`, `Invoices`, `DeliveryNotes`, `Users` (email username, salted+hashed password, status, first-login flag), `Roles`, `RolePermissions`, `Settings`, `NumberSequences`, `AuditLog` (append-only).

Every business table carries **`TenantId`** + `RowVersion` (optimistic concurrency) + Created/Modified By/At. `Tenants` and `Licenses` sit above the tenant boundary (managed by PROV).

---

## 15. Security & audit

- RBAC + tenant scoping enforced at the API, not the UI.
- Optimistic concurrency (`RowVersion`).
- Append-only audit log (actor, action, entity, before/after, UTC) — not editable through the app.
- Passwords salted + hashed; no client holds DB credentials; licence keys signed server-side.

---

## 16. Settings module (per tenant)

Default labour rate; GST rate (default 10%); base currency (PGK) + currency list & FX defaults; document prefixes & counters; inventory Excel template download; user/role administration (ADMIN); licence status (read-only, PROV-managed).

---

## 17. Open items for sign-off

1. Accept/replace the **[PROPOSED]** number formats (§10).
2. Multi-tenancy default = **shared-schema** (`TenantId`), with database-per-tenant available on request — OK? (§3)
3. Licensing on expiry → **read-only vs full lock** — your preference? (§4)
4. Password policy specifics (§9) — accept the proposed defaults or set your own.
5. Confirm **actual costing** (§11).
6. Tech stack assumption **ASP.NET Core** — accept or change before DDL/scaffold.

---

*Designed and developed by Danilo M. Magbual. All rights reserved. This software is proprietary; it may not be copied, distributed, or installed without the author's prior written permission. Please contact the author to request authorization.*
