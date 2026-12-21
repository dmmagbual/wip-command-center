# Hardening Roadmap — P1 → P3 (sequenced, with exit criteria)

P0 (security spine, authoritative totals, audit log, HTTP headers, error
surfacing on critical writes) is **done** — see SECURITY.md. The items below are
larger refactors that must be verified against the live Supabase project before
they can be trusted, so they are staged rather than shipped blind.

## P1 — reliability (next)

### 1. Photos → Supabase Storage
- **Why:** photos are base64 `data_url` rows in Postgres (crf_photos, dar_photos,
  documents). This bloats the DB and slows every `select *`.
- **Plan:** create a private `wip-photos` bucket; upload via `storage.from().upload`;
  store the path + a signed-URL getter; migrate existing rows in a batch script;
  keep `data_url` as fallback until migration verified.
- **Exit:** new uploads land in Storage; existing images still render; DB row size
  drops; no base64 in new inserts.

### 2. Transactional RPCs for multi-step operations
- **Why:** convert CRF→WO, seed costing, revise quote, mark invoiced are several
  separate REST calls — a dropped connection can half-write.
- **Plan:** move each into a `SECURITY DEFINER` Postgres function that does all
  steps in one transaction, permission-checked inside; client calls `sb.rpc()`.
- **Exit:** each flow is atomic; partial states impossible; permission checks live
  server-side.

### 3. Full error-surfacing pass
- **Why:** P0 wrapped the critical writers; ~120 other `await sb.from()` calls
  still swallow errors.
- **Plan:** route all writes through one `dbWrite()` helper that toasts on error.
- **Exit:** no write can fail silently.

### 4. Optimistic concurrency
- **Why:** two workshop users editing the same job card / DAR = silent last-write-wins.
- **Plan:** add `version int` (or compare `updated_at`) on job_cards + dar; reject
  stale writes with a "reload — someone else changed this" message.

## P2 — maintainability

### 5. Consolidate schema
- Collapse migrations 01–28 into one idempotent baseline (keep history in `/legacy`),
  so column/constraint drift (the Viewer-role bug) stops recurring.

### 6. Split `wip-app.js` + auto-escaping renderer
- **Why:** one 3,300-line file, 215 inline handlers, hand-built `innerHTML` = stored
  XSS risk (customer names, notes flow into HTML).
- **Plan:** esbuild bundle; modules (auth, quote, dar/dat, dispatch, settings);
  route rendering through a helper that escapes by default (or adopt lit-html).
- **Exit:** a malicious customer name / note cannot execute script.

### 7. CRF ↔ WO linking
- Replace the copy-on-convert with a link (or a one-click "push corrected
  Customer/Model/Serial to the linked WO").

### 8. Tests
- Unit tests for costing math (labour/parts/GST/margin) and permission helpers;
  a smoke test for the gate flow.

## P3 — polish
- Mobile/tablet pass for the workshop floor (bigger touch targets, fewer wide
  tables); status by icon+text, not colour alone.
- Subresource Integrity hashes on the CDN `<script>` tags.
- Separate **test** vs **prod** Supabase projects; move URL/key to a config file.
- Forgot-password flow (needs Supabase email/SMTP).

## Suggested execution order
P1.3 → P1.1 → P1.2 → P1.4 → P2.6 → P2.5 → P2.7 → P2.8 → P3.
(Error surfacing first — it makes everything after it debuggable.)
