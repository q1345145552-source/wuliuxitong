-- Double H App 手机推送：设备登记 + 通知开关（2026-12-12，手机推送第 51 轮）
--
-- 只加不删，不改任何现有的表和数据。两张新表：
--   push_devices      一台手机一行：哪家公司的哪位客户、安卓还是苹果、推送地址（全库唯一）、App 语言、App 版本、
--                     登记时的密码指纹、登记时间、最近一次使用时间、还没看的推送条数（第 52 轮加的 unread_count：
--                     这份迁移当时还没上线，直接加在建表语句里；每成功发出一条加一，手机重新登记时清零）。
--   push_preferences  每位客户一行，三个开关：货物状态（默认开）、客服回复（默认开）、上新（默认关）。没有行 = 全按默认。
-- 第 53 轮（这份迁移当时仍未上线，直接加在这里，不另起迁移）再加一张：
--   push_status_log_marks  货物状态推送「处理过的状态记录」：一条状态记录（status_logs.id）一行 + 处理时刻。
--                     靠主键唯一保证每条状态记录只推一次；留 7 天后由后台自己清。跟 status_logs 没有外键，那张表一个字不动。
-- 跟已有的「浏览器系统通知」（cs_push_subscriptions）是两套，那张表一个字不动。
-- 全部 IF NOT EXISTS，重复执行不会出错。必须排在 20261127_wallet_adjustments 后面（目录名按字母排）。
-- ⚠️ 手写迁移，不许用 migrate dev / db push / 影子库 diff 生成。语句照 `prisma migrate diff` 的输出抄的。

-- CreateTable
CREATE TABLE IF NOT EXISTS "push_devices" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'th',
    "app_version" TEXT,
    "password_fp" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unread_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "push_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "push_preferences" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "shipment_status" BOOLEAN NOT NULL DEFAULT true,
    "chat_reply" BOOLEAN NOT NULL DEFAULT true,
    "new_arrivals" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "push_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "push_status_log_marks" (
    "status_log_id" TEXT NOT NULL,
    "handled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_status_log_marks_pkey" PRIMARY KEY ("status_log_id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "push_devices_token_key" ON "push_devices"("token");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "push_devices_company_id_client_id_idx" ON "push_devices"("company_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "push_preferences_company_id_client_id_key" ON "push_preferences"("company_id", "client_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "push_status_log_marks_handled_at_idx" ON "push_status_log_marks"("handled_at");
