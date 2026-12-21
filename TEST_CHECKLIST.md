# WIP Command Center — Post-publish smoke test

Run this after EVERY publish. ~20 minutes with two people. Anything that fails,
stop and report before letting the team back in.

**Before you start:** confirm Supabase migrations are current — `sql/47` through
`sql/52` must all have been run (each is safe to re-run). Then publish `deploy/`
and hard-refresh (check the version tag in the URL matches the release note).

## 1 — Sign-in and roles (2 min)

- [ ] Log in as Admin; Settings shows tabs: Company Profile, Labour Items, DAR Measurements, Repair Permissions, Users & Access, Customers, Suppliers. **No Flat Rates tab.**
- [ ] Log in as a Viewer (or Preview as): everything read-only.

## 2 — DAR (5 min, use a test WO)

- [ ] Open a DAR. Summary shows **Sub Component | Component** columns; seeded rows grouped (Rod eye under Rod etc.).
- [ ] Change RE-USE → REPLACE on a line: only that row updates — **no flicker**, no jump to the first tab.
- [ ] REPLACE part number: type to search (SKU or description). Nonsense text → "no match" toast, nothing saved.
- [ ] PART RECEIVED is a YES/NO dropdown; picking a part does NOT fill it.
- [ ] Qty: type a negative → blocked.
- [ ] Repair hrs + **Cons. est** (cost + note) appear only on labour-recommendation lines. Enter a consumables cost; footer flashes **Saved ✓**.
- [ ] Edit a Summary line, then click a component tab: the findings panel shows the fresh data (one quick rebuild is expected).
- [ ] Rod detail: 12 sizing lines, Standard Size has X and Y cells, **Additional measurements** card accepts a new row and survives Save + reopen.
- [ ] Gland page has ID Length (mm) below Gland ID. Bolts checklist reads Socket Bolts, Cushion Sleeve, Seal Kit, Bleeder.
- [ ] Component Info has the **Damage Summary & Repair Recommendation** narrative box.
- [ ] Mark Complete → header shows COMPLETED — LOCKED, all inputs dead, add/delete gone. Try editing via a second browser/user: also locked (DB-enforced).
- [ ] Edit (unlock) → editable again; Done editing — re-lock → locked. Both appear in the audit log.
- [ ] Export DAR: row labels in column A match the app lines (add a line first to prove alignment); Bolts sheet shows the new four labels; narrative prints in the Damage Summary block; 12th rod point prints.

## 3 — Costing Worksheet (3 min)

- [ ] Itemised: labour rows have a **Flat** tick. Tick one: quoted amount drops by that line's sell, production cost unchanged.
- [ ] Custom category (name + amount) adds with no cost estimate and the warning toast.
- [ ] Resync from DAR after entering consumables estimates: a **CONS-EST / Consumables (estimate — from DAR)** flat-rate parts line appears — in cost, not in the quote.
- [ ] Part 3 add-fee row is Description + Amount only (no register dropdown).
- [ ] Manual method: Labour/Services has **Qty | Unit price | Amount**; editing Qty or Unit price recalculates Amount; totals update.

## 4 — Job cards (4 min)

- [ ] Any stage card: Time in / Time out save and reload correctly.
- [ ] Notes label reads **Work performed / findings**.
- [ ] Consumables card: MIV items show tagged [whole WO]; add a non-stock item (desc/qty/cost) → appears with stage tag, and shows in the WO's Actuals as cost. Delete it → confirm prompt, and the delete is in the audit log.
- [ ] Export a stage form: time in/out land beside the Date row; consumables table filled; only THIS stage's non-stock lines print; MIV rows marked (WO).
- [ ] **Hydraulic Test** card exists after Assembly: pressure / holding time / PASS-FAIL fields save; the F-PRO-022 export carries them. A job that ignores Hydraulic Test can still reach Painting and Invoicing.

## 5 — Packing & Dispatch (3 min)

- [ ] From the Packing stage: modal titled **Packing**; items have Qty Ordered / Qty Delivered; delivery address is a 2-line box.
- [ ] Packing Slip prints on the letterhead form: numbers, customer/contact/phone, both qty columns, packed-by name below the label.
- [ ] From Pending Delivery: modal titled **DISPATCH — Delivery Docket**. Docket locked until invoiced (Gate 3).
- [ ] After invoicing: docket prints on the letterhead form (transport details for pickups), job goes DISPATCHED.
- [ ] **PROOF OF DELIVERY** attaches a file and lists it on reopen.

## 6 — DAT (1 min)

- [ ] Component names editable, rows removable, **+ Add component** appends without rebuild.

## 7 — Money formatting spot-check (1 min)

- [ ] Any money field shows `PGK 1,234.56`; typing `60,000` saves as 60000 (not 60).

## 8 — Regression canaries (2 min)

- [ ] Create WO from Job Order Record still works.
- [ ] Inventory Issue (MIV) still decrements stock and appears in Actuals.
- [ ] OD approval flow unchanged.
- [ ] WIP Register export opens clean in Excel.

---
Last updated: 2026-07-21 (covers sql/47–52 feature set).
