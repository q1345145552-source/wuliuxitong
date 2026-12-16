-- 只记录含货源的批次。旧批次、纯尾货批次不需要补行。
CREATE TABLE IF NOT EXISTS "sourcing_arrival_batches" (
    "batch_id" TEXT PRIMARY KEY,
    "sourcing_count" INTEGER NOT NULL
);
