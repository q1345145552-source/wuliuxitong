-- 预装柜清单（2026-12-20 老板：先做清单、再装柜；同一票货预装中的清单加起来不超过还剩的箱数）。
-- 只新增两张表，不动已有表的列；外键：清单 → 柜子（柜删了置空）、清单明细 → 清单 / 运单（删了跟着删）。

-- CreateTable
CREATE TABLE "container_preloads" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "preload_no" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "transport_mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "note" TEXT NOT NULL DEFAULT '',
    "container_id" TEXT,
    "created_by_id" TEXT NOT NULL,
    "created_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),
    "closed_by_id" TEXT,
    "closed_by_name" TEXT,

    CONSTRAINT "container_preloads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "container_preload_items" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "preload_id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "pieces" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "container_preload_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "container_preloads_preload_no_key" ON "container_preloads"("preload_no");

-- CreateIndex
CREATE INDEX "container_preloads_company_id_status_idx" ON "container_preloads"("company_id", "status");

-- CreateIndex
CREATE INDEX "container_preload_items_company_id_shipment_id_idx" ON "container_preload_items"("company_id", "shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "container_preload_items_preload_id_shipment_id_key" ON "container_preload_items"("preload_id", "shipment_id");

-- AddForeignKey
ALTER TABLE "container_preloads" ADD CONSTRAINT "container_preloads_container_id_fkey" FOREIGN KEY ("container_id") REFERENCES "containers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "container_preload_items" ADD CONSTRAINT "container_preload_items_preload_id_fkey" FOREIGN KEY ("preload_id") REFERENCES "container_preloads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "container_preload_items" ADD CONSTRAINT "container_preload_items_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

