-- 第 87 轮，只新建货源报价单和明细。
BEGIN;
CREATE TABLE IF NOT EXISTS "sourcing_quotes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "company_id" TEXT NOT NULL,
    "quote_no" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL REFERENCES sourcing_inquiries(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    "client_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "total_fen" INTEGER NOT NULL,
    "deposit_percent" INTEGER NOT NULL DEFAULT 30,
    "deposit_fen" INTEGER NOT NULL,
    "balance_fen" INTEGER NOT NULL,
    "delivery_note" TEXT,
    "remark" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" TEXT,
    "void_reason" TEXT,
    "progress" TEXT,
    "tracking_no" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "confirmed_by" TEXT,
    "deposit_paid_at" TIMESTAMP(3),
    "deposit_paid_by" TEXT,
    "ordered_at" TIMESTAMP(3),
    "ordered_by" TEXT,
    "producing_at" TIMESTAMP(3),
    "producing_by" TEXT,
    "left_factory_at" TIMESTAMP(3),
    "left_factory_by" TEXT,
    "in_warehouse_at" TIMESTAMP(3),
    "in_warehouse_by" TEXT,
    "shipped_at" TIMESTAMP(3),
    "shipped_by" TEXT,
    "balance_paid_at" TIMESTAMP(3),
    "balance_paid_by" TEXT,
    CHECK (status IN ('pending','confirmed','voided','expired')),
    CHECK (progress IN ('confirmed','deposit_paid','ordered','producing','left_factory','in_warehouse','shipped')),
    CHECK (status <> 'confirmed' OR progress IS NOT NULL),
    CHECK (total_fen BETWEEN 1 AND 1000000000 AND deposit_percent BETWEEN 0 AND 100),
    CHECK (deposit_fen = (total_fen::bigint * deposit_percent + 50) / 100 AND balance_fen = total_fen - deposit_fen),
    CHECK (char_length(delivery_note) <= 200 AND char_length(remark) <= 1000),
    CHECK (progress NOT IN ('deposit_paid','ordered','producing','left_factory','in_warehouse','shipped') OR deposit_paid_at IS NOT NULL),
    CHECK (progress <> 'shipped' OR balance_paid_at IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS "sourcing_quote_lines" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "quote_id" TEXT NOT NULL REFERENCES sourcing_quotes(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    "sort_order" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "product_id" TEXT REFERENCES sourcing_products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "main_image_url" TEXT,
    "qty" INTEGER NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price_fen" INTEGER NOT NULL,
    "subtotal_fen" INTEGER NOT NULL,
    CHECK (type IN ('product','sample','other')),
    CHECK (sort_order BETWEEN 0 AND 19 AND qty > 0 AND unit_price_fen > 0),
    CHECK (subtotal_fen = qty::bigint * unit_price_fen)
);
CREATE UNIQUE INDEX IF NOT EXISTS sourcing_quotes_company_id_quote_no_key ON sourcing_quotes(company_id,quote_no);
CREATE UNIQUE INDEX IF NOT EXISTS sourcing_quotes_pending_key ON sourcing_quotes(inquiry_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS sourcing_quotes_company_id_client_id_created_at_idx ON sourcing_quotes(company_id,client_id,created_at);
CREATE INDEX IF NOT EXISTS sourcing_quotes_status_expires_at_idx ON sourcing_quotes(status,expires_at);
CREATE INDEX IF NOT EXISTS sourcing_quotes_inquiry_id_idx ON sourcing_quotes(inquiry_id);
CREATE UNIQUE INDEX IF NOT EXISTS sourcing_quote_lines_quote_id_sort_order_key ON sourcing_quote_lines(quote_id,sort_order);
COMMIT;
