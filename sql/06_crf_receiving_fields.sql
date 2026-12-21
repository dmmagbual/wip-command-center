-- ============================================================
-- Step 06: Core Receiving Form (CRF) fields on work_orders
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run (add column if not exists).
-- ============================================================
alter table work_orders add column if not exists model                text;
alter table work_orders add column if not exists serial_no            text;
alter table work_orders add column if not exists contact              text;
alter table work_orders add column if not exists crf_no               text;
alter table work_orders add column if not exists time_received        text;
alter table work_orders add column if not exists accessories          text;
alter table work_orders add column if not exists core_tagged          boolean default false;
alter table work_orders add column if not exists condition_on_arrival text;
alter table work_orders add column if not exists received_by          text;
alter table work_orders add column if not exists verified_by          text;

-- Photos are attached as base64 documents (existing 'documents' table),
-- tagged with label 'CRF Photo — ...'. No storage bucket required.
