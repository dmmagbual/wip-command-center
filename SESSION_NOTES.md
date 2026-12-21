# Session Notes — hand-off doc for a new chat

Purpose: when you start a **new** Cowork chat on this project, point it at this
file first (e.g. "read SESSION_NOTES.md in this folder before we start") so it
doesn't need re-explaining. Keep it updated after significant changes — append
a dated entry, don't rewrite history.

## What this is
WIP Command Center — a work-order / repair-shop management app for a hydraulic
cylinder repair & sales business in PNG. Vanilla JS + HTML front end, Supabase
(Postgres + RLS + Auth) back end. No build step, no git — deployed by manually
copying the `deploy/` folder to Netlify.

## Stack & deployment
- `wip-app.js` — all application logic. **Every edit must be copied to
  `deploy/wip-app.js`** (`cp wip-app.js deploy/wip-app.js`) and syntax-checked
  (`node --check wip-app.js`) before calling a change done.
- `index.html`, `styles.css` — shared between root and `deploy/`.
- Large Excel form templates (base64) live in separate lazy-loaded files
  (`dat-template.js`, `dar-template.js`, `stage-forms.js`, etc. — see
  `TEMPLATE_FILES` map near the top of `wip-app.js`). These load on demand via
  `ensureTemplate(globalName)`, not on page load.
- `sql/NN_description.sql` — numbered, idempotent migrations. Run manually in
  Supabase ▸ SQL Editor. Order and status tracked in `MIGRATIONS.md`.
- Root `.md` files (`MIGRATIONS.md`, `SETUP_GUIDE.md`, `SECURITY.md`, etc.) are
  dev docs — **not** copied to `deploy/`.
- **Netlify deploy is manual** — after every code change, remind the user to
  re-upload the `deploy/` folder. I cannot do this step myself.

## Key architecture patterns
- **Role permissions**: `ROLES`, `hasRole()`, `userRoles()`, `repairPerms()`
  (reads `app_settings.repair_permissions`, editable in Settings), plus
  hardcoded `canX()` gating functions per feature. RLS mirrors this at the DB
  level (`sql/28`, `sql/29` = the "security spine").
- **Excel export ("surgical fill")**: `fillTemplateSurgical(b64, editsBySheet,
  tickShapeIds, images, styleAppendXf)` unzips a real xlsx template (JSZip),
  patches `<c>` cell XML directly via `setCellXml()` (preserves the original
  letterhead/logo/drawings), can stamp an "X" onto a drawing shape
  (`tickBoxXml`, for checkbox-style shapes), and can clone+append a centered
  style to `styles.xml` when a template's own cell style isn't centered. This
  is how DAT, DAR, GRN, MIV, CRF/Job Order Record, Packing Slip, Delivery
  Docket and per-stage forms are all exported.
- **Repair Process / job cards**: `REPAIR_STAGES` (Receiving → Invoicing),
  `job_cards` table, one row per WO+stage. `PARALLEL_STAGES`/`MACHINING` =
  Chroming, Honing, Polishing, Welding, Machining, Line Boring — these run in
  parallel after Inspection. `openJobCard()` builds the stage modal.
- **Documents**: generic `documents` table + private `wo-files` Supabase
  Storage bucket, used for Job Order Record photos, DAR/DAT photos, invoices,
  proof of delivery, and (as of this session) per-stage certificates.

## Recent work (most recent first)
- **RRSC integration Phase 1 (2026-12-21).** Folds the unit model from Sean's RRSC Platform guide into the app.
  - New `rrsc.js` (loaded after `wip-app.js`): workshop switch, unit identity section in New WO, Unit identity and Change destination modals on the WO header, Work → Destination column with "changed" and "ID incomplete" flags on Dashboard/Register, register filter "Changed destination only", extra export columns, Settings tabs **Unit Identity** (drawings with Excel import, product types, machine models) and **Workshops** (Admin).
  - Hooks in `wip-app.js` are small and fall back to the old screens if `rrsc.ready` is false (tables missing).
  - Migrations 54 to 58 (see MIGRATIONS.md section 6). 58 fixes a live bug: the WO guard referenced columns that don't exist, so every non-Admin WO update failed.
  - Tested: `tests/rrsc_phase1_db_test.sql` (27 checks, local Postgres 16 with the Neon A to F schema) and a browser run of the screens against an in-memory data layer (21 checks). **Not yet run against Neon.**
  - Design and open accounting decisions D1 to D4: `docs/PHASE1_RRSC_INTEGRATION.md`.
- **DAR reworked: pricing moved to component pages, Summary locked (2026-07-28).**
  - Each component page (Rod/Barrel/Gland/Piston/Bolts) now has an EDITABLE
    repair-line table (7 cols: Sub Component, P/N, Qty, Part Received, Repair
    Recommendation, Repair hrs, Comment).
  - **Consumables picker was REMOVED from the DAR** (later in the session) —
    the DAR is an inspection/assessment record, not a work estimate; consumable
    usage is captured as job-card actuals. The consumables helper fns
    (`darConsRowsHtml`, `addDarConsumable`, `removeDarConsumable`,
    `DAR_CONS_REC`) and the `seedCostingFromDar` CONSUMABLE branch remain in
    code but are now DEAD (nothing renders/creates them).
  - Component card layout tightened: Inspection hours + the two measurements
    (e.g. ROD OD / Chrome Length) on one row; Measurements-Detail + Add-photo
    buttons on one row with thumbnails listed beneath.
  - Measurements/Detail popups compacted (UI only — input IDs + save logic
    unchanged, so DAR export cells don't move): Rod straightness A–D and Chrome
    fields each on one row; Rod 12-point + Barrel 13-point sizing tables now two
    columns; all eye tables 2×2; Gland/Piston/Bolts checklist dropdowns flow ~4
    per row (popup widened to 640). The MIV auto-print on materials issue was
    also removed (manual "print" link kept); the DAR/DAT Excel exports never
    call the printer.
  - The **Summary** page is now **read-only** — a compiled roll-up of every
    component's repair lines (consumables excluded). No add/edit/delete there.
  - All lines are still `dar_summary_lines` rows tagged by `component`. A
    consumable = a line with `repair_recommendation='CONSUMABLE'` +
    `inventory_item_id` + `qty` (reuses existing columns — **no DB migration**).
    `seedCostingFromDar` costs consumables as qty × inventory `unit_cost` into
    the cost-only `CONS-EST` flat line; legacy typed `consumables_cost` still
    summed for old DARs.
  - New fns: `darCompLineRowHtml`, `darCompLinesTableHtml`, `addDarCompLine`,
    `updateDarRecC`, `darPartSearchPickC`, `deleteDarCompLine`,
    `darSumRowHtmlRO`, `darConsRowsHtml`, `addDarConsumable`,
    `removeDarConsumable`, DAR doc helpers (`_darDocsFetch`, `darAttachDoc`,
    prefix `"DAR: "`). Add/edit re-render via `_reopenDar(woId, component)`.
  - Component narrative fields: briefly relabelled Remedy→Repair /
    Inspection→Recommendation, then **reverted back to Inspection / Remedy**
    (screen + raw Excel export + print view). DB columns `remedy`/`inspection`
    unchanged throughout. NOTE: the Rod Eye / Barrel Eye "Recommendation" boxes
    in the Measurements/Detail popup are a separate `recommendation` field and
    were left as-is.
  - **DAR now has an "Attached Documents"** card (Component Info tab), reusing
    the `documents` table + `wo-files` bucket.
  - OLD summary-editor fns (`darSumRowHtml`, `addDarSummaryLine`, `updateDarRec`,
    `darPartSearchPick`, `deleteDarSummaryLine`, `_darRefreshRow`) are now DEAD
    CODE — left in place, nothing calls them.
  - Backup taken before edits: `_backup_2026-07-28_1437.tar.gz` (root).
  - **NOT yet tested against Supabase/live** — needs manual testing after deploy.
    Watch: legacy summary lines whose `component` isn't one of the five pages
    show read-only on Summary but aren't editable on any component tab.
- **Export form button fixed** — it checked `window.STAGE_FORMS[stage]`
  *before* that (439KB, lazy-loaded) file had ever been fetched, so on a fresh
  session the button never appeared for any stage (chicken-and-egg). Now
  gated on a static `STAGE_FORM_NAMES` list instead. Also fixed a name
  mismatch so "Packing" correctly finds the template stored as "Packing &
  Dispatch" (`STAGE_FORM_ALIASES`).
- **Per-stage document upload** — Chroming, Honing, Polishing, Machining, Line
  Boring job cards now have an "Attached Documents" section: label + file
  picker (multi-file), list of what's attached, reuses the existing
  `documents` table/bucket (stage encoded as a `"Stage: label"` prefix, no new
  DB column). Welding was deliberately left out (not requested).
- **DAT (Disassembly) export template** — replaced with the user's
  `FORMS/DAT FORM.xlsx` (42 free-form blank rows, no fixed component names).
  Fixed in order: (1) checklist stopped seeding default components — fully
  free-form; (2) Save button + "Saved ✓ [time]" confirmation; (3) Additional
  Comments free-form on export; (4) on-screen Qty columns centered; (5)
  checkbox **tick marks** — real drawing shapes (`drawing1.xml` `<xdr:sp>`
  rectangles, one Yes/No pair per row 10–51, IDs hardcoded in
  `DAT_AVAIL_BOX_IDS`) now get stamped instead of overwriting the printed
  Yes/No label text; (6) exported **Qty Available column centering** — the
  template itself uses 3 different, inconsistently-aligned styles across rows
  10–51; rows 24–32 swap to an existing centered twin style, rows 33–50 and
  row 51 needed brand-new cloned centered styles appended to `styles.xml`
  (`DAT_E_STYLE_SWAP` / `DAT_E_STYLE_CLONE_XFS`); (7) WO#/Model/Component
  header text color changed from green to blue in the template itself
  (`FORMS/DAT FORM.xlsx` + regenerated `dat-template.js`).
- **Costing Worksheet** — Labour/Services Amount now auto-calculates from
  Qty × Unit price; column widths fixed (Unit price 135px, Amount 150px, up to
  1,000,000.00).
- **Inventory** — item edit/delete restricted to Admin only (UI + RLS via
  `sql/53_inventory_items_admin_lock.sql`, audited). Add/Import stays
  Warehouse Manager or Admin. **`sql/53` has not been confirmed run yet.**
- **Role Guide** (in-app help) rewritten to match actual `repairPerms()` /
  `canX()` permissions exactly, not a marketing summary.
- **"CRF" → "Job Order Record"** — all user-facing text updated; internal
  identifiers (`crfs` table, `canEditCrf`, etc.) deliberately left unchanged.

## Known pending items
- `sql/53_inventory_items_admin_lock.sql` — written, not yet confirmed run in
  Supabase.
- Netlify redeploy of `deploy/` — remind the user after any code change.

## Working conventions to keep
- Verify against the **actual template file bytes** (Python/openpyxl/zipfile
  simulation) before claiming an Excel-export fix works — guessing from XML
  excerpts has caused real bugs twice this project (missed drawing shapes,
  missed a third inconsistent style range).
- Always `node --check wip-app.js` and diff `wip-app.js` vs `deploy/wip-app.js`
  after every edit.
- User prefers concise, direct answers — no filler, no over-explaining.
