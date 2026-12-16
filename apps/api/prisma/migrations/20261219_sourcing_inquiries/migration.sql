-- 第 86 轮。仅建货源询价和消息，重复执行安全。
BEGIN;
CREATE TABLE IF NOT EXISTS "sourcing_inquiries" (
    "id" TEXT PRIMARY KEY,
    "company_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "product_id" TEXT REFERENCES "sourcing_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "qty" INTEGER CHECK ("qty" > 0),
    "description" TEXT CHECK (char_length("description") <= 1000),
    "status" TEXT NOT NULL DEFAULT 'open' CHECK ("status" IN ('open','following','quoted','done','cancelled')),
    "claimed_by" TEXT,
    "claimed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "cancelled_by" TEXT,
    "client_read_at" TIMESTAMP(3),
    "staff_read_at" TIMESTAMP(3),
    "last_message_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT sourcing_inquiries_type_check CHECK (
      ("type" = 'product' AND product_id IS NOT NULL AND qty IS NOT NULL) OR
      ("type" = 'find' AND product_id IS NULL AND description IS NOT NULL AND btrim(description) <> '')
    )
);
CREATE INDEX IF NOT EXISTS sourcing_inquiries_company_id_status_last_message_at_idx ON sourcing_inquiries(company_id,status,last_message_at);
CREATE INDEX IF NOT EXISTS sourcing_inquiries_company_id_client_id_created_at_idx ON sourcing_inquiries(company_id,client_id,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS sourcing_inquiries_active_product_key ON sourcing_inquiries(company_id,client_id,product_id)
  WHERE status IN ('open','following','quoted') AND product_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS "sourcing_inquiry_messages" (
    "id" TEXT PRIMARY KEY,
    "company_id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL REFERENCES "sourcing_inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "sender_id" TEXT NOT NULL,
    "sender_role" TEXT NOT NULL CHECK ("sender_role" IN ('client','staff','admin','system')),
    "sender_name" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'text' CHECK ("kind" IN ('text','quote','system')),
    "content" TEXT,
    "image_path" TEXT,
    "quote_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS sourcing_inquiry_messages_inquiry_id_created_at_idx ON sourcing_inquiry_messages(inquiry_id,created_at);
COMMIT;
