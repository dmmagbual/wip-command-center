# WIP Command Center — Security & Hardening

## What P0 changed (delivered)

Before, every database policy was `using(true)` — all role rules lived in the
browser and could be bypassed by anyone who could log in. P0 moves enforcement
into the database.

1. **Real role enforcement (`sql/28_security_spine.sql`).** DB functions read the
   caller's roles and the Admin permission matrix, and enforce them with triggers
   and policies:
   - **profiles** — no user can promote themselves or reactivate their own
     account; only Admin can change roles / active status.
   - **work_orders** — money, quote status, approval, invoicing, dispatch and
     stage columns are guarded per the matrix (Admin always allowed).
   - **quote line items / approvals / revisions** — viewing open to all; adding
     or editing requires the `quote` / `approve` permission.
   - **CRF** — create requires `crf`; a converted CRF is locked until an Admin
     unlocks it; only Admin can toggle the lock.
2. **Authoritative totals.** Quote subtotals/GST/grand total/cost/margin are
   recomputed by a DB trigger whenever a line changes — the browser can no longer
   store a wrong total.
3. **Append-only audit log (`audit_log`).** Records who changed a price, quote
   status, invoice, roles, or CRF lock, and when. Readable by Admin only.
4. **HTTP hardening (`deploy/_headers`).** Clickjacking (`frame-ancestors`),
   MIME-sniffing, referrer leakage, and a Content-Security-Policy.

## Apply order (do this once)

1. Supabase ▸ SQL Editor ▸ run **`sql/28_security_spine.sql`**.
2. Re-drag the **`deploy`** folder to Netlify (ships the updated `wip-app.js` +
   `_headers`).
3. Hard-refresh (Ctrl+F5).

> Earlier pending migrations, if not yet run: `23, 24, 25, 26, 27`. Run them
> first, in order, then `28`.

## Test plan (before trusting it)

Log in as a **Viewer** (e.g. Paul) and confirm you **cannot**:
- change a quote price / add a labour or parts line,
- submit / approve / reject a quote,
- mark a WO invoiced,
- edit your own roles or reactivate a disabled account.

Then log in as **Admin** and confirm you still can do all of the above, and that
a normal quote build → approve → invoice → dispatch flow works end to end. Also
export a Costing Worksheet and a Delivery Docket (confirms the CSP header didn't
block the Excel/zip libraries).

## Rollback (if it locks people out)

- Database: run **`sql/28_rollback.sql`**.
- Headers: delete `deploy/_headers` and re-publish (or just re-publish the prior
  build).

## Roadmap still open (P1–P3) — see ROADMAP_HARDENING.md
Photos → Supabase Storage; transactional RPCs; module split + auto-escaping
renderer (XSS); CRF↔WO linking; automated tests; mobile/tablet pass.
