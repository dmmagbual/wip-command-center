-- ============================================================================
-- Rollback for Step 29. Restores the previous wide-open (`using(true)`)
-- policies on the part-2 tables and drops the new audit triggers.
-- Run only if Step 29 locks people out. (sql/28 stays in effect.)
-- ============================================================================

do $$
declare r text; pol record;
begin
  foreach r in array array[
    'inventory_items','labour_items','flat_rates','app_settings','customers',
    'crf_photos','dat_disassembly','dat_disassembly_lines','dar','dar_components',
    'dar_summary_lines','dar_findings','dar_photos','job_cards','documents',
    'actuals_labour','actuals_parts','dispatch'
  ]
  loop
    for pol in select policyname from pg_policies where schemaname='public' and tablename=r loop
      execute format('drop policy if exists %I on %I', pol.policyname, r);
    end loop;
    execute format('alter table %I enable row level security', r);
    execute format('create policy %I on %I for all to authenticated using (true) with check (true)',
                   'auth all '||r, r);
  end loop;
end $$;

drop trigger if exists trg_audit_settings  on app_settings;
drop trigger if exists trg_audit_inventory on inventory_items;
drop trigger if exists trg_audit_labour    on labour_items;
