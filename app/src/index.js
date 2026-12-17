const path = require('path');
const express = require('express');
// Express 5: error di handler async otomatis diteruskan ke error middleware
const cfg = require('./config');
const { shards, coordinator, closeAll } = require('./db');
const { HttpError } = require('./lib/errors');
const { recover } = require('./tx/twoPhaseCommit');

const app = express();
app.use(express.json());
// Tampilan web (toko + panel shard) di http://localhost:3000/
app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// Daftar endpoint API (halaman utama sekarang tampilan web)
app.get('/api', (req, res) => {
  res.json({
    app: 'Sharded E-Commerce (PostgreSQL + Node.js)',
    shardCount: cfg.shardCount,
    endpoints: [
      'GET  /health',
      'GET  /customers/:id            (single-shard)',
      'GET  /customers/:id/orders     (single-shard, co-located join)',
      'GET  /customers?limit&after&city&strict   (scatter-gather)',
      'POST /customers',
      'GET  /products?limit&offset&category      (replica read + failover)',
      'GET  /products/:id/replicas    (cek konsistensi replika)',
      'PUT  /products/:id             (2PC ke semua replika)',
      'POST /transfers                (2PC lintas shard)',
      'POST /orders                   (checkout, 2PC lintas shard)',
      'GET  /reports/summary | /reports/sales-by-category | /reports/customers-by-city | /reports/top-products',
      'GET  /transactions | /transactions/:txid',
      'POST /admin/recover            (recovery 2PC manual)',
    ],
  });
});

// Status setiap node
app.get('/health', async (req, res) => {
  const ping = (pool, name) =>
    pool.query('SELECT 1').then(() => ({ node: name, up: true })).catch((e) => ({ node: name, up: false, error: e.message }));
  const nodes = await Promise.all([...shards.map((p, i) => ping(p, `shard${i + 1}`)), ping(coordinator, 'coordinator')]);
  const shardsUp = nodes.filter((n) => n.node.startsWith('shard') && n.up).length;
  res.status(shardsUp === 0 ? 503 : 200).json({ shardCount: cfg.shardCount, shardsUp, nodes });
});

app.use('/customers', require('./routes/customers'));
app.use('/products', require('./routes/products'));
app.use('/reports', require('./routes/reports'));
app.use('/', require('./routes/transactions'));

app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND', message: `${req.method} ${req.path} tidak ada` }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError || err.status) {
    return res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'BAD_JSON', message: err.message });
  console.error(err);
  res.status(500).json({ error: 'INTERNAL', message: err.message });
});

const server = app.listen(cfg.port, () => {
  console.log(`API siap di :${cfg.port} | shard aktif: ${cfg.shardCount} -> ${cfg.shardUrls.map((u) => u.split('@')[1]).join(', ')}`);
});

// Recovery 2PC saat start dan berkala
setTimeout(() => recover().catch(() => {}), 1000).unref();
setInterval(() => recover().catch(() => {}), cfg.recoveryIntervalMs).unref();

function shutdown() {
  server.close(() => closeAll().then(() => process.exit(0)));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
