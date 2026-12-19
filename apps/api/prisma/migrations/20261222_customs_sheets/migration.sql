-- CreateTable
CREATE TABLE "customs_sheet_revisions" (
    "company_id" TEXT NOT NULL,
    "container_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "author_id" TEXT NOT NULL,
    "author_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT NOT NULL,
    "source_hash" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "customs_sheet_revisions_pkey" PRIMARY KEY ("company_id","container_id","version")
);

-- CreateTable
CREATE TABLE "customs_sheet_photos" (
    "company_id" TEXT NOT NULL,
    "container_id" TEXT NOT NULL,
    "image_id" TEXT NOT NULL,
    "content" BYTEA NOT NULL,

    CONSTRAINT "customs_sheet_photos_pkey" PRIMARY KEY ("company_id","container_id","image_id")
);
