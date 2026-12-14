-- Double H App 尾货清仓：商品、分类、商品图片、员工功能权限（2026-12-14，尾货清仓第 70 轮，modules/clearance）
--
-- 只加不删，不改任何现有的表和数据（用户表不动）。四张新表：
--   clearance_categories      分类：哪家公司、泰语名称、排第几、删除时间（空 = 没删）、建和改的时间
--   clearance_products        商品：品名、分类、单价（萨当整数）、单位、起批量、库存、规格说明、仓库、内部备注、状态、
--                             下架原因、退回意见、谁建的、谁审的、审核时间、上架时间、浏览次数、删除时间、建和改的时间
--   clearance_product_images  商品图片：属于哪件商品、图片地址（/images/<文件名>）、排第几（1 = 主图）
--   staff_permissions         员工功能权限：哪个员工、哪个权限键（clearance_publish / clearance_review）、谁给的、什么时候给的
-- 另外给当时库里每家公司（users 表里出现过的 company_id）放好 5 个默认分类（按顺序）。
-- 分类编号按「公司 + 第几个」算出来（md5），重复执行撞上同一个编号就跳过，不会多放、也不会改掉管理员后来改过的名字。
--
-- 全部 IF NOT EXISTS / 先查再加，重复执行不会出错。必须排在 20261213_app_banners 后面（目录名按字母排）。
-- ⚠️ 手写迁移，不许用 migrate dev / db push / 影子库 diff 生成。建表、索引、外键照 `prisma migrate diff` 的输出抄的；
--    CHECK 约束 schema.prisma 表达不了，手加（prisma migrate diff 不看 CHECK，不会因此报差异）。

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_categories" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "clearance_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_products" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "unit_price_satang" INTEGER NOT NULL,
    "unit" TEXT NOT NULL,
    "min_order_qty" INTEGER NOT NULL,
    "stock" INTEGER NOT NULL,
    "spec_text" TEXT,
    "warehouse" TEXT NOT NULL,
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

    CONSTRAINT "clearance_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_product_images" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "image_path" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clearance_product_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "staff_permissions" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "granted_by" TEXT NOT NULL,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_categories_company_id_sort_order_idx" ON "clearance_categories"("company_id", "sort_order");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_products_company_id_status_listed_at_idx" ON "clearance_products"("company_id", "status", "listed_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_products_company_id_created_by_idx" ON "clearance_products"("company_id", "created_by");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_products_category_id_idx" ON "clearance_products"("category_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_product_images_product_id_sort_order_idx" ON "clearance_product_images"("product_id", "sort_order");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "staff_permissions_company_id_idx" ON "staff_permissions"("company_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "staff_permissions_user_id_permission_key" ON "staff_permissions"("user_id", "permission");

-- AddForeignKey（先查再加，重复执行不报错）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_products_category_id_fkey') THEN
    ALTER TABLE "clearance_products" ADD CONSTRAINT "clearance_products_category_id_fkey"
      FOREIGN KEY ("category_id") REFERENCES "clearance_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_product_images_product_id_fkey') THEN
    ALTER TABLE "clearance_product_images" ADD CONSTRAINT "clearance_product_images_product_id_fkey"
      FOREIGN KEY ("product_id") REFERENCES "clearance_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- CHECK（schema.prisma 表达不了，手加）：键只认固定几个、数量和金额的范围。接口里已经挡过一遍，这里是最后一道。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_products_values_check') THEN
    ALTER TABLE "clearance_products" ADD CONSTRAINT "clearance_products_values_check" CHECK (
      "status" IN ('draft', 'pending', 'listed', 'offline')
      AND "unit" IN ('piece', 'box', 'kg')
      AND "warehouse" IN ('yiwu', 'guangzhou')
      AND ("offline_reason" IS NULL OR "offline_reason" IN ('manual', 'sold_out', 'review_rejected'))
      AND "unit_price_satang" > 0 AND "unit_price_satang" <= 1000000000
      AND "min_order_qty" > 0
      AND "stock" >= 0
      AND "view_count" >= 0
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_permissions_permission_check') THEN
    ALTER TABLE "staff_permissions" ADD CONSTRAINT "staff_permissions_permission_check" CHECK (
      "permission" IN ('clearance_publish', 'clearance_review')
    );
  END IF;
END $$;

-- 默认分类：当时库里每家公司 5 个（按顺序）。编号 = clc_ + md5(公司:第几个) 前 24 位，撞上就跳过（不改已有的）。
INSERT INTO "clearance_categories" ("id", "company_id", "name", "sort_order", "created_at", "updated_at")
SELECT 'clc_' || substr(md5(c.company_id || ':' || d.sort_order::text), 1, 24), c.company_id, d.name, d.sort_order, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "company_id" FROM "users") c
CROSS JOIN (VALUES
  (1, 'เสื้อผ้า รองเท้า กระเป๋า'),
  (2, 'ของใช้ในบ้าน'),
  (3, 'อุปกรณ์เสริมอิเล็กทรอนิกส์'),
  (4, 'ของเล่นและเครื่องเขียน'),
  (5, 'อื่นๆ')
) AS d(sort_order, name)
ON CONFLICT ("id") DO NOTHING;
