-- Remove the stray work order OTML-0726-0001 (shows received but has no CRF).
-- Detaches any CRF first (that FK has no cascade), then deletes the WO.
-- All other children (quote lines, DAT, DAR, job cards, dispatch, documents,
-- actuals) are removed automatically by ON DELETE CASCADE.
update crf
   set work_order_id = null, status = 'AwaitingWO'
 where work_order_id = (select id from work_orders where wo_number = 'OTML-0726-0001');

delete from work_orders where wo_number = 'OTML-0726-0001';

-- Confirm it's gone:
-- select wo_number from work_orders order by wo_number;
