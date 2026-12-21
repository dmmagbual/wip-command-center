select json_build_object(
 'tables', (select count(*) from pg_tables where schemaname='public'),
 'tables_without_rls', (select coalesce(json_agg(tablename),'[]') from pg_tables where schemaname='public' and not rowsecurity),
 'policies', (select count(*) from pg_policies where schemaname='public'),
 'policies_still_open', (select coalesce(json_agg(tablename||'.'||policyname),'[]') from pg_policies where schemaname='public' and (qual='true' or with_check='true')),
 'posting_functions', (select coalesce(json_agg(proname order by proname),'[]') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname like 'fn\_%'),
 'triggers', (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal),
 'anon_or_public_exec', (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and has_function_privilege('anonymous', p.oid, 'execute')),
 'auth_can_select_wo', has_table_privilege('authenticated','public.work_orders','select'),
 'anon_can_select_wo', has_table_privilege('anonymous','public.work_orders','select'),
 'rows', json_build_object('work_orders',(select count(*) from work_orders),'customers',(select count(*) from customers),'labour_items',(select count(*) from labour_items),'inventory_items',(select count(*) from inventory_items),'profiles',(select count(*) from profiles),'app_settings',(select count(*) from app_settings))
)::text as verify;
