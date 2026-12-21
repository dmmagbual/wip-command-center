-- ============================================================================
-- Step 34: Sales Work Orders (NEW CYLINDER / REMAN CYLINDER / SCRAP).
-- Outright sales recorded in WIP for the sales record + warranty trace.
-- They skip repair; only Packing & Dispatch, Final Inspection, Invoicing apply.
--   * sale_* columns hold the simple sale line (COGS + sell -> margin)
--   * warranty_against_wo links a later warranty repair to the original sale WO
-- SAFE TO RE-RUN.
-- ============================================================================
alter table work_orders
  add column if not exists sale_description   text,
  add column if not exists sale_qty           numeric(18,3),
  add column if not exists sale_unit_cost      numeric(18,2),
  add column if not exists sale_unit_sell      numeric(18,2),
  add column if not exists warranty_against_wo text;
