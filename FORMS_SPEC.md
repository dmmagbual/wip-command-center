# WIP Command Center — Forms Specification

Living document. Each form Danilo defines is recorded here so the app is built to match exactly.
Source samples live in the project uploads (IN PROGRESS.xlsx, COMPLETED JOBS.xlsx).

---

## Form 1 — In-Progress Dashboard ("Work in Progress")

The main dashboard. Shows only **pending / not-yet-completed** work orders. Downloadable to Excel
in this exact layout, with company header + logo.

**Columns (final, after Danilo's edits):**

| Col | Field | Notes |
|-----|-------|-------|
| A | WO Number | e.g. SIP-0626-0001 |
| B | Description | e.g. Cylinder rebuild |
| C | Date Received | |
| D | Customer | |
| E | Unit | machine / equipment |
| F | Component | e.g. Rockbreaker, Telescopic Cylinder |
| G | Part Number | often n/a |
| H | Material No. | often n/a |
| I | RFQ # | often n/a |
| J | Date of Disassembly | |
| K | Date of Inspection | |
| L | Date Rec'd of DAR | |
| M | Quotation No. | e.g. EST-AP-0000578 |
| N | Date Quoted | |
| O | Quoted Amount (PGK) | default currency PGK (see Settings) |
| P | PO # | customer PO |
| Q | PO Date | |
| — | **Job In Progress** | **AUTO-derived** from furthest milestone (see ladder below) |
| — | Comments | free text |

**Removed from this view** (moved to Completed): Date of Assembly, Invoice Date, Invoice No.,
Invoice Amount, and the old "WO Status" column (redundant — everything here is pending).

**Auto "Job In Progress" ladder** [CONFIRM labels]:
1. Received, no disassembly date → RECEIVED — AWAITING DISASSEMBLY
2. Disassembly date filled → DISASSEMBLY IN PROGRESS
3. Inspection date filled → INSPECTION IN PROGRESS
4. DAR received date filled → DAR / QUOTATION PREP
5. Quotation No. + Date Quoted filled, no PO → PO IN PROGRESS (awaiting client PO)
6. PO # + PO Date filled → REPAIR IN PROGRESS
7. Invoice issued → auto-moves off dashboard to Completed

**On-screen extras:** filter + sort (by customer, status, date) and a search box.

---

## Form 2 — Completed Cylinders / Completed Jobs

A WO automatically moves here once it is invoiced/completed. Same base columns as In-Progress,
**plus** the completion + costing columns.

**Additional columns vs In-Progress:**

| Col | Field | Notes |
|-----|-------|-------|
| R | Date of Assembly | |
| S | Invoice Date | |
| T | Invoice No. | |
| U | Invoice Amount (PGK) | |
| V | Scope of Repair | |
| W | Remarks / Pick up Date | |
| X | Production Cost | actual cost — used for margin |

Header rows in sample: title "Work in Progress", "as of: =TODAY()". App will render a live
"as of" date. Export includes company header + logo.

---

## Global decisions

- **Currency:** default PGK, but a **Settings** option lets Danilo choose the default currency.
- **Exports:** Excel download for each view, with **company header + logo** and title block.
- **Auto-move:** invoiced WOs leave In-Progress and appear in Completed automatically.
- **Job status is derived, not typed** (In-Progress ladder above).

---

## Architectural principle — ONE register, many views (CONFIRMED)

There are NOT separate tables/sheets. There is ONE `work_orders` table with two tags:
- **Type:** STANDARD | WARRANTY | INTERNAL
- **Status:** IN PROGRESS | ON HOLD | COMPLETED

Every "form" is a filtered view of that one table (no copying, no re-keying, no reconciliation):
| View | Filter |
|------|--------|
| In-Progress dashboard | Type=STANDARD AND Status=IN PROGRESS |
| On Hold | Status=ON HOLD |
| Completed | Type=STANDARD AND Status=COMPLETED |
| Warranty Claims | Type=WARRANTY |
| Internal Work Orders | Type=INTERNAL |

Lifecycle: RECEIVED → IN PROGRESS ⇄ ON HOLD → COMPLETED (invoiced).
WARRANTY links to a past Completed WO. INTERNAL ends as INVENTORY at cost.

## Form 3 — On Hold Work Orders (CONFIRMED)
- Standard WO with Status flipped to ON HOLD **manually**, after quote sent, when client asks to pause.
- Distinct from auto "PO IN PROGRESS" (normal waiting).
- Keep flowchart discipline: Date placed on hold, Follow-up at 14 days, return core after 30 days (flag).
- Same columns as In-Progress + Date On Hold + Follow-up Date + reason.

## Form 4 — Warranty Claims (CONFIRMED)
- Returned unit repaired at NO charge → no quote, no customer PO, no invoice.
- Has a **Production Cost** (workshop absorbs it) → feeds a **Cost of Warranty** report (by period/customer/component).
- **Links to original WO** (original WO #, original invoice, original date).
- Numbering: carries original WO number + suffix `-W1`, `-W2` ... (CONFIRMED)
- Columns: base item/date columns + Original WO link + Defect/Reason + Production Cost + Remarks.

## Form 5 — Internal Work Orders (CONFIRMED)
- Internal rebuilds of scrap cylinders for inventory. No customer, no quote, no PO, no invoice.
- On completion, the rebuilt unit is added to **Inventory at its Production Cost** (cost basis for later sale/margin).
- Numbering: `AKP-MMYY-####` (AKP=Akaliko PNG; MMYY stamp; #### sequence resets each year).
- Columns: WO#, Description, Date Received/Started, Unit, Component, Part No., disassembly/inspection/DAR/assembly dates, Scope, Production Cost, Output Inventory Item link, Status.

## Bonus reports that fall out for free
- Margin per job (Completed): Invoice − Production Cost
- Cost of Warranty (Warranty): sum of production cost of no-charge rework
- Reman inventory value (Internal): production cost as cost basis

## Form 6 — Lead Time of Completed Work Orders (CONFIRMED concept)

PURE DERIVED REPORT — no new data entry. Uses dates already on each WO. Scope: COMPLETED WOs only
(computes only when Invoice date exists). Replaces fragile external INDEX/MATCH to '2026 SALES' file.

**Stage durations (days):**
| Column | = | Measures |
|--------|---|----------|
| Disassembly | Disassembly − Received | teardown speed |
| Inspection | Inspection − Disassembly | inspection turnaround |
| DAR | DAR received − Inspection | assessment speed |
| Quote | Date Quoted − DAR | quoting speed |
| PO | PO Date − Date Quoted | CUSTOMER decision time |
| Assembly | Assembly − PO Date | repair time |
| Invoice | Invoice − Assembly | billing speed |
| Delivery/Dispatch | Delivery Date − Invoice Date | release / collection lag (customer time) |
| GROSS TOTAL | Delivery − Received | full door-to-door turnaround |

New milestone added: **Date of Delivery/Dispatch** (unit released against signed Delivery Note = Gate 3b).
This is the same as the Completed sheet's "Pick up Date" — formalized as a real date field.

Bottom rows: TOTAL and AVERAGE per stage (as in sample).
Customer-controlled gaps (awaiting PO, awaiting collection) excluded from Workshop lead time.

**Upgrades (CONFIRMED):**
- Split **Gross lead time** (received→delivered) vs **Workshop lead time**.
  Workshop lead time = Gross MINUS **on-hold days only**.
  Awaiting-PO and awaiting-collection DO count (they measure sales follow-up and logistics coordination —
  both company-controllable). Only explicit ON-HOLD (client-requested freeze) is excluded.
- Durations measured in **CALENDAR days** (CONFIRMED).
- Average lead time by customer / by component (on-screen filters).

## Form 7 — Production Summary Dashboard (CONFIRMED concept, enhancements proposed)

PURE ROLLUP of the one work_orders table (counts + value by customer × status). No new data entry.

**Original layout:** customer rows × status columns in 3 groups —
- Status of Work Order: Work Order (total) | Invoiced & Delivered | Pending | Pending/On Hold
- Status of Quotation: Quotation Issued | PO Received | PO in Progress
- Status of Purchase Order: PO Received | Invoiced & Delivered | On Going
- Totals row + "Status of Pending WO" mini-table with pie chart.

**God-mode redesign (CONFIRMED). Layout order = glance -> decide -> drill:**
1. KPI strip (top): counts (active / in-progress / on-hold / completed) + Kina (pipeline value, order book, invoiced). [Kina: CONFIRMED]
2. Pipeline funnel (prime spot): Quotation Issued -> PO Received -> Invoiced, with **quote-to-order win rate %**. [CONFIRMED]
3. Customer matrix with toggle **count <-> Kina value**.
4. Donut (pending WO by status) + Top-customers bar, side by side.
5. Monthly throughput line (bottom): WOs received vs completed.
- Live, exportable with header/logo.
- **Period filter: default CURRENT MONTH**, presets month / quarter / year / custom range. [CONFIRMED]

## Forms still to come (Danilo will upload / describe)
- none pending — Danilo to confirm the set is complete, then BUILD (Phase 4).
- CRR, WO Traveler, DAR, Quotation, Sales Order, Vendor PO, MRS, QC Certificate, Invoice, Delivery Note (expected from workflow)

## REPAIR PROCESS (WO Traveler) — job cards  [DESIGN LOCKED, forms incoming]

New top-level tab "Repair Process" with stage sub-tabs (stage-centric queues), plus each WO's
full traveler on its detail page. Cards are the DATA-ENTRY layer; the WIP register is the read-out.

13 stages: 1 Receiving, 2 Disassembly, 3 Inspection, 4 Chroming, 5 Honing, 6 Polishing,
7 Welding, 8 Machining, 9 Line Boring, 10 Assembly, 11 Painting, 12 Packing & Dispatch, 13 Invoicing.

Locked decisions:
- Each stage shows a card. Every card must be consciously closed as **Done (signed)** or **N/A (WM ticks)**.
  WO cannot be completed/invoiced until every stage is resolved (COMPLETENESS GATE).
- Sequential: a stage opens only when the previous is Done or N/A.
- Repair-execution stages 4-9 cannot open until WO is Released for Repair (Gate 2).
  Receiving/Disassembly/Inspection happen BEFORE the quote.
- Cards filled by WM or QC only.
- 3 job kinds (Cylinder Repair / Fabrication / Other) pre-suggest which stages are N/A; WM confirms.
- Costing: stage cost = ELAPSED hours in stage x SECTION RATE (rate set per stage in Settings;
  headcount already baked into the rate; multiple people/days = more hours, same rate). CONFIRMED.
- Cards feed: milestone dates -> WIP; disassembly+inspection findings -> DAR; hours -> actuals_labour
  by category -> production cost -> margin (reuse existing actuals/variance; no duplication).
- Data model: job_cards (wo_id, stage, status[NotStarted/InProgress/Done/NA], date_in, date_out,
  hours, rate_snapshot, cost computed, filled_by, qc_signoff, notes, + form-specific fields).

Forms folder renamed EXCEL FORMS -> FORMS. Danilo provides each form; captured below.

### CRF — Core Receiving Form (Stage 1). CRR renamed to CRF.
Fields: Date received, Time received, CRF No., Customer name, Contact person/phone,
Core description (type,size), Model, Serial No., Accessories/items received,
Photos taken (Y/N), Core tagged (Y/N), Visible condition on arrival, Received by, Verified by WHO.
- Completing CRF CREATES the WO (Gate 1) and stamps Date Received.
- New WO fields to add: model, serial_no, contact.
- Receiving-card fields: crf_no, time_received, accessories, photos_taken, core_tagged,
  condition_on_arrival, received_by, verified_by.

### Forms still needed
- Job Card(s) for the 3 kinds (Cylinder Repair / Fabrication / Other) — esp. Disassembly & Inspection.
- DAR (Damage Assessment Report) form.

### CRF update — photo attachments (CONFIRMED)
- CRF supports attaching MULTIPLE real photos (not just a Y/N flag).
- Photos stored in Supabase Storage bucket `wo-photos` (auth-only read/write); linked via the
  existing `documents` table, tagged stage=Receiving, type=PHOTO.
- "Photos taken?" becomes automatic (yes if any photo attached).
- Same photo-attach capability should be available on the Disassembly/Inspection cards (feed DAR).

## DAT (Disassembly, Assembly & Testing) + DAR (Damage Assessment Report)  [approach: DATA-IN / DOCUMENT-OUT]

APPROACH CONFIRMED: capture data in clean web cards (data-in); generate the formatted printed
form as an export (document-out). Do NOT replicate the print layout on screen.

### DAT - Disassembly (Doc DAT-DSY-001)  [was mislabeled DAR]
DAT = Disassembly, Assembly & Testing (Assembly + Testing variants will follow later).
Incoming Cylinder Checklist. Header: WO No., Make/Model, Component Name, No. of Hours, Revision.
Component checklist (~23 rows: Rod, Barrel, Gland, Piston, Front/End Cap, Retainer, Middle Tube,
Rod/Barrel Eye, Bushing BE/RE, Cushion Sleeve, Retainer/Clevis Bolt, Tie Bar, Gland Bolt, Washer,
Piston Nut, Valve, Air Vent, Snap Ring, Pin Wiper, Seal Kit) with columns:
Component | Part No. | Availability (Y/N) | Qty Available | Qty Missing | Condition.
Footer: Additional Comments; Prepared By (DAT Operator); Sighted By (DAT Supervisor). + photos.
Prefills header from the WO.

### DAR (Damage Assessment Report) - 6 sheets / ~8 pages
- Summary: letterhead + Component Information (Customer, AKALIKO W/O, Customer W/O, RFQ, Arrival/Report
  dates, Make & Model, Asset/Unit, Component, Part No, Serial, Component Hour, SMU Hour, Position,
  Bore ID Ø, Rod OD Ø) -- MOST PREFILL FROM WO. + Damage Summary table (19 components x
  P/N, Qty, Part Received, Repair Recommendation, Comment).
- Component pages (FIXED SET): Rod, Barrel, Gland, Piston, Bolts -- each markable N/A.
  Each: Inspection notes, Remedy, measurements (Bore/Rod/Gland/Piston Ø, Chrome/ID length),
  and images.
- IMAGES are TWO kinds per component page:
  (a) FIXED reference drawings (template engineering diagrams -- MUST appear as-is in the output).
      Saved in assets/dar_templates/ (image2/3/4.emf; convert EMF->PNG/SVG for export). image1.png = logo.
  (b) Inspection PHOTOS uploaded per job (base64 documents, like CRF photos).

### Data model (proposed): dar (per WO header+summary) + dar_components (row per component:
   part_no, qty, part_received, availability, qty_available, qty_missing, condition, inspection,
   remedy, measurements, applicable/NA, photos). DAT-disassembly feeds availability/qty/condition.

### Build order: (1) DAT-Disassembly card, (2) DAR (Summary + component sub-cards), (3) DAR export doc.

## STANDING RULE
- EVERY form/report gets an **Export** (Excel) button by default. Do not ask.

## QUOTE LABOUR RULE (after DAR) — CONFIRMED
- WM drafts the quote after the DAR. Labour section is HYBRID:
  - Disassembly + Inspection lines: hours AUTO-FILLED from actuals and LOCKED (read-only).
    * Disassembly hours <- DAT-Disassembly.no_of_hours.
    * Inspection hours  <- DAR (add an "Inspection Hours" field to the DAR).
  - All other labour lines: ESTIMATES (editable).
- Pricing: locked hours x Sell rate = quoted amount; x Actual rate = real cost (margin exact on done work).
- Implement when building the DAR + quote step (right after DAR Summary/sub-cards).

## DAR inspection hours — CORRECTION (CONFIRMED)
- Inspection hours are captured PER COMPONENT on each DAR sub-card (Rod, Barrel, Gland, Piston, Bolts).
- The DAR SUMMARY sheet SUMS them into a total inspection hours (it already has an hour summary).
- That summed total feeds the LOCKED "Inspection" labour line in the draft quote.
- (Supersedes earlier note about a single Inspection Hours field.)

## STANDING RULE (updated)
- For any form that has a native Excel template, the Export = FILL THE TEMPLATE and download (pixel-perfect, drawings preserved). Template embedded as base64 JS asset; cell map in code.
- DAT-Disassembly and DAR now use template-fill. Apply same to all future templated forms.

## COSTING WORKSHEET (was "Draft Quote") + DAR damage summary — CONFIRMED

Draft Quote is RENAMED **COSTING WORKSHEET** — INTERNAL only, never faces the customer.
It is the cost-capture basis for the FINAL quote prepared in NetSuite.

### DAR "Damage Summary & Repair Recommendation" -> two dynamic lists (replaces fixed 19-row table)
- **Labour**: Category (dropdown -> Settings labour items, brings rates) + Description (free text, repeatable category) + Est. Hours.
- **Parts & Components**: Part No. (ref inventory master -> carrying cost + desc) + Description + Qty + Unit Sell + **Flat Rate? (checkbox)**.
- CLIENT-FACING DAR shows ONLY the recommendation: labour (category+description+hours) and parts (part no+description+qty). NO Unit Sell / carrying cost / Flat-Rate flag on the DAR.

### Flat-rate mechanics (3 streams)
- Inventory: ALL parts itemized + decremented (incl. flat-rate).
- Quote price: flat-rate parts EXCLUDED (covered by flat fee); charged parts priced.
- Production cost: ALL parts qty x CARRYING COST (incl. flat-rate) — Option A (confirmed).

### Pricing / costing rules
- Charged part Unit Sell = carrying cost x markup% (Settings), override allowed. (#1 yes)
- Part cost = inventory CARRYING COST (unit_cost), maintained by Warehouse Manager (updated at go-live).
- Flat rate: lives in Quote PART 3 (Other Charges & Flat Fees). Chosen by WM from a **Flat-Rate table**
  (new, Settings, WM-owned): keyed by cylinder type; Name + Amount; flat rate has NO cost of its own
  (its cost = itemized flat-rate parts' carrying cost + labour). (#3 yes)

### Costing Worksheet (internal) shows COST | SELL | MARGIN
- Labour line: Category | Description | Hrs | Actual rate->Cost | Sell rate->Price
- Parts line:  Part No | Description | Qty | Carrying cost->Cost | Unit Sell->Price | Flat?
- Flat fee:    Name (WM flat-rate table) | Amount (revenue)
- Totals: TOTAL COST | TOTAL SELL (labour + charged parts + flat fee) | MARGIN
- Locked Disassembly + Inspection labour lines come from DAT/DAR actual hours.
- Reorient away from customer-style layout (no branded customer quote — NetSuite does that). (#1 yes)

### Doc split
- DAR = customer-facing (assessment + recommendation, no costs).
- Costing Worksheet = internal (all costs + margin) -> NetSuite final quote.

## BUILD LOG — Costing Worksheet + Flat-Rate + DAR two-list (this session)

BUILT & VALIDATED (node --check passes):
- **SQL** `sql/15_costing_worksheet.sql` — RUN THIS IN SUPABASE. Adds:
  - `flat_rates` (cylinder_type, name, amount) — WM register.
  - `quote_labour_lines`: category, description, actual_rate, cost_amount, locked.
  - `quote_parts_lines`: part_no, flat_rate.
  - `work_orders`: quote_total_cost, quote_margin.
- **Settings ▸ Flat Rates** — new sub-tab, CRUD (cylinder type + name + amount).
- **Costing Worksheet** (renamed from "Quote" tab): Part 1 Labour (Cost rate/Sell rate/Cost/Sell/Margin),
  Part 2 Parts (carrying cost/unit sell/cost/sell/margin, flat-rate = cost only), Part 3 flat fee picked
  from the register. TOTAL COST | TOTAL SELL | MARGIN (+ %). Option A costing wired in recalc.
- **WO DAR tab** damage summary = two lists (Labour: category+description+hours; Parts: part-no+
  description+qty+flat-rate). No prices shown (client-facing recommendation). Feeds the same
  quote_labour_lines/quote_parts_lines the Costing Worksheet totals.

TWO DAR SURFACES EXIST (to reconcile):
- WO-detail **DAR tab** (`renderDarTab`) — now the two-list costing entry. DONE.
- Formal **DAR document** (`showDarModal`/`exportDarTemplate`, 6-sheet client file) — STILL the fixed
  19-row grid (dar_summary_lines) mapped to template rows 34-52. Converting it to the two lists means
  remapping the calibrated template. OPEN DECISION before touching (see chat).

## UPDATE — two-list moved into the FORMAL DAR (this session, cont.)
The formal DAR document (`showDarModal` → `exportDarTemplate`, the 6-sheet client file) is the
LATEST/primary DAR. Its Damage Summary is now the two lists (Labour + Parts), editing the same
quote_labour_lines / quote_parts_lines the Costing Worksheet totals — one source of truth.
- Export mapping (Summary rows 34-52): parts first (C=part_no, D=qty, E=description, F="Replace / supply new"),
  then labour (E=category, F=description, I=hours). No prices/flat-rate flags on the client DAR.
- Totals centralised in `refreshWoTotals(woId)` so edits from the DAR modal, the WO DAR tab, or the
  Costing Worksheet all recompute cost/sell/margin identically.
- `dar_summary_lines` (old 19-row grid) is retained in the DB but no longer shown/exported.
- The older WO-detail "DAR" tab also carries the two-list (same data) — harmless; formal DAR is primary.
VERIFY: export one DAR and confirm rows 34-52 read correctly and drawings are intact.

## UPDATE — locked stage labour (Disassembly / Inspection)
- Disassembly & Inspection labour lines are AUTO-SEEDED and LOCKED (no manual entry):
  - Disassembly hours <- DAT (`dat_disassembly.no_of_hours`).
  - Inspection hours  <- sum of applicable DAR component inspection hours.
- Visibility: DAR / Damage Summary shows the LOCKED Disassembly line only (Inspection not finalised yet
  at that stage). The Costing Worksheet shows BOTH locked lines with their fixed hours.
- Rates come from the Settings labour items named exactly "Disassembly" and "Inspection"
  (sell rate -> price, actual rate -> cost). If those items are missing, hours still lock but rates are 0.
- Sync points: `syncLockedLabour(woId,false)` on DAR modal open; `syncLockedLabour(woId,true)` in loadWoBundle.

## CORRECTION — two-list belongs in the QUOTE, DAR keeps its 19-row grid
Reverted: the formal DAR (showDarModal + exportDarTemplate) keeps its original 19-component
damage grid (dar_summary_lines -> template rows 34-52). The WO-detail "DAR" tab is back to its
original findings card.
The two categories now live ONLY in the COSTING WORKSHEET (quote tab):
- Part 1 Labour: Category (labour item; Disassembly/Inspection greyed-out/auto) + Description + Hours,
  editable; Cost rate/Sell rate/Cost/Sell/Margin; remove.
- Part 2 Parts & Components: Part No (inventory) + Description + Qty + Flat-rate flag, editable;
  carrying cost/unit sell/cost/sell/margin; remove.
- Disassembly (from DAT) & Inspection (from DAR components) auto-seed as LOCKED labour lines here.
- Part 3 flat fee from the register; TOTAL COST | TOTAL SELL | MARGIN.
Authoring functions submitDarLabour/submitDarPart now drive the worksheet add-rows.
(Dead code left in place: the DAR-modal handlers submitDarm*/updateDarm*/removeDarm* — unused, harmless.)

## REDESIGN — DAR damage grid drives labour + parts (this session)
RUN sql/16_dar_recommendation.sql in Supabase.
DAR "Damage Summary & Repair Recommendation" (19-row grid, in showDarModal):
- 19 default components seed every blank DAR but are EDITABLE and DELETABLE; "+ Add line" adds more
  (same component can repeat, e.g. two Rod lines: one Welding, one Machining).
- Repair Recommendation = DROPDOWN: Settings labour items (excl Disassembly/Inspection) + RE-USE + REPLACE.
  - labour item -> HOURS field shows on that line.
  - RE-USE -> no hours, no part.
  - REPLACE -> P/N cell becomes an INVENTORY dropdown; that part flows to costing.
Costing Worksheet (derived, syncCostingFromDar on WO open):
- Labour hours SUMMED per labour item across all DAR lines -> one costing labour line per item.
- Hours editable = OVERRIDE (hrs_overridden sticks; sync keeps override, shows "(DAR n)" hint).
- REPLACE parts pulled 1:1 (qty editable = override; flat-rate toggle here). Carrying cost x markup = unit sell.
- Disassembly (DAT) + Inspection (DAR components) auto-locked labour lines remain.
- No manual add of labour/parts in the worksheet now — authoring is the DAR grid. Flat fee (Part 3) unchanged.
Note: DAR Excel export still maps first ~19 grid rows to template rows 34-52 (repair_recommendation shows the verb).

## DAR export — Barrel/Gland/Piston/Bolts detail wired (this session)
exportDarTemplate now fills all six sheets:
- Barrel: header + Bore(K11)/ID Len(K12), Overall Sizing standard C99, 13 pts x=C101..C113 y=E101..E113;
  Barrel Eye condition A116 / effect A118 / recommendation A120, eye standard C122, 4 pts x=C124..C127 y=E124..E127.
- Gland: header + status K58 Sizing / K59 Oil Port / K60 Collar; comment appended at I61.
- Piston: hours H13 + K57 Sizing / K58 Thread Condition; comment I60 (header cells are formulas, left intact).
- Bolts: header + K51 Gland Bolts / K52 Snap Ring / K53 Retainer Bolts / K54 Retainer; comment I55.
- Damage-summary export capped at template rows 34-52 (19 lines).

## VERIFICATION PASS (this session)
Export (ran the real fill engine in Node against the embedded template):
- All mapped cells landed correctly — Summary damage rows, Barrel sizing X/Y + eye texts,
  Gland/Piston/Bolts statuses, hours.
- All 19 drawing/media files BYTE-IDENTICAL template vs output (drawings preserved); only the
  6 worksheet XMLs changed. Media 4=4.
Costing logic review:
- BUG FIXED: loadWoBundle now calls refreshWoTotals(id) after syncCostingFromDar + syncLockedLabour,
  so Cost/Sell/Margin totals are correct on first open (previously stale until an edit).
- Verified: hours summed per labour item; overrides (hrs_overridden/qty_overridden) survive re-sync;
  flat-rate parts excluded from sell but in cost; locked Disassembly/Inspection separate from DAR labour.
Static: node --check clean; all inline handlers resolve; key functions defined once; num() coerces blanks.

## DAR component photos (this session)
RUN sql/17_dar_photos.sql.
- New table dar_photos(dar_id, component, area, sort_order, data_url base64).
- Capture: DAR modal, each component card has photo uploader(s), up to 4 each, thumbnails + remove.
  Areas: Rod(main), Barrel(main + eye = Barrel Eye), Gland(main), Piston(main), Bolts(main).
- Export: fillTemplateSurgical extended with an `images` param -> injects media + drawing rels +
  twoCellAnchor <xdr:pic> (adds jpeg content-type). Photos placed 2x2 in each sheet's picture region:
  Rod r24-60, Barrel main r25-42, Barrel eye r48-64, Gland r26-56, Piston r26-54, Bolts r24-49 (cols A-H/G).
- Verified in Node: correct image counts per sheet, original technical drawings byte-identical, calcChain
  cleaned (no corruption), openpyxl loads OK. Photo positions are approximate — nudge in Excel if needed.

## COSTING WORKSHEET — finalized (seed-once, amendable, two exports)
RUN sql/18_quote_seeded.sql. New asset cw-template.js (embeds FORMS/COSTING WORKSHEET.xlsx); loaded in index.html.
- Seed-once: DAR seeds the worksheet the first time it opens (work_orders.quote_seeded). After that it is
  independently amendable (negotiation). seedCostingFromDar is ADDITIVE (never deletes/overwrites).
  "Re-sync from DAR" button pulls only NEW items, keeping amendments.
- Disassembly + Inspection stay auto-captured & locked (syncLockedLabour, always refreshed).
- 3 parts each add + delete + edit: Part 1 Labour (category dropdown excl Disassembly/Inspection + desc + hrs),
  Part 2 Parts (inventory + qty + flat), Part 3 Flat fees. Remove buttons on non-locked lines.
- Two downloadable Excel files (buttons on the worksheet):
  1) Costing Worksheet (template fill of COSTING WORKSHEET.xlsx) — sell-side negotiation doc.
     Cells: B8 quote no, F8 customer, B9 quote date, B10 valid until, F10 RFQ/PO, B11 WO, F11 model,
     B12 component, F12 serial, B13 currency. Labour A/C/E/F/G rows 17-27, Parts A/B/E/F/G rows 32-37
     (charged only), Flat A/G rows 42-44. Subtotals/totals G28/G38/G45/G47/G48/G49 as literals.
     Caps: 11 labour / 6 parts / 3 fees (warns on overflow).
  2) Actual vs Estimate (ExcelJS) — labour & parts est-vs-actual cost variance + summary
     (est cost, actual cost, variance %, quoted sell, estimated & realized margin). Actuals from
     actuals_labour / actuals_parts.
- Verified in Node: template cells land, totals literal, calcChain cleaned (no corruption), loads OK.

## OVERVIEW tab + Repair Process Phase 1
- WO detail tab "DAR" renamed OVERVIEW (Job/Customer + Milestones; dead findings removed). "Open DAR"
  button on the WO header and in Overview -> launches the formal DAR modal. Default WO tab = Overview.
- New stage FINAL INSPECTION added after Packing & Dispatch, before Invoicing.
- Repair Process Phase 1 (RUN sql/19_job_card_workers.sql):
  - Multi-worker job card modal (openJobCard): add/remove workers (name + hours), total hours x section
    rate (from Settings labour item actual_rate) = cost. Notes, QC sign-off, date in/out.
  - Sequence lock: a stage cannot be Started/Done until the previous stage is Done or N/A
    (stageComplete/prevStageComplete). Receiving=WO exists; Disassembly=DAT complete; Inspection=DAR
    complete; production stages=job card Done/NA. N/A allowed anytime. Locked stages show a LOCKED badge.
  - Queue: "Open card" + Done (locked-aware) + N/A. Confirmed: actual cost = stage cards.
- NEXT (Phase 2): wire job_cards -> Actual labour in the Actual-vs-Estimate variance report (map stage ->
  labour category); parts-issue step -> Actual parts + inventory decrement. Then Phase 3 stage-form exports.

## Repair Process Phase 2 — actuals wiring (RUN sql/20_actuals_parts_inv.sql)
- currentWO bundle now loads job_cards (currentWO.jobCards).
- ACTUAL LABOUR = the Repair Process stage cards (stage -> category, hours, cost). computeLabourVariance
  and both variance exports (costing-tab exportVarianceReport + actuals-tab exportVarianceToExcel) now use
  job_cards for actual labour. Estimate labour cost uses cost_amount (actual-rate cost) for a like-for-like
  cost variance.
- ACTUAL PARTS = a parts-issue step in the Actuals tab: pick an inventory item + qty -> records actuals_parts
  (actual_cost = qty x carrying cost) and DECREMENTS inventory. Remove returns stock. actuals_parts gains
  inventory_item_id. computePartsVariance estimate cost now = qty x unit_cost (cost basis).
- Actuals & Variance tab no longer gated to Invoiced — shows live during repair (labour from cards, parts
  from issues). Manual actual-labour entry removed (superseded by stage cards).
- NEXT (Phase 3): per-stage Excel form exports (Chroming..Packing & Dispatch, Final Inspection -> Hydraulic
  Test Report); then Phase 4 gates + invoicing/auto-complete.

## Repair Process Phase 3 — per-stage form exports (no SQL; new asset stage-forms.js, loaded in index.html)
- stage-forms.js embeds the FORMS templates keyed by stage: Chroming/Honing/Polishing/Welding/Machining/
  Line Boring/Assembly/Painting/Packing & Dispatch (identical common layout) + Final Inspection = F-PRO-022
  Hydraulic Test Report.
- exportStageForm(woId,stage): surgical template-fill.
  - Common form map: B9 customer, F9 component, B10 WO, F10 part no, B11 customer PO, F11 machine type,
    B12 arrival, F12 serial, B13 report date, F13 total hours, B14 date in, E14 date out, H15 technicians
    (worker names), A19 work performed (notes), A50 checked by (filled_by), E50 verified by (qc_signoff).
    Title (A6) and parts/consumables table left as-is for manual completion.
  - HTR header: E5 customer, E6 ref, E7 WO, E8 component, E9 model, E10 serial, R5 date tested. Test grid manual.
- "Export form" button on the job-card modal (shown only for stages that have a form). Verified in Node:
  values land by label, titles preserved, media/drawings byte-identical.
- NEXT (Phase 4): gates (PO->SO before parts, docs before invoice, invoice before release) + invoicing/auto-complete.

## Repair Process Phase 4 — control gates + invoicing/release (sql/21 safe no-op; delivery_date already exists)
- Gate 2 (parts): submitAddActualParts blocked unless quote_status='Approved' AND customer po_number present
  — parts only issued after approved quote + customer PO.
- Gate 3 (invoice): markInvoicedModal blocked unless repairComplete() — every production stage
  (Chroming..Final Inspection) is Done or N/A. Mark Invoiced sets wo_status=COMPLETED (auto-moves to Completed).
- Gate 3b (release): markDeliveredModal sets delivery_date, only available when wo_status=COMPLETED (invoiced).
  "Mark Delivered" button on the WO header appears after invoicing until a delivery date is set.
- Repair Process phases 1-4 complete: cards+sequence-lock, actuals wiring, stage-form exports, gates.

## Packing Slip + Delivery Docket (RUN sql/22_dispatch.sql)
- New dispatch table (one per WO): packing_slip_no, packing_date, packed_by, delivery_docket_no,
  dispatch_date, delivery_address, released_by, received_by, delivery_method, vehicle_plate, driver_name,
  remarks, items jsonb [{part_no,description,qty,remarks}].
- Repair Process ▸ Packing & Dispatch stage row -> "Packing/Docket" button opens the dispatch modal:
  items (add/remove, prefilled from WO), packing/dispatch numbers+dates, packed/released/received by,
  delivery method (Delivered by Akaliko | Picked up by customer). Pickup reveals vehicle plate + driver.
- Two ExcelJS documents:
  1) Packing Slip — mandatory: slip no, date, customer, WO, items (desc+qty), packed by.
  2) Delivery Docket — mandatory: docket no, date, customer, WO, items, Released by + Received by
     (validated); if pickup, Vehicle plate no. + Driver name (validated). Signature lines for both parties;
     shows invoice no.

## Overview = Job Dossier (no new SQL; loadWoBundle now also loads crf/dar/dat/photos)
The WO Overview tab now shows, stacked:
1. Job / Customer (editable).
2. Milestones (below Job/Customer) incl. invoice + delivery dates + Open DAR.
3. Process Timeline — every step CRF -> Disassembly -> Inspection -> each repair stage -> Invoicing ->
   Delivered, with Date Started / Date Finished and detail (hours/cost/status/invoice no).
4. Repair Job Cards — stage · workers · hrs · cost · QC · status, each opens its card.
5. Documents & Attachments — all uploaded docs (view/download) + DAR photo thumbnails (component/eye).
6. DAR subprocess — Damage Summary + Component Inspections (Summary/Rod/Barrel/Gland/Piston/Bolts) with
   inspection/remedy and a 'detail' badge.
7. DAT subprocess — disassembly checklist lines.

## CRF form (Core Receiving Form) — printable + fillable
- New FORMS/CRF.xlsx — a proper printable Core Receiving Form (company header, CRF no/date/time,
  customer/contact, core/component/model/serial/qty, accessories, condition on arrival, photos box,
  Received-by/Verified-by sign-off). Part of the forms library (blank, printable).
- Embedded as crf-template.js (loaded in index.html). In-app "Print CRF" button on the Receiving list
  (each CRF row) -> exportCrf() fills the template from the crf record (surgical fill).
- Fill engine hardened: sheet-name/rels lookups are now attribute-order-independent, so openpyxl-generated
  templates (like the CRF) fill correctly. Verified: CRF values land; stage/DAR fills unaffected.

## Users & Access + go-live (team test)
- Settings ▸ Users & Access (Admin): list all profiles, set Role + Active per user. loadProfiles (Admin only).
- Deactivated users (is_active=false) are signed out and blocked at login (boot check).
- First user to log in becomes Admin automatically; others default to Workshop Assistant, then Admin assigns role.
- deploy/ folder = clean runtime bundle (index.html, styles.css, wip-app.js + 6 template assets) for static hosting (Netlify Drop / Cloudflare Pages / Vercel).
- Go-live: run all SQL incl. 99 reset; Supabase Auth disable public signups + auto-confirm users; deploy;
  Admin logs in first + sets master data; create team logins in Supabase; assign roles in Users & Access.

## Multi-role per user (RUN sql/23_multi_role.sql; then re-deploy + hard refresh)
- profiles.roles text[] added (seeded from single role). A user gets the permissions of ALL their roles.
- Helpers: _roleSet(), isAdminUser(), userRoles() (honours Admin "preview as"), effectiveRole()=primary,
  hasRole(...any). All permission checks + isGatekeeper now use hasRole/userRoles.
- Settings ▸ Users & Access: Role column is now checkboxes (tick all that apply). toggleUserRole keeps
  profiles.role = roles[0] for back-compat. Header shows joined roles.

## View-only role (re-deploy + hard refresh; no SQL)
- New role 'Viewer' (ROLES). isViewer() = user's roles are exactly {Viewer}.
- A Viewer can navigate/see everything and export/print, but cannot edit: isViewer() guard added to setStage,
  updateWoFieldDb, all DAR writes (header/summary/rec/partpick/add/delete/component/complete/photos),
  DAT writes (header/line/complete), saveDispatch, and the Rod/Barrel/checklist detail saves. Role-gated
  actions (quote/settings/inventory/actuals/create WO+CRF) already exclude Viewer via canX().
- Assign in Settings ▸ Users & Access (tick only 'Viewer'). Adding any other role makes them an editor.

## Inventory bulk upload (Warehouse Manager) — re-deploy + hard refresh; no SQL
- Inventory is its own left-nav page (Setup ▸ Inventory); Warehouse Manager already has full edit rights
  (canManageInventory = Admin + Warehouse Manager). Not locked inside Admin-only Settings.
- New on the Inventory page: "Download upload template" (ExcelJS) + "Import from Excel/CSV".
  importInventory() reads .xlsx (ExcelJS) or .csv, detects columns (SKU/Description/UoM/Qty/Unit Cost),
  upserts by SKU (existing SKU -> update qty & cost; new -> insert). Gated to canManageInventory.
- FORMS/Inventory_Upload_Template.xlsx = printable/fillable template (SKU, Description, UoM, Qty on Hand, Unit Cost).

## Customers page + carrying-cost label (re-deploy + hard refresh; no SQL)
- Customers moved out of Admin-only Settings to its own left-nav page (Setup ▸ Customers).
  canManageCustomers = Admin, Warehouse Manager, Storeman/Receiving, Workshop Assistant (they can add/edit/remove).
  Customer write functions now gated by canManageCustomers (was Admin-only). Removed Customers tab from Settings.
- Inventory cost relabelled "Carrying Cost" on the page + upload template header ("Carrying Cost (PGK)").
  importInventory matches carrying/unit cost/cost. FORMS/Inventory_Upload_Template.xlsx regenerated.

## Richer customer master (RUN sql/25_customer_fields.sql; re-deploy + hard refresh)
- customers gains: account_no, tin (Tax ID), payment_terms, address, notes (plus existing name/contact/phone/email).
- Customers page now: table (Name/Account/Contact/Phone/Email/Address) + "+ New customer" / Edit -> a full
  customer modal (openCustomerModal/saveCustomerModal) with all fields.
- Import maps: Name, Account No, Contact Person, Phone, Email, TIN, Payment Terms, Address, Notes (match by Name).
  Template + FORMS/Customer_Upload_Template.xlsx updated.
- Delivery Docket delivery-address now prefills from the matched customer's address.

## Repair-process editing role-locked (re-deploy + hard refresh; no SQL)
- New perms (viewing stays open to all; editing limited to roles):
  canEditWO   = Admin, Workshop Mgr, Asst Workshop Mgr, Workshop Assistant, Storeman/Receiving
  canEditDat  = + Production Technician, Quality & Inspection (Workshop Assistant too)
  canEditDar  = Admin, Workshop Mgr, Asst Workshop Mgr, Quality & Inspection
  canEditStage= Admin, Workshop Mgr, Asst Workshop Mgr, Production Technician, Quality & Inspection
  canEditDispatch = Admin, Warehouse Mgr, Warehouse-Dispatch, Storeman/Receiving, Workshop Mgr
- Replaced the isViewer write-guards on updateWoFieldDb, setStage, DAT writes, all DAR writes + 3 detail
  saves, saveDispatch with the role checks (these also exclude Viewer + any unlisted role).
- UI: Repair queue Done/N/A disabled for non stage-editors; job-card modal buttons disabled + note for
  non-editors; dispatch modal Save disabled + note (print still allowed). Receiving/CRF, parts-issue,
  invoicing were already role-gated.

## Repair Permissions matrix extended to full workflow (re-deploy + refresh; no SQL)
- Added 3 more configurable areas to Settings ▸ Repair Permissions: Receiving/CRF (crf),
  Parts issue/actuals (parts), Invoicing (invoice). Matrix now covers 8 areas end-to-end:
  crf, wo, dat, dar, stage, dispatch, parts, invoice.
- canCreateCrf / canEnterActualParts / canMarkInvoiced now read from repairPerms() instead of
  hardcoded lists (Admin still always allowed; Viewer always read-only). Defaults preserved.

## Self-service change password (re-deploy + refresh; no SQL)
- Topbar "Change password" button (all signed-in users) → changePassword() modal: new + confirm,
  min 8 chars, calls sb.auth.updateUser({password}). No email/SMTP needed.
- Locked-out (forgot) users: Admin resets in Supabase ▸ Authentication ▸ Users ▸ (user) ▸ set/send
  recovery, OR set up Supabase email for a login "Forgot password?" flow (not yet built).

## Quote (Costing Worksheet) folded into Admin matrix (re-deploy + refresh; no SQL)
- Two new matrix columns: "Costing Worksheet (build)" -> canBuildQuote (labour/parts/materials/other
  charges add/edit/remove, currency, revise, re-sync) and "Quote approve/reject" -> canApproveReject.
- Both read from repairPerms() (Admin always allowed; Viewer read-only). Defaults preserved
  (build: Workshop Mgr, Asst Workshop Mgr; approve: Operations Director). Quote still only editable
  while Draft/Rejected regardless of role.

## CRF is now editable (fix typos) with Admin unlock (RUN SQL 26 + re-deploy + refresh)
- Added Edit CRF modal (editCrfModal/submitEditCrf) + Edit button in Receiving list.
- canEditCrf(c): Admin always; matrix crf roles (e.g. Warehouse Manager) may edit while status != Converted;
  once Converted the CRF is locked until an Admin sets edit_unlocked (Unlock button on converted rows).
- toggleCrfUnlock(id,on) Admin-only; converted rows show Unlock/Lock + an "unlocked" badge.
- Editing a converted CRF fixes the CRF record/printout only; correct Work Order fields separately (canEditWO).
- DB: sql/26_crf_unlock.sql adds crf.edit_unlocked boolean default false — MUST be run in Supabase.

## Fix: cannot untick Workshop Assistant for Viewer-only users (RUN SQL 27; no app change)
- Root cause: profiles.role CHECK constraint (ck_profile_role) omitted 'Viewer', so setting a user's
  primary role to Viewer was rejected -> untick reverted. sql/27 rebuilds the constraint to include
  'Viewer' and allow NULL, and sets Paul & Robert to Viewer-only.

## Step 29 — Security spine part 2 (RUN sql/29 after sql/28; no app change)
- Closes the 18 tables sql/28 left open. Writes now gated at the DB to the Admin matrix:
  * app_settings (the matrix itself) + labour_items -> Admin-only write; view open.
  * inventory_items/actuals_parts -> 'parts'; flat_rates -> 'quote'; crf_photos -> 'crf';
    dat* -> 'dat'; dar*/dar_photos -> 'dar'; job_cards/actuals_labour -> 'stage'; dispatch -> 'dispatch'.
  * customers -> Admin/Warehouse Mgr/Storeman/Workshop Assistant add+edit; delete Admin-only.
  * documents -> any active user attach/void; delete Admin-only.
- app_perm() hardened against corrupt matrix JSON (falls back to defaults).
- Audit log extended: setting_change (incl. matrix), inventory price_change, labour rate_change.
- Rollback: sql/29_rollback.sql. Verified: dollar-quotes balanced, DO/function blocks balanced,
  all referenced columns exist (inventory unit_cost/sku/id; labour sell_rate/actual_rate).

---

## Update — 21 July 2026 (audit round)

**New/changed form mappings** (all fills are surgical — templates keep their letterhead, borders and drawings):

- **PACKING SLIP.xlsx / DELIVERY DOCKET.xlsx** are now the live print templates (embedded in `packing-dispatch-templates.js`, both sheets named `LINE BORING`). Header cells B8–B11 / E8–E11 (numbers, dates, customer, contact, phone, delivery address — newlines flattened to one line). Items: PS rows 14–26, DD rows 19–31 (A = Qty Ordered, B = Qty Delivered, C = Part No, D = Description+remarks; 13 rows, overflow warns). Signatures: PS packed-by at A29; DD released/received at A34/D34 (names one row BELOW the label, matching the stage forms). DD transport: B14 method, B15 rego, B16 driver.
- **Stage job-card forms** (CHROMING etc.): B16/E16 = Time In/Out; A19 block = Work performed / findings; consumables table rows 26–48 (A code, C description, H qty, I ref — MIV rows marked "(WO)", stage-tagged non-stock rows print only on their own stage form).
- **DAR.xlsx (embedded)**: Summary column A row labels are now WRITTEN BY THE APP (rows 34–52) so lines can never misalign with pre-printed names; unused rows blanked; >19 lines warns. A28 block = narrative Damage Summary. Bolts sheet labels replaced in the template itself: Socket Bolts / Cushion Sleeve / Seal Kit / Bleeder (K61–K64 in item order; extra checklist items print into Others/Comments). Rod: 12th sizing point at row 119; Standard Size prints as "X / Y". Gland: ID LENGTH label+value written at I12/K12. Rod/Barrel extra measurements print inside the Inspection text (A18) — the form has no spare cells.
- **F-PRO-022 Hydraulic Test Report**: E12 testing pressure, I25 holding time, N25 result, D44 comment — from the Hydraulic Test stage card.
