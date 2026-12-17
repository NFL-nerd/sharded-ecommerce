-- =====================================================================
-- Database KOORDINATOR transaksi (bukan shard). Menyimpan log keputusan
-- 2PC secara durable, supaya transaksi yang "menggantung" (in-doubt)
-- bisa diselesaikan oleh proses recovery setelah crash.
-- =====================================================================
CREATE TABLE IF NOT EXISTS tx_log (
    txid         TEXT PRIMARY KEY,
    type         TEXT        NOT NULL,            -- TRANSFER | CHECKOUT | PRODUCT_UPDATE
    status       TEXT        NOT NULL,            -- PREPARING | COMMITTING | COMMITTED | ABORTING | ABORTED
    participants INT[]       NOT NULL,            -- nomor shard (1-based) yang ikut
    payload      JSONB,
    reason       TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tx_log_status ON tx_log(status);
