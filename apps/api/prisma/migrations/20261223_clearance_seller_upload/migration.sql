-- Double H App 尾货客户上传（2026-12-18，第 99 轮，modules/clearance/seller.ts / settlements.ts / reports.ts）
--
-- 只加不删，不改任何已有数据：
--   clearance_products 加 6 列（都可空，员工发的商品全是空）：seller_id 卖家（客户账号）、seller_price_satang 卖家价、
--     location_province 货在泰国哪个府、pickup_address / pickup_contact_name / pickup_contact_phone 取货地址和联系人（只给员工、卖家自己看）
--   三张新表：clearance_product_revisions 已上架商品的待审改动、clearance_seller_settlements 卖家结算记录、clearance_reports 举报
-- 约束：
--   · clearance_products_values_check 放宽：warehouse 多认一个 th（客户上传的商品，货在泰国，看 location_province）。先删同名旧约束再按新的加回（只放宽，旧数据全部满足）。
--   · clearance_products_seller_check 新增：员工发的（seller_id 空）6 列全空、warehouse 不能是 th；客户上传的 warehouse 必须是 th，
--     卖家价在范围内、府只认 77 个键；待审核 / 上架中的必须卖家价、府、取货信息都齐；上架中的对外价（unit_price_satang）不能低于卖家价。
--     草稿、已下架的可以先缺（提交审核时接口再核）—— 卖家可以先存草稿慢慢填。
--   · 三张新表的状态 / 原因只认固定几个键；一件商品同时最多一条待审改动、一个客户对一件商品同时最多一条 open 举报（部分唯一索引）。
-- 新表跟商品表、账单表不加外键（照第 77 轮 clearance_new_arrivals 的做法），老测试拆商品表、账单表不受影响；接口里核归属。
--
-- 全部 IF NOT EXISTS / 先查再加，重复执行不会出错。必须排在 20261222_sourcing_freight 后面（目录名按字母排）。
-- ⚠️ 手写迁移，不许用 migrate dev / db push / 影子库 diff 生成。加列、建表、索引照 `prisma migrate diff` 的输出抄的；
--    CHECK 和部分唯一索引 schema.prisma 表达不了，手加。府的 77 个键跟 packages/shared-types/thai-provinces.ts 一致（scripts/test-clearance-seller.ts 逐个对）。
BEGIN;

-- AlterTable
ALTER TABLE "clearance_products" ADD COLUMN IF NOT EXISTS "seller_id" TEXT;
ALTER TABLE "clearance_products" ADD COLUMN IF NOT EXISTS "seller_price_satang" INTEGER;
ALTER TABLE "clearance_products" ADD COLUMN IF NOT EXISTS "location_province" TEXT;
ALTER TABLE "clearance_products" ADD COLUMN IF NOT EXISTS "pickup_address" TEXT;
ALTER TABLE "clearance_products" ADD COLUMN IF NOT EXISTS "pickup_contact_name" TEXT;
ALTER TABLE "clearance_products" ADD COLUMN IF NOT EXISTS "pickup_contact_phone" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_product_revisions" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "submitted_by" TEXT NOT NULL,
    "fields_json" TEXT NOT NULL,
    "images_json" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reject_comment" TEXT,
    "reviewed_by" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clearance_product_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_seller_settlements" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "bill_item_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "seller_price_satang" INTEGER NOT NULL,
    "amount_satang" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "transferred_by" TEXT,
    "transferred_at" TIMESTAMP(3),
    "voided_at" TIMESTAMP(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clearance_seller_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_reports" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "reporter_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "handled_by" TEXT,
    "handled_at" TIMESTAMP(3),
    "handle_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clearance_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_products_company_id_seller_id_idx" ON "clearance_products"("company_id", "seller_id");
CREATE INDEX IF NOT EXISTS "clearance_product_revisions_company_id_status_created_at_idx" ON "clearance_product_revisions"("company_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "clearance_product_revisions_product_id_created_at_idx" ON "clearance_product_revisions"("product_id", "created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "clearance_seller_settlements_bill_item_id_key" ON "clearance_seller_settlements"("bill_item_id");
CREATE INDEX IF NOT EXISTS "clearance_seller_settlements_company_id_seller_id_created_a_idx" ON "clearance_seller_settlements"("company_id", "seller_id", "created_at");
CREATE INDEX IF NOT EXISTS "clearance_seller_settlements_company_id_status_created_at_idx" ON "clearance_seller_settlements"("company_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "clearance_seller_settlements_bill_id_idx" ON "clearance_seller_settlements"("bill_id");
CREATE INDEX IF NOT EXISTS "clearance_reports_company_id_status_created_at_idx" ON "clearance_reports"("company_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "clearance_reports_product_id_idx" ON "clearance_reports"("product_id");

-- 部分唯一索引（schema.prisma 表达不了，手加）：一件商品同时最多一条待审改动；一个客户对一件商品同时最多一条 open 举报
CREATE UNIQUE INDEX IF NOT EXISTS "clearance_product_revisions_pending_key" ON "clearance_product_revisions"("product_id") WHERE "status" = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS "clearance_reports_open_key" ON "clearance_reports"("product_id", "reporter_id") WHERE "status" = 'open';

-- 放宽：warehouse 多认 th（其余跟第 70 轮一字不差）。旧约束删掉、按新的加回，同名，重复执行结果一样
ALTER TABLE "clearance_products" DROP CONSTRAINT IF EXISTS "clearance_products_values_check";
ALTER TABLE "clearance_products" ADD CONSTRAINT "clearance_products_values_check" CHECK (
  "status" IN ('draft', 'pending', 'listed', 'offline')
  AND "unit" IN ('piece', 'box', 'kg')
  AND "warehouse" IN ('yiwu', 'guangzhou', 'th')
  AND ("offline_reason" IS NULL OR "offline_reason" IN ('manual', 'sold_out', 'review_rejected'))
  AND "unit_price_satang" > 0 AND "unit_price_satang" <= 1000000000
  AND "min_order_qty" > 0
  AND "stock" >= 0
  AND "view_count" >= 0
);

-- CHECK（新增）：接口里已经挡过一遍，这里是最后一道
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_products_seller_check') THEN
    ALTER TABLE "clearance_products" ADD CONSTRAINT "clearance_products_seller_check" CHECK (
      ("seller_id" IS NULL
        AND "seller_price_satang" IS NULL AND "location_province" IS NULL
        AND "pickup_address" IS NULL AND "pickup_contact_name" IS NULL AND "pickup_contact_phone" IS NULL
        AND "warehouse" <> 'th')
      OR ("seller_id" IS NOT NULL
        AND "warehouse" = 'th'
        AND ("seller_price_satang" IS NULL OR ("seller_price_satang" > 0 AND "seller_price_satang" <= 1000000000))
        AND ("location_province" IS NULL OR "location_province" IN (
        'bangkok', 'amnat_charoen', 'ang_thong', 'bueng_kan', 'buriram', 'chachoengsao', 'chai_nat', 'chaiyaphum', 'chanthaburi', 
        'chiang_mai', 'chiang_rai', 'chonburi', 'chumphon', 'kalasin', 'kamphaeng_phet', 'kanchanaburi', 'khon_kaen', 'krabi', 'lampang', 
        'lamphun', 'loei', 'lopburi', 'mae_hong_son', 'maha_sarakham', 'mukdahan', 'nakhon_nayok', 'nakhon_pathom', 'nakhon_phanom', 
        'nakhon_ratchasima', 'nakhon_sawan', 'nakhon_si_thammarat', 'nan', 'narathiwat', 'nong_bua_lamphu', 'nong_khai', 'nonthaburi', 
        'pathum_thani', 'pattani', 'phang_nga', 'phatthalung', 'phayao', 'phetchabun', 'phetchaburi', 'phichit', 'phitsanulok', 
        'phra_nakhon_si_ayutthaya', 'phrae', 'phuket', 'prachinburi', 'prachuap_khiri_khan', 'ranong', 'ratchaburi', 'rayong', 'roi_et', 
        'sa_kaeo', 'sakon_nakhon', 'samut_prakan', 'samut_sakhon', 'samut_songkhram', 'saraburi', 'satun', 'sing_buri', 'sisaket', 
        'songkhla', 'sukhothai', 'suphan_buri', 'surat_thani', 'surin', 'tak', 'trang', 'trat', 'ubon_ratchathani', 'udon_thani', 
        'uthai_thani', 'uttaradit', 'yala', 'yasothon'
        ))
        AND ("status" NOT IN ('pending', 'listed') OR (
          "seller_price_satang" IS NOT NULL AND "location_province" IS NOT NULL
          AND "pickup_address" IS NOT NULL AND "pickup_contact_name" IS NOT NULL AND "pickup_contact_phone" IS NOT NULL))
        AND ("status" <> 'listed' OR "unit_price_satang" >= "seller_price_satang"))
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_product_revisions_values_check') THEN
    ALTER TABLE "clearance_product_revisions" ADD CONSTRAINT "clearance_product_revisions_values_check" CHECK (
      "status" IN ('pending', 'approved', 'rejected')
      AND ("status" <> 'rejected' OR "reject_comment" IS NOT NULL)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_seller_settlements_values_check') THEN
    ALTER TABLE "clearance_seller_settlements" ADD CONSTRAINT "clearance_seller_settlements_values_check" CHECK (
      "status" IN ('pending', 'transferred', 'voided')
      AND "qty" > 0
      AND "seller_price_satang" > 0
      AND "amount_satang"::bigint = "qty"::bigint * "seller_price_satang"::bigint
      AND ("status" <> 'transferred' OR ("transferred_by" IS NOT NULL AND "transferred_at" IS NOT NULL))
      AND ("status" <> 'voided' OR "voided_at" IS NOT NULL)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_reports_values_check') THEN
    ALTER TABLE "clearance_reports" ADD CONSTRAINT "clearance_reports_values_check" CHECK (
      "status" IN ('open', 'dismissed', 'actioned')
      AND "reason" IN ('prohibited', 'counterfeit', 'misleading', 'offensive', 'other')
      AND ("note" IS NULL OR char_length("note") <= 500)
    );
  END IF;
END $$;

COMMIT;
