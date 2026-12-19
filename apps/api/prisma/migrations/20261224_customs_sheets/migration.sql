-- 报关资料版本 / 配图留档（2026-12-16 Codex 建，2026-12-20 Claude 改成同时挂柜子和预装柜清单：sheet_kind = container | preload）。
-- 只新增两张表，不动已有表。原名 20261222_customs_sheets，合主线时改名排到已上线的迁移后面。

-- CreateTable
CREATE TABLE "customs_sheet_revisions" (
    "company_id" TEXT NOT NULL,
    "sheet_kind" TEXT NOT NULL,
    "sheet_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "author_id" TEXT NOT NULL,
    "author_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT NOT NULL,
    "source_hash" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "customs_sheet_revisions_pkey" PRIMARY KEY ("company_id","sheet_kind","sheet_id","version")
);

-- CreateTable
CREATE TABLE "customs_sheet_photos" (
    "company_id" TEXT NOT NULL,
    "sheet_kind" TEXT NOT NULL,
    "sheet_id" TEXT NOT NULL,
    "image_id" TEXT NOT NULL,
    "content" BYTEA NOT NULL,

    CONSTRAINT "customs_sheet_photos_pkey" PRIMARY KEY ("company_id","sheet_kind","sheet_id","image_id")
);

