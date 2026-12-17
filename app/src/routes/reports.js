// =====================================================================
// AGREGASI LINTAS SHARD (scatter-gather + merge parsial)
// Setiap shard menghitung agregat PARSIAL (SUM, COUNT), lalu router
// menggabungkannya. Rata-rata dihitung dari SUM/COUNT gabungan, BUKAN
// rata-rata dari rata-rata (yang salah bila ukuran shard berbeda).
// =====================================================================
const express = require('express');
const cfg = require('../config');
const { scatter } = require('../db');
const { HttpError } = require('../lib/errors');

const router = express.Router();

function meta(ok, failed, tookMs, extra = {}) {
  return {
    strategy: 'scatter-gather aggregation',
    shardsQueried: cfg.shardCount,
    shardsOk: ok.map((r) => r.shard + 1),
    failedShards: failed,
    partial: failed.length > 0,
    tookMs,
    ...extra,
  };
}

function guard(req, ok, failed) {
  if (ok.length === 0 || (req.query.strict === 'true' && failed.length)) {
    throw new HttpError(503, 'SHARDS_UNAVAILABLE', 'agregasi membutuhkan semua shard', { failedShards: failed });
  }
}

const round2 = (x) => Math.round(x * 100) / 100;

// Ringkasan global + distribusi data per shard
router.get('/summary', async (req, res) => {
  const { ok, failed, tookMs } = await scatter(`
    SELECT (SELECT count(*) FROM customers)            AS customers,
           (SELECT coalesce(sum(balance),0) FROM customers) AS total_balance,
           (SELECT count(*) FROM orders)               AS orders,
           (SELECT coalesce(sum(total),0) FROM orders) AS revenue,
           (SELECT count(*) FROM products)             AS products_replica_rows`);
  guard(req, ok, failed);
  const perShard = ok.map((r) => ({ shard: r.shard + 1, ...r.rows[0] }));
  const total = perShard.reduce(
    (a, s) => ({
      customers: a.customers + s.customers,
      totalBalance: round2(a.totalBalance + s.total_balance),
      orders: a.orders + s.orders,
      revenue: round2(a.revenue + s.revenue),
    }),
    { customers: 0, totalBalance: 0, orders: 0, revenue: 0 }
  );
  total.avgOrderValue = total.orders ? round2(total.revenue / total.orders) : 0;
  total.distinctProducts = perShard[0]?.products_replica_rows ?? 0; // replika -> jangan dijumlahkan
  res.json({ data: { total, perShard }, meta: meta(ok, failed, tookMs) });
});

// Penjualan per kategori: SUM & COUNT per shard -> dijumlahkan
router.get('/sales-by-category', async (req, res) => {
  const { ok, failed, tookMs } = await scatter(`
    SELECT p.category,
           count(DISTINCT o.id)              AS orders,
           sum(oi.qty)                       AS units,
           sum(oi.qty * oi.unit_price)       AS revenue
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      JOIN products p     ON p.id = oi.product_id
     GROUP BY p.category`);
  guard(req, ok, failed);
  const acc = new Map();
  for (const { rows } of ok) {
    for (const r of rows) {
      const a = acc.get(r.category) || { category: r.category, orders: 0, units: 0, revenue: 0 };
      a.orders += r.orders; // aman dijumlahkan: satu order hanya ada di satu shard
      a.units += r.units;
      a.revenue += r.revenue;
      acc.set(r.category, a);
    }
  }
  const data = [...acc.values()]
    .map((a) => ({ ...a, revenue: round2(a.revenue), avgUnitPrice: round2(a.revenue / a.units) }))
    .sort((x, y) => y.revenue - x.revenue);
  res.json({ data, meta: meta(ok, failed, tookMs) });
});

// Pelanggan per kota: COUNT & SUM(balance) -> AVG global yang benar
router.get('/customers-by-city', async (req, res) => {
  const { ok, failed, tookMs } = await scatter(
    `SELECT city, count(*) AS customers, sum(balance) AS balance_sum FROM customers GROUP BY city`
  );
  guard(req, ok, failed);
  const acc = new Map();
  for (const { rows } of ok) {
    for (const r of rows) {
      const a = acc.get(r.city) || { city: r.city, customers: 0, balanceSum: 0 };
      a.customers += r.customers;
      a.balanceSum += r.balance_sum;
      acc.set(r.city, a);
    }
  }
  const data = [...acc.values()]
    .map((a) => ({ city: a.city, customers: a.customers, avgBalance: round2(a.balanceSum / a.customers) }))
    .sort((x, y) => y.customers - x.customers);
  res.json({ data, meta: meta(ok, failed, tookMs) });
});

// Top-N produk terlaris. Catatan: setiap shard harus mengirim total SEMUA
// produk (bukan top-N lokal), karena top-N lokal belum tentu top-N global.
router.get('/top-products', async (req, res) => {
  const n = Math.min(parseInt(req.query.limit || '10', 10) || 10, 50);
  const { ok, failed, tookMs } = await scatter(`
    SELECT oi.product_id, p.name, p.category, sum(oi.qty) AS units, sum(oi.qty * oi.unit_price) AS revenue
      FROM order_items oi JOIN products p ON p.id = oi.product_id
     GROUP BY oi.product_id, p.name, p.category`);
  guard(req, ok, failed);
  const acc = new Map();
  for (const { rows } of ok) {
    for (const r of rows) {
      const a = acc.get(r.product_id) || { productId: r.product_id, name: r.name, category: r.category, units: 0, revenue: 0 };
      a.units += r.units;
      a.revenue += r.revenue;
      acc.set(r.product_id, a);
    }
  }
  const data = [...acc.values()]
    .sort((x, y) => y.units - x.units || y.revenue - x.revenue)
    .slice(0, n)
    .map((a) => ({ ...a, revenue: round2(a.revenue) }));
  res.json({ data, meta: meta(ok, failed, tookMs) });
});

module.exports = router;
