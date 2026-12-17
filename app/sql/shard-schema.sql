-- =====================================================================
-- Skema SETIAP shard (shard1, shard2, shard3). Semua shard punya skema
-- yang sama; yang berbeda hanya ISI datanya.
--
--   customers, orders, order_items, wallet_ledger -> FRAGMENTASI HORIZONTAL
--       (di-shard dengan kunci customer_id, orders & items ikut customer-nya
--        = co-location, sehingga join customer-order selalu lokal)
--   products                                     -> DIREPLIKASI PENUH
--       (tabel referensi kecil & read-heavy; ada di setiap shard supaya
--        join order_items -> products tidak pernah lintas shard)
-- =====================================================================

CREATE TABLE IF NOT EXISTS customers (
    id          BIGINT PRIMARY KEY,                 -- kunci shard
    name        TEXT        NOT NULL,
    email       TEXT        NOT NULL,
    city        TEXT        NOT NULL,
    balance     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),  -- saldo dompet
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customers_city ON customers(city);

CREATE TABLE IF NOT EXISTS products (                -- tabel replika
    id          INT PRIMARY KEY,
    name        TEXT        NOT NULL,
    category    TEXT        NOT NULL,
    price       NUMERIC(12,2) NOT NULL CHECK (price >= 0),
    stock       INT         NOT NULL CHECK (stock >= 0),
    version     INT         NOT NULL DEFAULT 1,    -- naik setiap update; dipakai cek konsistensi replika
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);

CREATE TABLE IF NOT EXISTS orders (
    id          BIGINT PRIMARY KEY,
    customer_id BIGINT      NOT NULL REFERENCES customers(id),  -- FK lokal (co-located)
    status      TEXT        NOT NULL DEFAULT 'PAID',
    total       NUMERIC(14,2) NOT NULL,
    txid        TEXT,                                -- id transaksi terdistribusi (jika lewat 2PC)
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);

CREATE TABLE IF NOT EXISTS order_items (
    order_id    BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id  INT    NOT NULL REFERENCES products(id),        -- FK ke replika lokal
    qty         INT    NOT NULL CHECK (qty > 0),
    unit_price  NUMERIC(12,2) NOT NULL,
    PRIMARY KEY (order_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items(product_id);

-- Jejak mutasi saldo (debit/kredit). Dipakai untuk membuktikan atomisitas 2PC.
CREATE TABLE IF NOT EXISTS wallet_ledger (
    id          BIGSERIAL PRIMARY KEY,
    txid        TEXT        NOT NULL,
    customer_id BIGINT      NOT NULL REFERENCES customers(id),
    amount      NUMERIC(14,2) NOT NULL,             -- negatif = debit, positif = kredit
    note        TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ledger_txid ON wallet_ledger(txid);
