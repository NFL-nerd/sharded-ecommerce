const express = require('express');
const cfg = require('../config');
const { queryShard, scatter } = require('../db');
const { shardFor } = require('../shardRouter');
const { HttpError } = require('../lib/errors');
const { nextId } = require('../lib/ids');

const router = express.Router();
const COLS = 'id, name, email, city, balance, created_at';

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'BAD_ID', 'id harus bilangan bulat positif');
  return id;
}

// ---------------------------------------------------------------------
// QUERY SATU SHARD: lokasi pelanggan dihitung dari kunci shard (customer_id)
// GET /customers/:id
// ---------------------------------------------------------------------
router.get('/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const shard = shardFor(id, cfg.shardCount);
  const rows = await queryShard(shard, `SELECT ${COLS} FROM customers WHERE id = $1`, [id]);
  if (rows.length === 0) throw new HttpError(404, 'NOT_FOUND', `customer ${id} tidak ditemukan`, { shard: shard + 1 });
  res.json({ data: rows[0], meta: { shard: shard + 1, strategy: 'single-shard' } });
});

// Riwayat pesanan: tetap SATU shard karena orders co-located dengan customer
// dan products direplikasi -> join sepenuhnya lokal.
router.get('/:id/orders', async (req, res) => {
  const id = parseId(req.params.id);
  const shard = shardFor(id, cfg.shardCount);
  const rows = await queryShard(
    shard,
    `SELECT o.id, o.status, o.total, o.created_at,
            json_agg(json_build_object('productId', p.id, 'name', p.name, 'qty', oi.qty, 'unitPrice', oi.unit_price)
                     ORDER BY p.id) AS items
       FROM orders o
       JOIN order_items oi ON oi.order_id = o.id
       JOIN products p     ON p.id = oi.product_id
      WHERE o.customer_id = $1
      GROUP BY o.id
      ORDER BY o.created_at DESC
      LIMIT 50`,
    [id]
  );
  res.json({ data: rows, meta: { shard: shard + 1, strategy: 'single-shard (co-located join)' } });
});

// ---------------------------------------------------------------------
// SCATTER-GATHER: daftar pelanggan diurutkan berdasarkan id (keyset pagination)
// GET /customers?limit=20&after=0&city=Bandung&strict=false
//  - setiap shard mengembalikan maksimal `limit` baris terkecil > after
//  - router menggabungkan (merge), mengurutkan, lalu memotong ke `limit`
//  - strict=false (default): shard mati -> hasil parsial (memilih Availability)
//  - strict=true            : shard mati -> 503 (memilih Consistency)
// ---------------------------------------------------------------------
router.get('/', async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit || '20', 10) || 20, 1), 100);
  const after = Math.max(parseInt(req.query.after || '0', 10) || 0, 0);
  const strict = req.query.strict === 'true';
  const params = [after, limit];
  let where = 'id > $1';
  if (req.query.city) {
    params.push(String(req.query.city));
    where += ` AND city = $${params.length}`;
  }
  const { ok, failed, tookMs } = await scatter(
    `SELECT ${COLS} FROM customers WHERE ${where} ORDER BY id LIMIT $2`,
    params
  );
  if (ok.length === 0 || (strict && failed.length)) {
    throw new HttpError(503, 'SHARDS_UNAVAILABLE', 'tidak semua shard dapat dihubungi', { failedShards: failed });
  }
  const merged = ok.flatMap((r) => r.rows).sort((a, b) => a.id - b.id).slice(0, limit);
  res.json({
    data: merged,
    meta: {
      strategy: 'scatter-gather',
      shardsQueried: cfg.shardCount,
      shardsOk: ok.map((r) => r.shard + 1),
      failedShards: failed,
      partial: failed.length > 0,
      nextCursor: merged.length ? merged[merged.length - 1].id : null,
      tookMs,
    },
  });
});

// Tambah pelanggan baru: ID global dibuat aplikasi, lalu diarahkan ke shard-nya
router.post('/', async (req, res) => {
  const { name, email, city, balance = 0 } = req.body || {};
  if (!name || !email || !city) throw new HttpError(400, 'BAD_REQUEST', 'name, email, city wajib diisi');
  const id = nextId();
  const shard = shardFor(id, cfg.shardCount);
  const rows = await queryShard(
    shard,
    `INSERT INTO customers(id, name, email, city, balance) VALUES ($1,$2,$3,$4,$5) RETURNING ${COLS}`,
    [id, name, email, city, Number(balance)]
  );
  res.status(201).json({ data: rows[0], meta: { shard: shard + 1 } });
});

module.exports = router;
