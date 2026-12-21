-- 录入「数不太正常」提醒（2026-12-22 老板）：录入员点「我核对过，确实是这个数」时记一条（谁、什么时候、哪张单 / 哪个柜、当时的提醒）。
-- 只新增一张表，不动已有表；不挂外键（单 / 柜删了记录照样留着）。

-- CreateTable
CREATE TABLE "data_sanity_confirmations" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "issues" JSONB NOT NULL,
    "sanity_key" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "actor_name" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_sanity_confirmations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "data_sanity_confirmations_company_id_target_type_target_id_idx" ON "data_sanity_confirmations"("company_id", "target_type", "target_id");

-- CreateIndex
CREATE INDEX "data_sanity_confirmations_company_id_created_at_idx" ON "data_sanity_confirmations"("company_id", "created_at");
