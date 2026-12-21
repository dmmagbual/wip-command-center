-- ============================================================
-- Step 07: job_cards — the Repair Process engine.
-- One row per work order x stage. Drives the stage queues,
-- Done/N/A completeness, and per-stage costing.
-- Run in Supabase: SQL Editor -> New query -> paste -> Run. Safe to re-run.
-- ============================================================
create table if not exists job_cards (
  id             bigint generated always as identity primary key,
  work_order_id  bigint not null references work_orders(id) on delete cascade,
  stage          text   not null,
  status         text   not null default 'NotStarted',  -- NotStarted | InProgress | Done | NA
  applicable     boolean not null default true,
  date_in        date,
  date_out       date,
  hours          numeric(10,2) default 0,
  section_rate   numeric(18,2) default 0,
  cost           numeric(18,2) generated always as (round(coalesce(hours,0)*coalesce(section_rate,0),2)) stored,
  notes          text,
  filled_by      text,
  qc_signoff     text,
  updated_at     timestamptz default now(),
  constraint uq_job_cards unique (work_order_id, stage)
);

alter table job_cards enable row level security;
create policy "auth read jc"   on job_cards for select to authenticated using (true);
create policy "auth insert jc" on job_cards for insert to authenticated with check (true);
create policy "auth update jc" on job_cards for update to authenticated using (true) with check (true);
create policy "auth delete jc" on job_cards for delete to authenticated using (true);

create index if not exists ix_job_cards_wo    on job_cards(work_order_id);
create index if not exists ix_job_cards_stage on job_cards(stage);
