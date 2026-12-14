-- Double H App 尾货清仓：询单、询单对话（2026-12-14，尾货清仓第 72 轮，modules/clearance/inquiries.ts）
--
-- 只加不删，不改任何现有的表和数据（用户表、客服对话 cs_conversations / cs_messages 都不动）。两张新表：
--   clearance_inquiries         询单：哪家公司、哪个客户、哪件商品、数量、状态、冻结到期时间、是否已延长过、谁接的单、接单时间、
--                               取消或超时的时间和原因、谁取消的、客户 / 客服最后读到的时间、最近一条消息的时间、建和改的时间
--   clearance_inquiry_messages  询单消息：属于哪张询单、谁发的、发送人角色、发送时的名字（只给后台看）、文字、图片地址、
--                               消息类型（text / bill / system）、关联的账单编号（第 73 轮用，这一轮一律空）、建的时间
--
-- 全部 IF NOT EXISTS / 先查再加，重复执行不会出错。必须排在 20261214_clearance_products 后面（外键指向 clearance_products；目录名按字母排）。
-- ⚠️ 手写迁移，不许用 migrate dev / db push / 影子库 diff 生成。建表、索引、外键照 `prisma migrate diff` 的输出抄的；
--    CHECK 约束 schema.prisma 表达不了，手加（prisma migrate diff 不看 CHECK，不会因此报差异）。

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_inquiries" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "frozen_until" TIMESTAMP(3) NOT NULL,
    "extended" BOOLEAN NOT NULL DEFAULT false,
    "claimed_by" TEXT,
    "claimed_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "close_reason" TEXT,
    "cancelled_by" TEXT,
    "client_read_at" TIMESTAMP(3),
    "staff_read_at" TIMESTAMP(3),
    "last_message_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clearance_inquiries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_inquiry_messages" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "sender_role" TEXT NOT NULL,
    "sender_name" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'text',
    "content" TEXT,
    "image_path" TEXT,
    "bill_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clearance_inquiry_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_inquiries_company_id_status_frozen_until_idx" ON "clearance_inquiries"("company_id", "status", "frozen_until");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_inquiries_product_id_status_idx" ON "clearance_inquiries"("product_id", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_inquiries_company_id_client_id_created_at_idx" ON "clearance_inquiries"("company_id", "client_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_inquiry_messages_inquiry_id_created_at_idx" ON "clearance_inquiry_messages"("inquiry_id", "created_at");

-- AddForeignKey（先查再加，重复执行不报错）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_inquiries_product_id_fkey') THEN
    ALTER TABLE "clearance_inquiries" ADD CONSTRAINT "clearance_inquiries_product_id_fkey"
      FOREIGN KEY ("product_id") REFERENCES "clearance_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_inquiry_messages_inquiry_id_fkey') THEN
    ALTER TABLE "clearance_inquiry_messages" ADD CONSTRAINT "clearance_inquiry_messages_inquiry_id_fkey"
      FOREIGN KEY ("inquiry_id") REFERENCES "clearance_inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- CHECK（schema.prisma 表达不了，手加）：键只认固定几个、数量是正数。接口里已经挡过一遍，这里是最后一道。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_inquiries_values_check') THEN
    ALTER TABLE "clearance_inquiries" ADD CONSTRAINT "clearance_inquiries_values_check" CHECK (
      "status" IN ('open', 'following', 'billed', 'done', 'cancelled', 'expired')
      AND "qty" > 0
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clearance_inquiry_messages_values_check') THEN
    ALTER TABLE "clearance_inquiry_messages" ADD CONSTRAINT "clearance_inquiry_messages_values_check" CHECK (
      "kind" IN ('text', 'bill', 'system')
      AND "sender_role" IN ('client', 'staff', 'admin', 'system')
    );
  END IF;
END $$;
