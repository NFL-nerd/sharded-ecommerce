const express = require('express');
const cfg = require('../config');
const { coordinator } = require('../db');
const { shardFor } = require('../shardRouter');
const { HttpError } = require('../lib/errors');
const { nextId } = require('../lib/ids');
const { runDistributed, recover } = require('../tx/twoPhaseCommit');

const router = express.Router();
const SIMULATIONS = ['crash_after_prepare', 'crash_after_decision', 'fail_on_last_shard'];

function simulateParam(req) {
  const s = req.query.simulate || req.body?.simulate;
  if (!s) return undefined;
  if (!SIMULATIONS.includes(s)) throw new HttpError(400, 'BAD_SIMULATION', `simulate harus salah satu: ${SIMULATIONS.join(', ')}`);
  return s;
}

// ---------------------------------------------------------------------
// TRANSAKSI LINTAS SHARD #1: transfer saldo dompet antar pelanggan
// POST /transfers { fromId, toId, amount }   ?simulate=...
// Debit di shard pengirim + kredit di shard penerima, atomik via 2PC.
// ---------------------------------------------------------------------
router.post('/transfers', async (req, res) => {
  const fromId = Number(req.body?.fromId);
  const toId = Number(req.body?.toId);
  const amount = Number(req.body?.amount);
  if (!fromId || !toId || fromId === toId) throw new HttpError(400, 'BAD_REQUEST', 'fromId dan toId wajib & berbeda');
  if (!(amount > 0)) throw new HttpError(400, 'BAD_REQUEST', 'amount harus > 0');
  const fromShard = shardFor(fromId, cfg.shardCount);
  const toShard = shardFor(toId, cfg.shardCount);

  const steps = [
    {
      shard: fromShard,
      work: async (client, txid) => {
        const r = await client.query(
          `UPDATE customers SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING balance`,
          [fromId, amount]
        );
        if (r.rowCount === 0) {
          const exists = await client.query('SELECT balance FROM customers WHERE id=$1', [fromId]);
          if (!exists.rowCount) throw new HttpError(404, 'NOT_FOUND', `pengirim ${fromId} tidak ditemukan`);
          throw new HttpError(409, 'INSUFFICIENT_FUNDS', `saldo ${fromId} tidak cukup (${exists.rows[0].balance})`);
        }
        await client.query(`INSERT INTO wallet_ledger(txid, customer_id, amount, note) VALUES ($1,$2,$3,$4)`,
          [txid, fromId, -amount, `transfer ke ${toId}`]);
      },
    },
    {
      shard: toShard,
      work: async (client, txid) => {
        const r = await client.query(`UPDATE customers SET balance = balance + $2 WHERE id = $1`, [toId, amount]);
        if (r.rowCount === 0) throw new HttpError(404, 'NOT_FOUND', `penerima ${toId} tidak ditemukan`);
        await client.query(`INSERT INTO wallet_ledger(txid, customer_id, amount, note) VALUES ($1,$2,$3,$4)`,
          [txid, toId, amount, `transfer dari ${fromId}`]);
      },
    },
  ];
  const result = await runDistributed({
    type: 'TRANSFER', steps, payload: { fromId, toId, amount }, simulate: simulateParam(req),
  });
  res.json({ data: { ...result, fromShard: fromShard + 1, toShard: toShard + 1 } });
});

// ---------------------------------------------------------------------
// TRANSAKSI LINTAS SHARD #2: checkout pesanan
// POST /orders { customerId, items: [{productId, qty}] }
//  - shard pelanggan : kurangi saldo, simpan order + item
//  - SEMUA shard     : kurangi stok di replika products (agar replika tetap identik)
// ---------------------------------------------------------------------
router.post('/orders', async (req, res) => {
  const customerId = Number(req.body?.customerId);
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (!customerId || items.length === 0) throw new HttpError(400, 'BAD_REQUEST', 'customerId dan items wajib');
  // Gabungkan produk yang sama & urutkan -> urutan lock konsisten di semua shard
  const qtyBy = new Map();
  for (const it of items) {
    const pid = Number(it.productId);
    const q = Number(it.qty);
    if (!pid || !(q > 0)) throw new HttpError(400, 'BAD_REQUEST', 'item tidak valid');
    qtyBy.set(pid, (qtyBy.get(pid) || 0) + q);
  }
  const lines = [...qtyBy.entries()].sort((a, b) => a[0] - b[0]);
  const custShard = shardFor(customerId, cfg.shardCount);
  const orderId = nextId();
  let orderTotal = 0;

  const decrementStock = async (client) => {
    for (const [pid, q] of lines) {
      const r = await client.query(
        `UPDATE products SET stock = stock - $2, version = version + 1, updated_at = now()
          WHERE id = $1 AND stock >= $2`,
        [pid, q]
      );
      if (r.rowCount === 0) throw new HttpError(409, 'OUT_OF_STOCK', `stok produk ${pid} tidak cukup / tidak ada`);
    }
  };

  const steps = Array.from({ length: cfg.shardCount }, (_, i) => ({ shard: i, work: decrementStock }));
  steps.push({
    shard: custShard,
    work: async (client, txid) => {
      const pr = await client.query('SELECT id, price FROM products WHERE id = ANY($1::int[])', [lines.map((l) => l[0])]);
      const price = new Map(pr.rows.map((r) => [r.id, r.price]));
      orderTotal = Math.round(lines.reduce((s, [pid, q]) => s + price.get(pid) * q, 0) * 100) / 100;
      const r = await client.query(
        `UPDATE customers SET balance = balance - $2 WHERE id = $1 AND balance >= $2`,
        [customerId, orderTotal]
      );
      if (r.rowCount === 0) {
        const ex = await client.query('SELECT balance FROM customers WHERE id=$1', [customerId]);
        if (!ex.rowCount) throw new HttpError(404, 'NOT_FOUND', `customer ${customerId} tidak ditemukan`);
        throw new HttpError(409, 'INSUFFICIENT_FUNDS', `saldo tidak cukup: ${ex.rows[0].balance} < ${orderTotal}`);
      }
      await client.query(`INSERT INTO orders(id, customer_id, status, total, txid) VALUES ($1,$2,'PAID',$3,$4)`,
        [orderId, customerId, orderTotal, txid]);
      for (const [pid, q] of lines) {
        await client.query(`INSERT INTO order_items(order_id, product_id, qty, unit_price) VALUES ($1,$2,$3,$4)`,
          [orderId, pid, q, price.get(pid)]);
      }
      await client.query(`INSERT INTO wallet_ledger(txid, customer_id, amount, note) VALUES ($1,$2,$3,$4)`,
        [txid, customerId, -orderTotal, `checkout order ${orderId}`]);
    },
  });

  const result = await runDistributed({
    type: 'CHECKOUT', steps, payload: { customerId, orderId, items: lines }, simulate: simulateParam(req),
  });
  res.status(201).json({ data: { ...result, orderId, total: orderTotal, customerShard: custShard + 1 } });
});

// Log transaksi dari koordinator
router.get('/transactions', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '20', 10) || 20, 200);
  const { rows } = await coordinator.query('SELECT * FROM tx_log ORDER BY created_at DESC LIMIT $1', [limit]);
  res.json({ data: rows });
});
router.get('/transactions/:txid', async (req, res) => {
  const { rows } = await coordinator.query('SELECT * FROM tx_log WHERE txid = $1', [req.params.txid]);
  if (!rows.length) throw new HttpError(404, 'NOT_FOUND', 'txid tidak ditemukan');
  res.json({ data: rows[0] });
});

// Jalankan recovery secara manual (biasanya otomatis tiap RECOVERY_INTERVAL_MS)
router.post('/admin/recover', async (req, res) => {
  res.json({ data: await recover() });
});

// Lihat shard tujuan sebuah customer_id
router.get('/admin/route/:id', (req, res) => {
  const id = Number(req.params.id);
  res.json({ data: { customerId: id, shard: shardFor(id, cfg.shardCount) + 1, shardCount: cfg.shardCount } });
});

module.exports = router;
