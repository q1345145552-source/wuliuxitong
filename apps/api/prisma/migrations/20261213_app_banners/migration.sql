-- Double H App 首页轮播图（2026-12-13，首页轮播图第 63 轮）
--
-- 只加不删，不改任何现有的表和数据。一张新表：
--   app_banners  一张图一行：哪家公司、图片地址（/images/<文件名>）、排第几、上架还是下架（默认下架）、
--                点了跳到哪（只存固定清单里的键，默认 none = 不跳转）、谁传的、建的时间、最后修改时间、删除时间（空 = 没删）。
-- 删除只记 deleted_at，不删行、不删图片文件。每家公司没删的最多 5 张由接口在排队锁里数（modules/app-banners/service.ts）。
-- 全部 IF NOT EXISTS，重复执行不会出错。必须排在 20261212_push_devices 后面（目录名按字母排）。
-- ⚠️ 手写迁移，不许用 migrate dev / db push / 影子库 diff 生成。语句照 `prisma migrate diff` 的输出抄的。

-- CreateTable
CREATE TABLE IF NOT EXISTS "app_banners" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "image_path" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "link_target" TEXT NOT NULL DEFAULT 'none',
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "app_banners_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "app_banners_company_id_sort_order_idx" ON "app_banners"("company_id", "sort_order");
