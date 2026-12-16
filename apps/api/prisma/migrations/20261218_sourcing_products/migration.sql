-- 第 84 轮，只建货源表、初始化分类、放宽已有权限键。整批原子执行。
BEGIN;
CREATE TABLE IF NOT EXISTS "sourcing_factories" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "company_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contact_name" TEXT,
    "phone" TEXT,
    "wechat" TEXT,
    "address" TEXT,
    "internal_note" TEXT,
    "city" TEXT NOT NULL CHECK (char_length(btrim("city")) BETWEEN 1 AND 40),
    "founded_year" INTEGER NOT NULL CHECK ("founded_year" BETWEEN 1900 AND EXTRACT(YEAR FROM CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')),
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3)
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "sourcing_categories" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "sourcing_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "sourcing_products" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "unit_price_fen" INTEGER NOT NULL,
    "unit" TEXT NOT NULL,
    "min_order_qty" INTEGER NOT NULL,
    "factory_id" TEXT NOT NULL,
    "name_zh" TEXT,
    "price_updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "spec_text" TEXT,
    "internal_note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "offline_reason" TEXT,
    "reject_comment" TEXT,
    "created_by" TEXT NOT NULL,
    "reviewed_by" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "listed_at" TIMESTAMP(3),
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sourcing_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "sourcing_product_images" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "image_path" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sourcing_product_images_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sourcing_factories_company_id_deleted_at_idx" ON "sourcing_factories"("company_id", "deleted_at");
CREATE INDEX IF NOT EXISTS "sourcing_products_factory_id_idx" ON "sourcing_products"("factory_id");
CREATE INDEX IF NOT EXISTS "sourcing_categories_company_id_sort_order_idx" ON "sourcing_categories"("company_id", "sort_order");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "sourcing_products_company_id_status_listed_at_idx" ON "sourcing_products"("company_id", "status", "listed_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "sourcing_products_company_id_created_by_idx" ON "sourcing_products"("company_id", "created_by");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "sourcing_products_category_id_idx" ON "sourcing_products"("category_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "sourcing_product_images_product_id_sort_order_idx" ON "sourcing_product_images"("product_id", "sort_order");

-- AddForeignKey（先查再加，重复执行不报错）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_products_category_id_fkey') THEN
    ALTER TABLE "sourcing_products" ADD CONSTRAINT "sourcing_products_category_id_fkey"
      FOREIGN KEY ("category_id") REFERENCES "sourcing_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_product_images_product_id_fkey') THEN
    ALTER TABLE "sourcing_product_images" ADD CONSTRAINT "sourcing_product_images_product_id_fkey"
      FOREIGN KEY ("product_id") REFERENCES "sourcing_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- CHECK（schema.prisma 表达不了，手加）：键只认固定几个、数量和金额的范围。接口里已经挡过一遍，这里是最后一道。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_products_values_check') THEN
    ALTER TABLE "sourcing_products" ADD CONSTRAINT "sourcing_products_values_check" CHECK (
      "status" IN ('draft', 'pending', 'listed', 'offline')
      AND "unit" IN ('piece', 'set', 'box', 'kg', 'meter')
      AND char_length("spec_text") <= 1000 AND char_length("internal_note") <= 1000
      AND ("offline_reason" IS NULL OR "offline_reason" IN ('manual', 'review_rejected'))
      AND "unit_price_fen" > 0 AND "unit_price_fen" <= 100000000
      AND "min_order_qty" > 0
      AND char_length(btrim("name")) BETWEEN 1 AND 120
      AND "view_count" >= 0
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sourcing_products_factory_id_fkey') THEN
    ALTER TABLE "sourcing_products" ADD CONSTRAINT "sourcing_products_factory_id_fkey"
      FOREIGN KEY ("factory_id") REFERENCES "sourcing_factories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "staff_permissions"
  DROP CONSTRAINT IF EXISTS "staff_permissions_permission_check",
  ADD CONSTRAINT "staff_permissions_permission_check" CHECK (
    "permission" IN ('clearance_publish', 'clearance_review', 'sourcing_publish', 'sourcing_review')
  );

-- 默认分类：当时库里每家公司 5 个（按顺序）。编号 = src_ + md5(公司:第几个) 前 24 位，撞上就跳过（不改已有的）。
INSERT INTO "sourcing_categories" ("id", "company_id", "name", "sort_order", "created_at", "updated_at")
SELECT 'src_' || substr(md5(c.company_id || ':' || d.sort_order::text), 1, 24), c.company_id, d.name, d.sort_order, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "company_id" FROM "users") c
CROSS JOIN (VALUES
  (1, 'เสื้อผ้า รองเท้า กระเป๋า'),
  (2, 'ของใช้ในบ้าน'),
  (3, 'อุปกรณ์เสริมอิเล็กทรอนิกส์'),
  (4, 'ของเล่นและเครื่องเขียน'),
  (5, 'อื่นๆ')
) AS d(sort_order, name)
ON CONFLICT ("id") DO NOTHING;

COMMIT;
