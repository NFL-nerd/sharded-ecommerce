#!/usr/bin/env node
// Demo singkat untuk rekaman video: memanggil fitur-fitur utama satu per satu.
//   node scripts/demo.js
const BASE = process.env.BASE_URL || 'http://localhost:3000';

async function show(title, method, url, body) {
  console.log(`\n\x1b[36m=== ${title}\x1b[0m\n\x1b[33m${method} ${url}${body ? ' ' + JSON.stringify(body) : ''}\x1b[0m`);
  const res = await fetch(BASE + url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  const short = JSON.stringify(json, (k, v) => (Array.isArray(v) && v.length > 3 && k === 'data' ? [...v.slice(0, 3), `... (${v.length} baris)`] : v), 2);
  console.log(`HTTP ${res.status}\n${short}`);
  return json;
}

(async () => {
  await show('Status node', 'GET', '/health');
  await show('1. Query satu shard (routing hash customer_id)', 'GET', '/customers/7');
  await show('2. Scatter-gather + merge terurut', 'GET', '/customers?limit=5');
  await show('3. Baca tabel replika (round-robin)', 'GET', '/products?limit=3');
  await show('4. Agregasi lintas shard: ringkasan & distribusi data', 'GET', '/reports/summary');
  await show('5. Agregasi lintas shard: penjualan per kategori', 'GET', '/reports/sales-by-category');
  await show('6. Transaksi lintas shard (2PC): transfer saldo', 'POST', '/transfers', { fromId: 7, toId: 1, amount: 50000 });
  await show('7. 2PC gagal (saldo tidak cukup) -> rollback', 'POST', '/transfers', { fromId: 7, toId: 1, amount: 5e9 });
  await show('8. Checkout (2PC ke shard pelanggan + semua replika products)', 'POST', '/orders', { customerId: 7, items: [{ productId: 3, qty: 1 }] });
  await show('9. Log koordinator', 'GET', '/transactions?limit=3');
})().catch((e) => {
  console.error('Demo gagal (API sudah jalan?):', e.message);
  process.exit(1);
});
