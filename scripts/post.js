#!/usr/bin/env node
// Pemanggil API sederhana untuk demo (aman dipakai di PowerShell, tanpa repot tanda kutip JSON).
//
//   node scripts/post.js /transfers fromId=7 toId=1 amount=50000
//   node scripts/post.js "/transfers?simulate=crash_after_decision" fromId=7 toId=1 amount=25000
//   node scripts/post.js /orders customerId=7 items=3x1,5x2        (produk 3 qty 1, produk 5 qty 2)
//   node scripts/post.js PUT /products/10 price=123000
//   node scripts/post.js GET /customers/7
//   node scripts/post.js /admin/recover
//
// Tanpa method di depan -> POST. Angka otomatis jadi number.
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const args = process.argv.slice(2);
const METHODS = ['GET', 'POST', 'PUT', 'DELETE'];
const method = METHODS.includes((args[0] || '').toUpperCase()) ? args.shift().toUpperCase() : 'POST';
const path = args.shift();
if (!path) {
  console.log('Contoh: node scripts/post.js /transfers fromId=7 toId=1 amount=50000');
  process.exit(1);
}

const body = {};
for (const a of args) {
  const i = a.indexOf('=');
  if (i < 0) continue;
  const key = a.slice(0, i);
  const raw = a.slice(i + 1);
  if (key === 'items') {
    body.items = raw.split(',').map((p) => {
      const [productId, qty = '1'] = p.split('x');
      return { productId: Number(productId), qty: Number(qty) };
    });
  } else {
    body[key] = raw !== '' && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
  }
}

(async () => {
  const t = Date.now();
  const hasBody = method !== 'GET' && Object.keys(body).length > 0;
  console.log(`\x1b[33m${method} ${path}${hasBody ? ' ' + JSON.stringify(body) : ''}\x1b[0m`);
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: hasBody ? { 'content-type': 'application/json' } : {},
      body: hasBody ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let out = text;
    try { out = JSON.stringify(JSON.parse(text), null, 2); } catch (_) { /* bukan JSON */ }
    const color = res.status < 300 ? '\x1b[32m' : '\x1b[31m';
    console.log(`${color}HTTP ${res.status}\x1b[0m (${Date.now() - t} ms)\n${out}`);
  } catch (err) {
    console.log(`\x1b[31mGagal menghubungi API: ${err.message}\x1b[0m (sudah jalankan docker compose up -d?)`);
    process.exitCode = 1;
  }
})();
