const express = require('express');
const cfg = require('../config');
const { queryShard } = require('../db');
const { HttpError } = require('../lib/errors');
const { runDistributed } = require('../tx/twoPhaseCommit');

const router = express.Router();
const COLS = 'id, name, category, price, stock, version, updated_at';

// ---------------------------------------------------------------------
// BACA DARI REPLIKA: products ada di setiap shard. Bacaan disebar
// round-robin; bila replika yang dipilih mati, otomatis pindah ke replika
// berikutnya (failover) -> read tetap tersedia selama >= 1 shard hidup.
// ---------------------------------------------------------------------
let rr = 0;
async function readFromAnyReplica(sql, params) {
  const start = rr++ % cfg.shardCount;
  const tried = [];
  for (let k = 0; k < cfg.shardCount; k++) {
    const idx = (start + k) % cfg.shardCount;
    try {
      const rows = await queryShard(idx, sql, params);
      return { rows, servedBy: idx + 1, failedOver: tried };
    } catch (err) {
      if (err.status !== 503) throw err;
      tried.push(idx + 1);
    }
  }
  throw new HttpError(503, 'NO_REPLICA', 'tidak ada replika products yang tersedia', { tried });
}

// GET /products?limit=20&offset=0&category=Elektronik
router.get('/', async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit || '20', 10) || 20, 1), 200);
  const offset = Math.max(parseInt(req.query.offset || '0', 10) || 0, 0);
  const params = [limit, offset];
  let where = '';
  if (req.query.category) {
    params.push(String(req.query.category));
    where = `WHERE category = $3`;
  }
  const r = await readFromAnyReplica(`SELECT ${COLS} FROM products ${where} ORDER BY id LIMIT $1 OFFSET $2`, params);
  res.json({ data: r.rows, meta: { strategy: 'replica read (round-robin)', servedBy: r.servedBy, failedOver: r.failedOver } });
});

router.get('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const r = await readFromAnyReplica(`SELECT ${COLS} FROM products WHERE id = $1`, [id]);
  if (!r.rows.length) throw new HttpError(404, 'NOT_FOUND', `product ${id} tidak ditemukan`);
  res.json({ data: r.rows[0], meta: { servedBy: r.servedBy, failedOver: r.failedOver } });
});

// Cek konsistensi replika: bandingkan version/price/stock di semua shard
router.get('/:id/replicas', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const out = await Promise.all(
    Array.from({ length: cfg.shardCount }, (_, i) =>
      queryShard(i, `SELECT ${COLS} FROM products WHERE id = $1`, [id])
        .then((rows) => ({ shard: i + 1, row: rows[0] || null }))
        .catch((err) => ({ shard: i + 1, error: err.message }))
    )
  );
  const versions = new Set(out.filter((o) => o.row).map((o) => `${o.row.version}|${o.row.price}|${o.row.stock}`));
  res.json({ data: out, meta: { consistent: versions.size <= 1 } });
});

// ---------------------------------------------------------------------
// TULIS KE SEMUA REPLIKA via 2PC (write-all): semua replika berubah
// bersamaan atau tidak sama sekali. Konsekuensi: jika ada 1 shard mati,
// update ditolak (memilih Consistency daripada Availability).
// PUT /products/:id  { price?, stock? }
// ---------------------------------------------------------------------
router.put('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { price, stock } = req.body || {};
  if (price === undefined && stock === undefined) throw new HttpError(400, 'BAD_REQUEST', 'isi price dan/atau stock');
  const steps = Array.from({ length: cfg.shardCount }, (_, i) => ({
    shard: i,
    work: async (client) => {
      const r = await client.query(
        `UPDATE products SET price = COALESCE($2, price), stock = COALESCE($3, stock),
                version = version + 1, updated_at = now()
          WHERE id = $1`,
        [id, price ?? null, stock ?? null]
      );
      if (r.rowCount === 0) throw new HttpError(404, 'NOT_FOUND', `product ${id} tidak ditemukan`);
    },
  }));
  // Konfigurasi 1 shard -> otomatis transaksi lokal biasa (1PC)
  const result = await runDistributed({ type: 'PRODUCT_UPDATE', steps, payload: { id, price, stock }, simulate: req.query.simulate });
  res.json({ data: result });
});

module.exports = router;
