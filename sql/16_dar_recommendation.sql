-- ============================================================
-- Step 16: DAR damage-summary drives labour + parts.
-- Recommendation dropdown (labour item | RE-USE | REPLACE),
-- per-line hours (labour) and inventory link (REPLACE).
-- Costing Worksheet aggregates hours per labour item and pulls
-- REPLACE parts; both overridable without being clobbered.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to re-run.
-- ============================================================

-- DAR summary line: labour hours + inventory link for REPLACE.
alter table dar_summary_lines add column if not exists hours             numeric(12,2);
alter table dar_summary_lines add column if not exists inventory_item_id bigint references inventory_items(id);

-- Costing labour lines: track DAR source + raw aggregated hours + manual override.
alter table quote_labour_lines add column if not exists source        text;          -- 'DAR' | 'DAT' | 'manual'
alter table quote_labour_lines add column if not exists dar_hours      numeric(12,2); -- raw sum from the DAR (reference)
alter table quote_labour_lines add column if not exists hrs_overridden boolean default false;

-- Costing parts lines: track DAR source line + manual qty override.
alter table quote_parts_lines add column if not exists source        text;    -- 'DAR' | 'manual'
alter table quote_parts_lines add column if not exists dar_line_id   bigint;  -- 1:1 with the REPLACE line
alter table quote_parts_lines add column if not exists qty_overridden boolean default false;
