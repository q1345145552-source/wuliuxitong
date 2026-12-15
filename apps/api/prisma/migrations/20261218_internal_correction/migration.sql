-- 与旧应用兼容；旧的正常退仓默认对客户可见。
ALTER TABLE "status_logs" ADD COLUMN IF NOT EXISTS "internal_correction" BOOLEAN NOT NULL DEFAULT false;

-- 只标记已核实的这一次错柜纠正。不按卸柜文案、时间间隔或同柜关系猜其他票。
-- 原记录、操作人、状态、件数、时间和备注全部保留。
UPDATE "status_logs" l SET "internal_correction" = true
FROM "shipments" s
WHERE l."shipment_id" = s."id" AND l."company_id" = s."company_id"
  AND s."tracking_no" = 'GZ8027721'
  AND l."id" = 'sl_unld_1796716475541_68nt'
  AND l."changed_at" = TIMESTAMP '2026-12-08 07:54:35.541'
  AND l."from_status" = 'loaded' AND l."to_status" = 'inWarehouseCN'
  AND NOT l."internal_correction";
