-- Double H App 尾货清仓：采购账单、账单明细、公司收款账户（2026-12-14，尾货清仓第 73 轮，modules/clearance/bills.ts）
--
-- 只加不删，不改任何现有的表和数据（钱包、余额、充值、财务、bills 这些表一概不碰；询单、询单消息表的结构也不动）。三张新表：
--   clearance_bills             采购账单：哪家公司、账单号（DHC-年月日-三位流水，同一家公司里唯一）、哪个客户、状态、总价（萨当整数）、
--                               确认截止时间、谁出的、出单时间、确认时间、作废时间 / 原因 / 谁作废的、失效时间、是否已收款 / 谁记的 / 记的时间、
--                               出单时抄下来的收款账户（银行、户名、账号）、改的时间
--   clearance_bill_items        账单明细：属于哪张账单、哪张询单、哪件商品、数量、单价（萨当）、单位、小计、出单时的品名和主图地址、排第几、建的时间
--   clearance_payment_accounts  公司收款账户：每家公司一条（银行名、户名、账号、谁改的、改的时间）
--
-- 全部 IF NOT EXISTS / 先查再加，重复执行不会出错。必须排在 20261215_clearance_inquiries 后面（外键指向询单表、商品表；目录名按字母排）。
-- ⚠️ 手写迁移，不许用 migrate dev / db push / 影子库 diff 生成。建表、索引、外键照 `prisma migrate diff` 的输出抄的；
--    CHECK 约束 schema.prisma 表达不了，手加（prisma migrate diff 不看 CHECK，不会因此报差异）。

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_bills" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "bill_no" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "total_satang" INTEGER NOT NULL,
    "confirm_deadline" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_at" TIMESTAMP(3),
    "voided_at" TIMESTAMP(3),
    "void_reason" TEXT,
    "voided_by" TEXT,
    "expired_at" TIMESTAMP(3),
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "paid_by" TEXT,
    "paid_at" TIMESTAMP(3),
    "pay_bank_name" TEXT NOT NULL,
    "pay_account_name" TEXT NOT NULL,
    "pay_account_no" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clearance_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_bill_items" (
    "id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "unit_price_satang" INTEGER NOT NULL,
    "unit" TEXT NOT NULL,
    "subtotal_satang" INTEGER NOT NULL,
    "product_name" TEXT NOT NULL,
    "main_image_url" TEXT,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clearance_bill_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_payment_accounts" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_no" TEXT NOT NULL,
    "updated_by" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clearance_payment_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_bills_company_id_client_id_created_at_idx" ON "clearance_bills"("company_id", "client_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_bills_company_id_status_confirm_deadline_idx" ON "clearance_bills"("company_id", "status", "confirm_deadline");

-- CreateIndex（同一家公司里账单号唯一）
CREATE UNIQUE INDEX IF NOT EXISTS "clearance_bills_company_id_bill_no_key" ON "clearance_bills"("company_id", "bill_no");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_bill_items_inquiry_id_idx" ON "clearance_bill_items"("inquiry_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_bill_items_product_id_idx" ON "clearance_bill_items"("product_id");

-- CreateIndex（一张询单在同一张账单里只有一行）
CREATE UNIQUE INDEX IF NOT EXISTS "clearance_bill_items_bill_id_inquiry_id_key" ON "clearance_bill_items"("bill_id", "inquiry_id");

-- CreateIndex（每家公司一条收款账户）
CREATE UNIQUE INDEX IF NOT EXISTS "clearance_payment_accounts_company_id_key" ON "clearance_payment_accounts"("company_id");

-- AddForeignKey（先查再加，重复执行不报错）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_bill_items_bill_id_fkey') THEN
    ALTER TABLE "clearance_bill_items" ADD CONSTRAINT "clearance_bill_items_bill_id_fkey"
      FOREIGN KEY ("bill_id") REFERENCES "clearance_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_bill_items_inquiry_id_fkey') THEN
    ALTER TABLE "clearance_bill_items" ADD CONSTRAINT "clearance_bill_items_inquiry_id_fkey"
      FOREIGN KEY ("inquiry_id") REFERENCES "clearance_inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_bill_items_product_id_fkey') THEN
    ALTER TABLE "clearance_bill_items" ADD CONSTRAINT "clearance_bill_items_product_id_fkey"
      FOREIGN KEY ("product_id") REFERENCES "clearance_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- CHECK（schema.prisma 表达不了，手加）：状态只认四个、金额和数量是正数、小计 = 数量 × 单价（按 bigint 乘，不会溢出）、单位只认三个。
-- 接口里已经挡过一遍，这里是最后一道。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_bills_values_check') THEN
    ALTER TABLE "clearance_bills" ADD CONSTRAINT "clearance_bills_values_check" CHECK (
      "status" IN ('pending', 'confirmed', 'voided', 'expired')
      AND "total_satang" > 0
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_bill_items_values_check') THEN
    ALTER TABLE "clearance_bill_items" ADD CONSTRAINT "clearance_bill_items_values_check" CHECK (
      "qty" > 0
      AND "unit_price_satang" > 0
      AND "subtotal_satang"::bigint = "qty"::bigint * "unit_price_satang"::bigint
      AND "unit" IN ('piece', 'box', 'kg')
    );
  END IF;
END $$;
