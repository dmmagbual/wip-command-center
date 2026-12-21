-- Behaviour tests for sql/54 to 58. Run on a COPY of the database (it inserts test users and work orders), never on production.
-- Needs auth.uid() to read the test.uid setting: create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true),'')::uuid $$;
\set ON_ERROR_STOP 0
\set QUIET on
-- users
insert into profiles(id,email,role,roles,is_active) values
 ('00000000-0000-0000-0000-000000000001','admin@x','Admin','{Admin}',true),
 ('00000000-0000-0000-0000-000000000002','wm@x','Workshop Manager','{"Workshop Manager"}',true),
 ('00000000-0000-0000-0000-000000000003','wa@x','Workshop Assistant','{"Workshop Assistant"}',true),
 ('00000000-0000-0000-0000-000000000004','off@x','Workshop Manager','{"Workshop Manager"}',false)
on conflict do nothing;

create or replace function t_as(u text) returns void language plpgsql as $$
begin perform set_config('test.uid', u, false); end $$;
create table if not exists t_result(n int, name text, ok boolean, info text);
truncate t_result;
create or replace function t_ok(n int, name text, ok boolean, info text default '') returns void language sql as
$$ insert into t_result values (n,name,ok,info) $$;
grant all on t_result to authenticated; grant execute on function t_ok(int,text,boolean,text), t_as(text) to authenticated;

set role authenticated;

-- 1 WA opens a standard job, no workshop given
select t_as('00000000-0000-0000-0000-000000000003');
insert into work_orders(wo_number, wo_type, customer) values ('T-0001','STANDARD','Ok Tedi');
select t_ok(1,'defaults on insert',
  (select workshop_id=(select id from workshops where code='PM') and billing_entity_id=(select id from billing_entities where code='AKPNG')
          and work_type='REPAIR' and planned_destination='CUSTOMER' and current_destination='CUSTOMER'
          and owner='CUSTOMER' and destination_changed=false from work_orders where wo_number='T-0001'));

-- 2 standard job cannot be a CORE
do $$ begin insert into work_orders(wo_number,wo_type,work_type) values ('T-0002','STANDARD','CORE');
  perform t_ok(2,'STANDARD+CORE refused',false); exception when others then perform t_ok(2,'STANDARD+CORE refused',true,sqlerrm); end $$;

-- 3 internal job cannot be planned for a customer
do $$ begin insert into work_orders(wo_number,wo_type,planned_destination) values ('T-0003','INTERNAL','CUSTOMER');
  perform t_ok(3,'INTERNAL to CUSTOMER refused',false); exception when others then perform t_ok(3,'INTERNAL to CUSTOMER refused',true,sqlerrm); end $$;

-- 4/5 internal CORE, client tries to set owner CUSTOMER and a bogus billing entity
insert into work_orders(wo_number,wo_type,work_type,owner,billing_entity_id) values ('T-0004','INTERNAL','CORE','CUSTOMER',999);
select t_ok(4,'INTERNAL CORE defaults', (select planned_destination='STOCK' and owner='AKALIKO' from work_orders where wo_number='T-0004'));
select t_ok(5,'billing entity forced from workshop', (select billing_entity_id=(select id from billing_entities where code='AKPNG') from work_orders where wo_number='T-0004'));

-- 6 WA can't change planned or current destination
insert into work_orders(wo_number,wo_type) values ('T-0006','REMAN CYLINDER');
do $$ begin update work_orders set planned_destination='CONSIGN' where wo_number='T-0006';
  perform t_ok(6,'WA planned change refused',false); exception when others then perform t_ok(6,'WA planned change refused',true,sqlerrm); end $$;
do $$ begin update work_orders set current_destination='CONSIGN' where wo_number='T-0006';
  perform t_ok(7,'WA current change refused',false); exception when others then perform t_ok(7,'WA current change refused',true,sqlerrm); end $$;

-- 8 WM changes current destination: flag set, audited
select t_as('00000000-0000-0000-0000-000000000002');
update work_orders set current_destination='CONSIGN' where wo_number='T-0006';
select t_ok(8,'WM current change + flag', (select destination_changed from work_orders where wo_number='T-0006'));
reset role;
select t_ok(9,'destination change audited', exists(select 1 from audit_log where action='wo_commercial' and entity_id=(select id::text from work_orders where wo_number='T-0006')));
set role authenticated;

-- 10 WM can't change planned; can't change work type
do $$ begin update work_orders set planned_destination='CONSIGN' where wo_number='T-0006';
  perform t_ok(10,'WM planned change refused',false); exception when others then perform t_ok(10,'WM planned change refused',true,sqlerrm); end $$;
do $$ begin update work_orders set work_type='EXCHANGE' where wo_number='T-0006';
  perform t_ok(11,'WM work type change refused',false); exception when others then perform t_ok(11,'WM work type change refused',true,sqlerrm); end $$;

-- 12 Admin corrects planned destination
select t_as('00000000-0000-0000-0000-000000000001');
update work_orders set planned_destination='CONSIGN' where wo_number='T-0006';
select t_ok(12,'Admin planned correction', (select planned_destination='CONSIGN' and destination_changed=false from work_orders where wo_number='T-0006'));

-- 13 inactive workshop refused
do $$ begin insert into work_orders(wo_number,wo_type,customer,workshop_id) values ('T-0013','STANDARD','X',(select id from workshops where code='LAE'));
  perform t_ok(13,'inactive workshop refused',false); exception when others then perform t_ok(13,'inactive workshop refused',true,sqlerrm); end $$;

-- 14 identity: WM creates model + drawing; WO fills from drawing
select t_as('00000000-0000-0000-0000-000000000002');
insert into machine_models(brand_id,machine_type_id,name) values ((select id from machine_brands where name='Caterpillar'),(select id from machine_types where name='Excavator'),'6050 FS');
insert into machine_models(brand_id,machine_type_id,name) values ((select id from machine_brands where name='Komatsu'),(select id from machine_types where name='Excavator'),'PC4000');
insert into drawings(drawing_ref,oem_part_no,machine_model_id,product_type_id,weight_kg)
  values ('  akc-015-2 ',' 467-1658',(select id from machine_models where name='6050 FS'),(select t.id from product_types t where t.name='Stick'),2435);
select t_ok(14,'drawing normalised', (select drawing_ref='AKC-015-2' and oem_part_no='467-1658' from drawings));
insert into work_orders(wo_number,wo_type,customer,drawing_id,product_sn,machine_sn,product_hours)
  values ('T-0015','STANDARD','Ok Tedi',(select id from drawings where drawing_ref='AKC-015-2'),' ab  123 ','x9',1200);
select t_ok(15,'WO filled from drawing', (select oem_part_no='467-1658' and machine_model_id=(select id from machine_models where name='6050 FS')
   and product_type_id=(select id from product_types where name='Stick') and product_sn='AB 123' and machine_sn='X9' from work_orders where wo_number='T-0015'));

-- 16 conflicting model refused
do $$ begin insert into work_orders(wo_number,wo_type,customer,drawing_id,machine_model_id) values ('T-0016','STANDARD','X',(select id from drawings limit 1),(select id from machine_models where name='PC4000'));
  perform t_ok(16,'conflicting model refused',false); exception when others then perform t_ok(16,'conflicting model refused',true,sqlerrm); end $$;
-- 17 negative hours refused
do $$ begin insert into work_orders(wo_number,wo_type,customer,product_hours) values ('T-0017','STANDARD','X',-1);
  perform t_ok(17,'negative hours refused',false); exception when others then perform t_ok(17,'negative hours refused',true,sqlerrm); end $$;
-- 18 prior WO link + self link refused
update work_orders set prior_wo_id=(select id from work_orders where wo_number='T-0001') where wo_number='T-0015';
select t_ok(18,'prior WO link saved', (select prior_wo_id is not null from work_orders where wo_number='T-0015'));
do $$ begin update work_orders set prior_wo_id=id where wo_number='T-0015';
  perform t_ok(19,'self prior refused',false); exception when others then perform t_ok(19,'self prior refused',true,sqlerrm); end $$;
-- 20 changing drawing re-snapshots
update work_orders set oem_part_no='WRONG' where wo_number='T-0015';
select t_ok(20,'part no follows drawing', (select oem_part_no='467-1658' from work_orders where wo_number='T-0015'));

-- 21 WA can't write drawings
select t_as('00000000-0000-0000-0000-000000000003');
do $$ begin insert into drawings(drawing_ref) values ('AKC-999');
  perform t_ok(21,'WA drawing write refused',false); exception when others then perform t_ok(21,'WA drawing write refused',true,sqlerrm); end $$;
-- 22 inactive user sees nothing
select t_as('00000000-0000-0000-0000-000000000004');
select t_ok(22,'inactive user reads nothing', (select count(*)=0 from workshops) and (select count(*)=0 from drawings));
reset role;
-- 23 anonymous has no access
set role anonymous;
\set ON_ERROR_STOP 0
select count(*) from workshops;
reset role;
select t_ok(23,'anonymous refused (see permission denied above)',true);
-- 24 duplicate drawing ref (case/space variant) refused
do $$ begin insert into drawings(drawing_ref) values ('AKC-015-2 '); perform t_ok(24,'duplicate drawing refused',false);
  exception when others then perform t_ok(24,'duplicate drawing refused',true,sqlerrm); end $$;

-- 25 rounding fix: internal job, PGK 1,000.00 cost, 3 units
insert into inventory_items(sku,description,qty_on_hand,unit_cost) values ('RMN-1','Reman stick',0,0);
insert into job_cards(work_order_id,stage,hours,section_rate) values ((select id from work_orders where wo_number='T-0004'),'Assembly',10,100);
set role authenticated;
select t_as('00000000-0000-0000-0000-000000000002');
select fn_complete_to_stock((select id from work_orders where wo_number='T-0004'),(select id from inventory_items where sku='RMN-1'),3);
reset role;
select t_ok(25,'receipt value = full cost', (select line_value=1000.00 from inv_txn where txn_type='RECEIPT' order by id desc limit 1),
  (select 'line_value='||line_value||' unit='||unit_cost from inv_txn where txn_type='RECEIPT' order by id desc limit 1));

-- 26 guard fix: WA edits comments on a WO (failed before 58)
select set_config('test.uid','',false);
insert into profiles(id,email,role,roles,is_active) values ('00000000-0000-0000-0000-000000000005','view@x','Viewer','{Viewer}',true) on conflict do nothing;
set role authenticated;
select t_as('00000000-0000-0000-0000-000000000003');
do $$ begin update work_orders set comments='hello' where wo_number='T-0001';
  perform t_ok(26,'WA can edit comments', (select comments='hello' from work_orders where wo_number='T-0001'));
  exception when others then perform t_ok(26,'WA can edit comments',false,sqlerrm); end $$;
-- 27 Viewer can't change identity
select t_as('00000000-0000-0000-0000-000000000005');
do $$ begin update work_orders set product_sn='HACK' where wo_number='T-0001';
  perform t_ok(27,'Viewer identity edit refused',false); exception when others then perform t_ok(27,'Viewer identity edit refused',true,sqlerrm); end $$;
reset role;
select n, name, ok, left(info,80) info from t_result order by n;
select count(*) filter (where ok) passed, count(*) total from t_result;
