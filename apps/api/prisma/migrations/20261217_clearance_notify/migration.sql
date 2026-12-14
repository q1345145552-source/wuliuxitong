-- Double H App 尾货清仓：上新推送、询单和账单提醒推送的记录（2026-12-15，尾货清仓第 77 轮，modules/clearance/push.ts）
--
-- 只加不删，不改任何现有的表和数据。三张新表：
--   clearance_new_arrivals         待推送的上新：商品审核通过变成上架中时记一行；batch_id 为空 = 还没推
--   clearance_new_arrival_batches  上新推送的一批：件数、只有一件时的商品编号和品名、收件人发到哪一位了、发完的时间
--   clearance_push_marks           「冻结还剩 2 小时」已经提醒过的记号（inq2h:询单编号、bill2h:账单编号），主键唯一 = 只提醒一次
--
-- 全部 IF NOT EXISTS，重复执行不会出错。跟别的表没有外键（商品、询单、账单被删不影响这里）。
-- ⚠️ 手写迁移，不许用 migrate dev / db push / 影子库 diff 生成。建表、索引照 `prisma migrate diff` 的输出抄的。

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_new_arrivals" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "listed_at" TIMESTAMP(3) NOT NULL,
    "batch_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clearance_new_arrivals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_new_arrival_batches" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "product_count" INTEGER NOT NULL,
    "product_id" TEXT,
    "product_name" TEXT,
    "recipient_cursor" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "clearance_new_arrival_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "clearance_push_marks" (
    "mark_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clearance_push_marks_pkey" PRIMARY KEY ("mark_key")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_new_arrivals_company_id_batch_id_idx" ON "clearance_new_arrivals"("company_id", "batch_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "clearance_new_arrival_batches_finished_at_created_at_idx" ON "clearance_new_arrival_batches"("finished_at", "created_at");
