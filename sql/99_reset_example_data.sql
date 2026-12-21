-- ============================================================
-- RESET: delete ALL example / test work orders and everything
-- attached to them, PLUS the mock inventory. KEEPS the rest of
-- your master data:
--   app_settings, labour_items, customers, flat_rates, profiles (users).
-- IRREVERSIBLE. Run in Supabase: SQL Editor -> paste -> Run.
-- WO / quotation numbering restarts automatically (derived from
-- the remaining rows), so the next job begins at 0001.
-- ============================================================
truncate table
  dispatch,
  dar_photos, dar_summary_lines, dar_components, dar_findings, dar,
  dat_disassembly_lines, dat_disassembly,
  job_cards,
  quote_labour_lines, quote_parts_lines, quote_flat_fees, quote_approvals, quote_revisions,
  actuals_labour, actuals_parts,
  documents,
  crf_photos, crf,
  inv_txn,
  inv_grn,
  inv_miv,
  inventory_items,
  work_orders
restart identity cascade;

-- Inventory is now tracked inside WIP (Step 35). The truncate above clears the
-- stock master AND its movement ledger. Reset the voucher counters too so MIV /
-- GRN numbering restarts at 0001. (Cost-centres are master data -- kept.)
truncate table inv_counters;

-- At go-live: import your real opening stock in Inventory -> Items -> Import,
-- which seeds each item's quantity and unit cost as OPENING movements.

-- OPTIONAL — also wipe the test-period audit trail so the real
-- audit history starts clean at go-live. Uncomment to use:
-- truncate table audit_log restart identity;
