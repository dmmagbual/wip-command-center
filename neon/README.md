# Neon database setup

Run in the Neon SQL Editor, in order: `A.sql` → `B.sql` → `C.sql` → `D.sql` → `E.sql`.

- A–D are migrations 01–53 from `sql/`, unchanged except: the profile link to Supabase's `auth.users` is removed (04), and the Supabase storage bucket block is removed (46).
- Skipped on purpose: `28_rollback`, `29_rollback`, `31_beta_all_access` (beta mode), `32_remove_wo_…` (one-off cleanup), `99_reset_example_data`.
- E is Neon-only: new sign-ups start inactive, "any signed-in user" rules require an active profile, and grants go to signed-in users only.

Neon already provides `auth.uid()` (uuid) and the `authenticated` role, so the policies from `sql/` run as written.
