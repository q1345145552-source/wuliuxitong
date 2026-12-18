CREATE TABLE "origin_transfers" (
  "id" TEXT PRIMARY KEY,
  "company_id" TEXT NOT NULL,
  "shipment_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "tracking_no" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "warehouse_id" TEXT NOT NULL,
  "package_count" INTEGER NOT NULL CHECK (package_count > 0),
  "method" TEXT NOT NULL CHECK (method IN ('pickup', 'carrier', 'forward')),
  "reason" TEXT NOT NULL,
  "destination" TEXT NOT NULL,
  "instruction" TEXT NOT NULL,
  "state" TEXT NOT NULL CHECK (state IN ('pending', 'withdrawn', 'completed')),
  "requested_at" TIMESTAMP(3) NOT NULL,
  "requested_by" TEXT NOT NULL,
  "resolved_at" TIMESTAMP(3),
  "resolved_by" TEXT,
  "carrier" TEXT,
  "external_no" TEXT,
  "proof" BYTEA,
  "hold_checked_at" TIMESTAMP(3),
  "has_surcharges" BOOLEAN,
  CHECK ((state = 'pending') = (resolved_at IS NULL) AND (resolved_at IS NULL) = (resolved_by IS NULL)),
  CHECK (state <> 'completed' OR (proof IS NOT NULL AND has_surcharges IS NOT NULL AND hold_checked_at IS NOT NULL
         AND (method = 'pickup' OR (carrier IS NOT NULL AND external_no IS NOT NULL))))
);
CREATE UNIQUE INDEX "origin_transfers_active_key" ON "origin_transfers" (shipment_id) WHERE state <> 'withdrawn';
CREATE INDEX "origin_transfers_company_id_shipment_id_requested_at_idx" ON "origin_transfers" (company_id, shipment_id, requested_at);
