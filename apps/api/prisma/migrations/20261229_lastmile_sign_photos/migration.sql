-- 补传的签收图（2026-12-24 老板「签收图也可以多张」→「改」）：只新增一张表，不动已有表、不搬老图。
-- 第一张还在 admin_lastmile_orders.sign_product_image_base64；这里只放补传的（生图 bytea），作废不真删（voided_at）。
-- 删派送单行时一起删（外键 ON DELETE CASCADE，跟原来删行连图一起删一样）。

-- CreateTable
CREATE TABLE "admin_lastmile_sign_photos" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "lastmile_order_id" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "was_main" BOOLEAN NOT NULL DEFAULT false,
    "uploaded_by" TEXT,
    "uploaded_by_name" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" TEXT,
    "voided_by_name" TEXT,

    CONSTRAINT "admin_lastmile_sign_photos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "admin_lastmile_sign_photos_lastmile_order_id_created_at_idx" ON "admin_lastmile_sign_photos"("lastmile_order_id", "created_at");

-- AddForeignKey
ALTER TABLE "admin_lastmile_sign_photos" ADD CONSTRAINT "admin_lastmile_sign_photos_lastmile_order_id_fkey" FOREIGN KEY ("lastmile_order_id") REFERENCES "admin_lastmile_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

