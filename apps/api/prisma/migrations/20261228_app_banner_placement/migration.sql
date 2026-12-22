-- 轮播图 / 横幅加「投放位置」（2026-12-22，第 104 轮：网站客户后台首页横幅复用 App 轮播图管理）
--
-- 只加不删，不改任何已有数据：
--   app_banners 加 1 列 placement 投放位置：'app' = Double H App 首页轮播图（原来的全部图都是这个，靠默认值补上），
--     'web_client' = 网站客户后台（/client）首页顶部横幅。非空、默认 'app'。
-- 约束：app_banners_placement_check 只认 'app' / 'web_client'（手加，schema.prisma 表达不了）。
--   link_target 原来没有库级 CHECK，这次也不加：两份跳转清单（packages/shared-types/app-banner-links.ts、web-banner-links.ts）
--   的键不重名（网站的一律 web_ 开头），哪张图能用哪份清单由接口在排队锁里核（modules/app-banners/service.ts）。
--
-- 全部 IF NOT EXISTS / 先查再加，重复执行不会出错。必须排在 20261227_data_sanity_confirmations 后面（目录名按字母排）。
-- ⚠️ 手写迁移，不许用 migrate dev / db push / 影子库 diff 生成。加列照 `prisma migrate diff` 的输出抄的。
BEGIN;

-- AlterTable
ALTER TABLE "app_banners" ADD COLUMN IF NOT EXISTS "placement" TEXT NOT NULL DEFAULT 'app';

-- CHECK（新增）：接口里已经挡过一遍，这里是最后一道
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_banners_placement_check') THEN
    ALTER TABLE "app_banners" ADD CONSTRAINT "app_banners_placement_check" CHECK ("placement" IN ('app', 'web_client'));
  END IF;
END $$;

COMMIT;
