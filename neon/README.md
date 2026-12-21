# Neon database setup

Run in the Neon SQL Editor, in order: `A.sql` → `B.sql` → `C.sql` → `D.sql` → `E.sql` → `F.sql`, then `../sql/99_reset_example_data.sql` to clear the sample rows the migrations seed. Check with `verify.sql`.

- A–D are migrations 01–53 from `sql/`, unchanged except: the profile link to Supabase's `auth.users` is removed (04), and the Supabase storage bucket block is removed (46).
- Skipped on purpose: `28_rollback`, `29_rollback`, `31_beta_all_access` (beta mode), `32_remove_wo_…` (one-off cleanup), `99_reset_example_data`.
- E is Neon-only: new sign-ups start inactive, "any signed-in user" rules require an active profile, and grants go to signed-in users only.

Neon already provides `auth.uid()` (uuid) and the `authenticated` role, so the policies from `sql/` run as written.
- F locks `inv_counters` (voucher numbering) so only the numbering functions can change it.

From your PC: `.\tools\neon.ps1 neon\A.sql neon\B.sql …` (needs `npx neonctl auth` once). The connection string is fetched on the fly and never printed.

## RRSC Phase 1 (after A to F)

`.\tools\neon.ps1 sql\54_workshops_billing_entities.sql sql\55_identity.sql sql\56_work_type_destination_owner.sql sql\57_fix_complete_to_stock_rounding.sql sql\58_fix_wo_guard_missing_columns.sql`

New tables get their grants inside each file, so no change to E is needed.

Then `sql\59_erp_history.sql`. After each run: Neon console ▸ Data API ▸ **Refresh schema cache**.
