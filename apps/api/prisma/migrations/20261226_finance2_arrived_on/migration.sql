-- 财务系统2 按到仓日期归月、取价（老板 2026-12-21 定）：给财务的运单多了「到仓日期」arrivedOn（orders.ship_date）。
-- 员工以后改了到仓日期，财务也要收到这次改动：订单改动记录的触发器多认一列 ship_date。
-- 只换这个函数的比较列，其余跟 20261119_finance2_readonly_api 里的一字不差；不改表、不动数据。

CREATE OR REPLACE FUNCTION finance2_track_orders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF finance2_capture_off() THEN RETURN NULL; END IF;
  INSERT INTO finance2_waybill_changes (company_id, waybill_no, changed_at, deleted, source)
  SELECT DISTINCT s.company_id, s.tracking_no, finance2_now(), false, 'orders'
  FROM new_rows n
  JOIN old_rows o ON o.id = n.id
  JOIN shipments s ON s.order_id = n.id AND s.parent_tracking_no IS NULL
  WHERE (n.company_id, n.client_id, n.warehouse_id, n.transport_mode, n.cargo_type, n.volume_m3, n.weight_kg,
         n.package_count, n.approval_status, n.receivable_amount_cny, n.created_at, n.ship_date)
     IS DISTINCT FROM
        (o.company_id, o.client_id, o.warehouse_id, o.transport_mode, o.cargo_type, o.volume_m3, o.weight_kg,
         o.package_count, o.approval_status, o.receivable_amount_cny, o.created_at, o.ship_date);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'finance2 改动记录没记上（orders）：%', SQLERRM;
  RETURN NULL;
END
$$;
