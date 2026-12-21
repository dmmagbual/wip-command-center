-- ============================================================
-- Step 03: build the REAL work_orders table (the one engine
-- behind all 7 views). Safe to run: it replaces the toy table
-- from Step 01 (only had 2 throwaway sample rows).
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.
-- ============================================================

-- 1) remove the old practice table (and its policy)
drop table if exists work_orders cascade;

-- 2) create the full table. It stores FACTS only.
--    "Job In Progress", margin, lead time, etc. are DERIVED later
--    (we calculate them from these fields — never store what we can compute).
create table work_orders (
  id                bigint generated always as identity primary key,

  -- identity + classification
  wo_number         text not null unique,                 -- CUST-MMYY-SEQ / AKP-MMYY-#### / ...-W1
  wo_type           text not null default 'STANDARD',     -- STANDARD | WARRANTY | INTERNAL
  wo_status         text not null default 'IN PROGRESS',  -- IN PROGRESS | ON HOLD | COMPLETED
  original_wo       text,                                 -- warranty: links to the original WO number

  -- job + item
  description       text,
  date_received     date,
  customer          text,
  unit              text,
  component         text,
  part_number       text,
  material_no       text,
  rfq_no            text,

  -- workflow milestone dates
  date_disassembly    date,
  date_inspection     date,
  date_dar_received   date,
  quotation_no        text,
  date_quoted         date,
  quoted_amount       numeric(18,2),
  po_number           text,
  po_date             date,
  date_assembly       date,
  invoice_date        date,
  invoice_no          text,
  invoice_amount      numeric(18,2),
  delivery_date       date,          -- released against signed Delivery Note (Gate 3b)

  -- on-hold tracking (excluded from workshop lead time)
  on_hold_date        date,
  on_hold_return_date date,
  followup_date       date,

  -- costing / notes
  production_cost   numeric(18,2),
  currency          char(3) not null default 'PGK',
  scope_of_repair   text,
  comments          text,
  output_inventory_item text,        -- internal WO: the rebuilt unit produced

  -- housekeeping
  created_at        timestamptz not null default now(),
  updated_at        timestamptz,

  constraint ck_wo_type   check (wo_type   in ('STANDARD','WARRANTY','INTERNAL')),
  constraint ck_wo_status check (wo_status in ('IN PROGRESS','ON HOLD','COMPLETED'))
);

-- 3) security: lock the table, then give logged-in users read + write.
--    (We'll refine to role-based access in a later phase.)
alter table work_orders enable row level security;

create policy "authenticated read"   on work_orders for select to authenticated using (true);
create policy "authenticated insert" on work_orders for insert to authenticated with check (true);
create policy "authenticated update" on work_orders for update to authenticated using (true) with check (true);
create policy "authenticated delete" on work_orders for delete to authenticated using (true);

-- 4) realistic sample data across states + types (so the dashboards look alive)
insert into work_orders
(wo_number, wo_type, wo_status, description, date_received, customer, unit, component,
 date_disassembly, date_inspection, date_dar_received, quotation_no, date_quoted, quoted_amount,
 po_number, po_date, date_assembly, invoice_date, invoice_no, invoice_amount, delivery_date,
 production_cost, scope_of_repair, comments, original_wo, on_hold_date, output_inventory_item)
values
-- STANDARD, awaiting PO (quote sent) -> "PO IN PROGRESS"
('SIP-0626-0001','STANDARD','IN PROGRESS','Cylinder rebuild','2026-06-09','SASIVA INDUSTRIAL PARK LIMITED','Everdigm EHB20','Rockbreaker',
 '2026-06-09','2026-06-10',null,'EST-AP-0000578','2026-06-16',19626.92,
 null,null,null,null,null,null,null, null,'Rebuild rock breaker cylinder',null,null,null,null),

-- STANDARD, PO received, work rolling -> "REPAIR IN PROGRESS"
('STL-0626-0001','STANDARD','IN PROGRESS','Cylinder rebuild','2026-06-05','STEAMSHIPS LIMITED','HEILA HLRM 140','Telescopic Cylinder',
 '2026-06-08','2026-06-09',null,'EST-AP-0000573','2026-06-10',65820.62,
 'STL-PO-00046565','2026-06-15',null,null,null,null,null, null,'Rebuild telescopic cylinder',null,null,null,null),

-- STANDARD, early stage -> "INSPECTION IN PROGRESS"
('MTIS-0726-0132','STANDARD','IN PROGRESS','Cylinder rebuild','2026-07-08','MTIS GROUP','300T Crane','Steering Cylinder',
 '2026-07-08','2026-07-09',null,null,null,null,
 null,null,null,null,null,null,null, null,'Assess steering cylinder',null,null,null,null),

-- STANDARD, ON HOLD (client asked to pause after quote)
('NPL-0626-0003','STANDARD','ON HOLD','Cylinder rebuild','2026-06-11','NEW PORGERA LIMITED','CAT 793','Hoist Cylinder',
 '2026-06-12','2026-06-13','2026-06-16','EST-AP-0000580','2026-06-18',88250.00,
 null,null,null,null,null,null,null, null,'Rebuild hoist cylinder','2026-06-20', null, '2026-06-20', null),

-- STANDARD, COMPLETED (full cycle, has production cost -> margin)
('OT-0521-0001','STANDARD','COMPLETED','Cylinder rebuild','2026-05-01','OK TEDI MINING LTD.','CAT 6050','Bucket Cylinder',
 '2026-05-03','2026-05-04','2026-05-06','EST-AP-0000540','2026-05-10',39606.30,
 '4500152044','2026-05-14','2026-05-28','2026-06-02','INV-AP-0001036',39606.30,'2026-06-05',
 27200.00,'Rebuild bucket cylinder','Delivered on time',null,null,null),

-- INTERNAL rebuild for stock (no customer/quote/PO/invoice)
('AKP-0126-0001','INTERNAL','IN PROGRESS','Reman cylinder from scrap','2026-01-15',null,'Generic 100mm','Hydraulic Cylinder',
 '2026-01-16','2026-01-18',null,null,null,null,
 null,null,null,null,null,null,null, 4300.00,'Rebuild scrap cylinder to sellable',null,null,null,'REMAN-CYL-100'),

-- WARRANTY (returns against a completed job, no charge, cost only)
('OT-0521-0001-W1','WARRANTY','IN PROGRESS','Warranty rework - seal leak','2026-06-20','OK TEDI MINING LTD.','CAT 6050','Bucket Cylinder',
 '2026-06-21','2026-06-22',null,null,null,null,
 null,null,null,null,null,null,null, 1850.00,'Reseal under warranty','Leak reported by customer','OT-0521-0001',null,null);

-- 5) see it
select wo_number, wo_type, wo_status, customer, quoted_amount from work_orders order by id;
