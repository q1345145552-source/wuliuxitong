-- 第 95 轮 工厂货源运费估算：产品加装箱规格 6 列（全部可空，老数据不动），新建估算运价表、时效表。
-- 只加列、加表、加约束；不删、不改任何已有数据。可重复执行。
BEGIN;

ALTER TABLE "sourcing_products" ADD COLUMN IF NOT EXISTS "carton_length_cm" NUMERIC(6,1);
ALTER TABLE "sourcing_products" ADD COLUMN IF NOT EXISTS "carton_width_cm" NUMERIC(6,1);
ALTER TABLE "sourcing_products" ADD COLUMN IF NOT EXISTS "carton_height_cm" NUMERIC(6,1);
ALTER TABLE "sourcing_products" ADD COLUMN IF NOT EXISTS "units_per_carton" INTEGER;
ALTER TABLE "sourcing_products" ADD COLUMN IF NOT EXISTS "cargo_type" TEXT;
ALTER TABLE "sourcing_products" ADD COLUMN IF NOT EXISTS "ship_warehouse_id" TEXT;

-- 估算单价：仓库 × 运输方式 × 货型，人民币分 / 立方米；NULL = 没设（清空过的格子留着行，记谁清的）
CREATE TABLE IF NOT EXISTS "sourcing_freight_rates" (
    "company_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "transport_mode" TEXT NOT NULL,
    "cargo_type" TEXT NOT NULL,
    "price_per_cbm_fen" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" TEXT NOT NULL,

    CONSTRAINT "sourcing_freight_rates_pkey" PRIMARY KEY ("company_id", "warehouse_id", "transport_mode", "cargo_type")
);

-- 时效：仓库 × 运输方式，「约 X–Y 天」；两个都 NULL = 没设
CREATE TABLE IF NOT EXISTS "sourcing_freight_transit" (
    "company_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "transport_mode" TEXT NOT NULL,
    "days_min" INTEGER,
    "days_max" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" TEXT NOT NULL,

    CONSTRAINT "sourcing_freight_transit_pkey" PRIMARY KEY ("company_id", "warehouse_id", "transport_mode")
);

-- CHECK（schema.prisma 表达不了，手加）：取值只认清单里的，范围同 packages/shared-types/sourcing-freight.ts。接口里已经挡过一遍，这里是最后一道。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_products_carton_check') THEN
    ALTER TABLE "sourcing_products" ADD CONSTRAINT "sourcing_products_carton_check" CHECK (
      ("carton_length_cm" IS NULL OR ("carton_length_cm" > 0 AND "carton_length_cm" <= 9999.9))
      AND ("carton_width_cm" IS NULL OR ("carton_width_cm" > 0 AND "carton_width_cm" <= 9999.9))
      AND ("carton_height_cm" IS NULL OR ("carton_height_cm" > 0 AND "carton_height_cm" <= 9999.9))
      AND ("units_per_carton" IS NULL OR "units_per_carton" BETWEEN 1 AND 1000000)
      AND ("cargo_type" IS NULL OR "cargo_type" IN ('normal', 'inspection', 'sensitive', 'special'))
      AND ("ship_warehouse_id" IS NULL OR "ship_warehouse_id" IN ('wh_yiwu_01', 'wh_guangzhou_01'))
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_freight_rates_values_check') THEN
    ALTER TABLE "sourcing_freight_rates" ADD CONSTRAINT "sourcing_freight_rates_values_check" CHECK (
      "warehouse_id" IN ('wh_yiwu_01', 'wh_guangzhou_01')
      AND "transport_mode" IN ('sea', 'land')
      AND "cargo_type" IN ('normal', 'inspection', 'sensitive', 'special')
      AND ("price_per_cbm_fen" IS NULL OR "price_per_cbm_fen" BETWEEN 1 AND 100000000)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_freight_transit_values_check') THEN
    ALTER TABLE "sourcing_freight_transit" ADD CONSTRAINT "sourcing_freight_transit_values_check" CHECK (
      "warehouse_id" IN ('wh_yiwu_01', 'wh_guangzhou_01')
      AND "transport_mode" IN ('sea', 'land')
      AND (("days_min" IS NULL AND "days_max" IS NULL)
        OR ("days_min" IS NOT NULL AND "days_max" IS NOT NULL AND "days_min" >= 1 AND "days_min" <= "days_max" AND "days_max" <= 365))
    );
  END IF;
END $$;

COMMIT;
