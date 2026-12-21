# WIP Command Center — Build Setup Guide

Stack we agreed on: **HTML/JavaScript front end + Supabase back end** (PostgreSQL database + built-in login).
Approach: one small step at a time, at your pace. You learn real SQL and JavaScript as we go.

---

## Progress checklist

- [x] **Phase 1 — Supabase account + project** ✅
- [x] Phase 2 — Create your first table and see it appear ✅
- [x] Phase 3 — Get a real login working ✅ (login.html + work_orders table + read policy)
- [x] Phase 4 — WIP Register reads real work orders from the database ✅
- [ ] Housekeeping — turn OFF public sign-ups (Authentication settings) so only you can add users
- [x] Phase 5 — Add / edit a work order ✅
- [x] Phase 6 — Quote Builder saving real data ✅ (DAR, labour, flat fees, parts, GST, two-tier approval, revisions)
- [x] Phase 7 — Control gates + roles (first pass) ✅ — role checks live in the UI; **RLS itself is still wide-open at the database level, see security note below**
- [ ] Install VS Code (when we start editing code files — a little later)

### What "done" means for Phases 4–7 (July 2026 rebuild)

Two new files carry all of this:
- **`sql/04_quote_builder_and_roles.sql`** — run this once in Supabase SQL Editor. Creates `profiles`, `app_settings`, `labour_items`, `inventory_items`, `dar_findings`, `quote_labour_lines`, `quote_flat_fees`, `quote_parts_lines`, `quote_approvals`, `quote_revisions`, `documents`, `actuals_labour`, `actuals_parts`, and adds the quote-workflow columns to `work_orders`.
- **`sql/05_seed_settings_and_labour_items.sql`** — run this second. Seeds your 11 labour categories, rates, and company defaults (GST 10%, parts markup 20%, quote validity 30 days). Safe to re-run.
- **`wip-app.js`** — the real application logic (Dashboard, Register, Work Order detail with DAR/Quote/Documents/History/Actuals tabs, Settings, Inventory, Excel exports). `login.html` now loads this after you sign in.

**⚠️ Security note (carried over from `04`'s own comment):** every RLS policy in `04` is currently wide-open to any signed-in user — the same pattern `03` already used. Who-can-do-what is enforced in the app's UI (`wip-app.js`'s `can...()` functions), not yet at the database level. That's fine to run in parallel with the old Excel tracker, but before this becomes the *only* record, RLS should be tightened per role. Flagging this now so it doesn't get lost — no hiding bad news.

**Verified before handoff:** ran a full mock-database test (login → dashboard → create WO → DAR finding → labour/parts/flat-fee math → GST → submit → reject → resubmit → approve & lock → reopen & revision → mandatory-reason document void → actuals entry → styled Excel export) against the actual `wip-app.js` code. 37/37 checks passed. This wasn't run against your live Supabase project (no network access from this environment) — that first real test happens when you log in after running the two SQL files.

---

## Phase 1 — Create your Supabase account + project

Supabase is a free service that gives us a real database, a built-in login system, and an automatic API — so you skip the hardest plumbing and still learn the real skills.

**Step 1 — Sign up**
1. Go to **https://supabase.com**
2. Click **Start your project** (top right).
3. Sign up with **email** or your **GitHub** account (either is fine). It's free — no credit card needed.

**Step 2 — Create a new project**
1. If asked, create an **Organization** (any name, e.g. "Akaliko").
2. Click **New project**.
3. Fill in:
   - **Name:** `wip-command-center`
   - **Database Password:** click **Generate a password**, then **COPY IT AND SAVE IT** somewhere safe (a note or password manager). This is the master database password — you'll rarely need it, but you must not lose it.
   - **Region:** choose the closest — **Southeast Asia (Singapore)** or **Australia (Sydney)** are best for PNG.
4. Click **Create new project** and wait ~2 minutes while it sets up.

**Step 3 — Tell Danilo's assistant when done**
Once the project dashboard is open, come back and say **"project is ready."**
Next we'll open the **SQL Editor** and create your very first table together — you'll watch it appear in real time.

---

### Notes
- Cost: everything in these early phases is on Supabase's **free tier** — zero cost.
- You never share your database password or keys in chat. When we need a *public* key later, I'll show you exactly which one is safe to use.
