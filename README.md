# WIP Command Center

Workshop work-in-progress system for Akaliko PNG Limited: CRF receiving, quotes, job cards, repair stages, inventory, GRN/MIV, packing and dispatch.

- Front end: static HTML/JS in `deploy/`, hosted on Netlify (`netlify.toml` publishes `deploy/`).
- Back end: Supabase (Postgres, Row Level Security, Auth). Migrations are in `sql/`, applied in number order.
- Working copies of the app files sit in the repo root. After a change, copy them into `deploy/` (see `SESSION_NOTES.md`).

Designed and developed by Danilo M. Magbual. All rights reserved. This software is proprietary; it may not be copied, distributed, or installed without the author's prior written permission.
