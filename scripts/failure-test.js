#!/usr/bin/env node
// =====================================================================
// PENGUJIAN KEGAGALAN NODE & 2PC (jalankan dari folder root repo)
//
//   node scripts/failure-test.js
//
// Default memakai Docker Compose untuk mematikan/menyalakan node.
// Bisa diganti lewat env, mis. untuk PostgreSQL native:
//   STOP_CMD="pg_ctl -D /data/{node} stop" START_CMD="pg_ctl -D /data/{node} start" node scripts/failure-test.js
// Hasil ditulis ke results/failure-test.md
// =====================================================================
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const STOP_CMD = process.env.STOP_CMD || 'docker compose stop {node}';
const START_CMD = process.env.START_CMD || 'docker compose start {node}';
const PREPARED_TIMEOUT_MS = parseInt(process.env.PREPARED_TIMEOUT_MS || '15000', 10);
const OUT = path.join(__dirname, '..', 'results', 'failure-test.md');

const rows = [];
const logLines = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => { console.log(s); logLines.push(s); };

async function call(method, url, body) {
  const t = Date.now();
  try {
    const res = await fetch(BASE + url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json, ms: Date.now() - t };
  } catch (err) {
    return { status: 0, json: { error: err.message }, ms: Date.now() - t };
  }
}

function record(group, name, req, expect, r, note, pass) {
  rows.push({ group, name, req, expect, got: r.status, ms: r.ms, note, pass });
  log(`${pass ? 'LULUS' : 'GAGAL'} | ${group} | ${name} | HTTP ${r.status} (${r.ms} ms) | ${note}`);
}

function node(cmd, name) {
  const c = cmd.replace(/\{node\}/g, name);
  log(`$ ${c}`);
  execSync(c, { stdio: 'inherit' });
}

async function waitHealthy(expectUp, timeoutMs = 60000) {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    const h = await call('GET', '/health');
    if (h.json.shardsUp === expectUp) return h;
    await sleep(1000);
  }
  throw new Error(`timeout menunggu ${expectUp} shard hidup`);
}

async function balance(id) {
  const r = await call('GET', `/customers/${id}`);
  return r.json.data?.balance;
}

async function main() {
  const h = await call('GET', '/health');
  if (h.status !== 200) throw new Error(`API tidak sehat: ${JSON.stringify(h.json)}`);
  const shardCount = h.json.shardCount;
  if (shardCount < 3) throw new Error('jalankan dengan SHARD_COUNT=3 untuk pengujian kegagalan');
  log(`API: ${BASE}, shard aktif: ${shardCount}`);

  // Cari pelanggan di masing-masing shard
  const on = {};
  for (let id = 1; Object.keys(on).length < 3 && id < 200; id++) {
    const r = await call('GET', `/admin/route/${id}`);
    const s = r.json.data.shard;
    if (!on[s]) on[s] = id;
  }
  log(`pelanggan contoh: shard1=${on[1]}, shard2=${on[2]}, shard3=${on[3]}`);
  const base = await call('GET', '/reports/summary');
  const baseTotal = base.json.data.total.totalBalance;
  log(`total saldo awal (agregasi lintas shard): ${baseTotal}`);

  // ------------------------------------------------------------------
  // A. Shard2 mati
  // ------------------------------------------------------------------
  const G = 'A. shard2 mati';
  node(STOP_CMD, 'shard2');
  await sleep(1500);
  let r = await call('GET', '/health');
  record(G, 'Health check', 'GET /health', 'shard2 down', r, `shardsUp=${r.json.shardsUp}`, r.json.shardsUp === 2);

  r = await call('GET', `/customers/${on[1]}`);
  record(G, 'Single-shard, data di shard hidup', `GET /customers/${on[1]}`, '200', r, 'tidak terpengaruh', r.status === 200);
  r = await call('GET', `/customers/${on[2]}`);
  record(G, 'Single-shard, data di shard mati', `GET /customers/${on[2]}`, '503', r, r.json.error || '', r.status === 503);
  r = await call('GET', '/customers');
  record(G, 'Scatter-gather (default)', 'GET /customers', '200 parsial', r,
    `partial=${r.json.meta?.partial}, failed=${JSON.stringify(r.json.meta?.failedShards?.map((f) => f.shard))}`, r.status === 200 && r.json.meta?.partial === true);
  r = await call('GET', '/customers?strict=true');
  record(G, 'Scatter-gather (strict)', 'GET /customers?strict=true', '503', r, r.json.error || '', r.status === 503);
  const served = [];
  let allOk = true;
  for (let i = 0; i < 3; i++) {
    r = await call('GET', '/products');
    allOk = allOk && r.status === 200;
    served.push(`${r.json.meta?.servedBy}${r.json.meta?.failedOver?.length ? '(failover dari ' + r.json.meta.failedOver + ')' : ''}`);
  }
  record(G, 'Baca replika products (3x)', 'GET /products', '200 (failover)', r, `servedBy: ${served.join(', ')}`, allOk);
  r = await call('GET', '/reports/summary');
  record(G, 'Agregasi lintas shard', 'GET /reports/summary', '200 parsial', r,
    `partial=${r.json.meta?.partial}, customers=${r.json.data?.total?.customers}`, r.status === 200 && r.json.meta?.partial === true);
  r = await call('POST', '/transfers', { fromId: on[1], toId: on[3], amount: 10000 });
  record(G, '2PC shard1->shard3 (tidak melibatkan shard2)', 'POST /transfers', '200', r, r.json.data?.status || r.json.error, r.status === 200);
  r = await call('POST', '/transfers', { fromId: on[1], toId: on[2], amount: 10000 });
  record(G, '2PC shard1->shard2', 'POST /transfers', '503 + rollback', r,
    `${r.json.error}, status=${r.json.status}, rolledBack=${JSON.stringify(r.json.rolledBack)}`, r.status === 503 && r.json.status === 'ABORTED');
  r = await call('PUT', '/products/10', { price: 123000 });
  record(G, 'Update replika (write-all 2PC)', 'PUT /products/10', '503', r, r.json.error || '', r.status === 503);
  r = await call('POST', '/orders', { customerId: on[1], items: [{ productId: 10, qty: 1 }] });
  record(G, 'Checkout (butuh semua replika)', 'POST /orders', '503', r, r.json.error || '', r.status === 503);

  node(START_CMD, 'shard2');
  await waitHealthy(3);
  r = await call('GET', `/customers/${on[2]}`);
  record(G, 'Shard2 hidup kembali', `GET /customers/${on[2]}`, '200', r, 'pulih tanpa restart API', r.status === 200);
  r = await call('GET', '/products/10/replicas');
  record(G, 'Replika tetap konsisten', 'GET /products/10/replicas', 'consistent', r, `consistent=${r.json.meta?.consistent}`, r.json.meta?.consistent === true);

  // ------------------------------------------------------------------
  // B. Aplikasi crash SETELAH keputusan COMMIT dicatat
  // ------------------------------------------------------------------
  const B = 'B. crash setelah keputusan';
  let a0 = await balance(on[1]);
  let b0 = await balance(on[2]);
  r = await call('POST', '/transfers?simulate=crash_after_decision', { fromId: on[1], toId: on[2], amount: 25000 });
  const txB = r.json.data?.txid;
  record(B, 'Transfer, crash sebelum COMMIT PREPARED', 'POST /transfers?simulate=crash_after_decision', '200 COMMITTING', r, r.json.data?.status, r.status === 200);
  let a1 = await balance(on[1]);
  let b1 = await balance(on[2]);
  record(B, 'Saldo sebelum recovery', 'GET /customers/:id', 'belum berubah', { status: 200, ms: 0 },
    `${on[1]}: ${a0}->${a1}, ${on[2]}: ${b0}->${b1} (masih PREPARED)`, a1 === a0 && b1 === b0);
  r = await call('POST', '/admin/recover');
  const st = await call('GET', `/transactions/${txB}`);
  a1 = await balance(on[1]);
  b1 = await balance(on[2]);
  record(B, 'Recovery menyelesaikan COMMIT', 'POST /admin/recover', 'COMMITTED', st,
    `status=${st.json.data?.status}, ${on[1]}: ${a1}, ${on[2]}: ${b1}`, st.json.data?.status === 'COMMITTED' && a1 === a0 - 25000 && b1 === b0 + 25000);

  // ------------------------------------------------------------------
  // C. Participant restart saat transaksi masih PREPARED (durabilitas)
  // ------------------------------------------------------------------
  const C = 'C. participant restart';
  a0 = a1; b0 = b1;
  r = await call('POST', '/transfers?simulate=crash_after_decision', { fromId: on[1], toId: on[2], amount: 5000 });
  const txC = r.json.data?.txid;
  record(C, 'Transfer, crash setelah keputusan', 'POST /transfers?simulate=crash_after_decision', '200 COMMITTING', r, r.json.data?.status, r.status === 200);
  node(STOP_CMD, 'shard2');
  node(START_CMD, 'shard2');
  await waitHealthy(3);
  await call('POST', '/admin/recover');
  const stC = await call('GET', `/transactions/${txC}`);
  a1 = await balance(on[1]);
  b1 = await balance(on[2]);
  record(C, 'PREPARED bertahan setelah restart, lalu di-commit', 'POST /admin/recover', 'COMMITTED', stC,
    `status=${stC.json.data?.status}, ${on[2]}: ${b0}->${b1}`, stC.json.data?.status === 'COMMITTED' && b1 === b0 + 5000 && a1 === a0 - 5000);

  // ------------------------------------------------------------------
  // D. Aplikasi crash SEBELUM keputusan -> presumed abort
  // ------------------------------------------------------------------
  const D = 'D. crash sebelum keputusan';
  a0 = a1; b0 = b1;
  r = await call('POST', '/transfers?simulate=crash_after_prepare', { fromId: on[1], toId: on[3], amount: 7000 });
  const txD = r.json.data?.txid;
  record(D, 'Transfer, crash setelah PREPARE', 'POST /transfers?simulate=crash_after_prepare', '200 IN_DOUBT', r, r.json.data?.status, r.status === 200);
  const wait = PREPARED_TIMEOUT_MS + 7000;
  log(`menunggu ${wait} ms (timeout prepared + interval recovery)...`);
  await sleep(wait);
  await call('POST', '/admin/recover');
  const stD = await call('GET', `/transactions/${txD}`);
  a1 = await balance(on[1]);
  record(D, 'Presumed abort setelah timeout', 'GET /transactions/:txid', 'ABORTED', stD,
    `status=${stD.json.data?.status}, reason=${stD.json.data?.reason}, saldo ${on[1]}: ${a0}->${a1}`, stD.json.data?.status === 'ABORTED' && a1 === a0);

  // ------------------------------------------------------------------
  // E. Gagal saat PREPARE di salah satu shard
  // ------------------------------------------------------------------
  const E = 'E. gagal saat prepare';
  r = await call('POST', '/transfers?simulate=fail_on_last_shard', { fromId: on[1], toId: on[2], amount: 1000 });
  record(E, 'Satu participant gagal PREPARE', 'POST /transfers?simulate=fail_on_last_shard', '500 + rollback', r,
    `status=${r.json.status}, rolledBack=${JSON.stringify(r.json.rolledBack)}`, r.json.status === 'ABORTED');
  r = await call('POST', '/transfers', { fromId: on[1], toId: on[2], amount: 5e9 });
  record(E, 'Saldo tidak cukup', 'POST /transfers', '409 + rollback', r, `${r.json.error}, rolledBack=${JSON.stringify(r.json.rolledBack)}`, r.status === 409);

  // ------------------------------------------------------------------
  // F. Koordinator mati
  // ------------------------------------------------------------------
  const F = 'F. koordinator mati';
  node(STOP_CMD, 'coordinator');
  await sleep(1500);
  r = await call('POST', '/transfers', { fromId: on[1], toId: on[3], amount: 1000 });
  record(F, '2PC tanpa koordinator', 'POST /transfers', '503', r, r.json.error || '', r.status === 503);
  r = await call('GET', `/customers/${on[3]}`);
  record(F, 'Baca tetap jalan', `GET /customers/${on[3]}`, '200', r, 'read tidak butuh koordinator', r.status === 200);
  node(START_CMD, 'coordinator');
  await sleep(3000);

  // ------------------------------------------------------------------
  // G. Invarian: total saldo tidak berubah (transfer hanya memindahkan uang)
  // ------------------------------------------------------------------
  const end = await call('GET', '/reports/summary');
  const endTotal = end.json.data.total.totalBalance;
  const leftover = await call('POST', '/admin/recover');
  record('G. invarian', 'Total saldo awal = akhir', 'GET /reports/summary', 'sama', end,
    `awal=${baseTotal}, akhir=${endTotal}`, endTotal === baseTotal);

  // ---- tulis laporan
  const passed = rows.filter((x) => x.pass).length;
  const md = [
    '# Hasil Pengujian Kegagalan Node & 2PC',
    '',
    `Waktu: ${new Date().toISOString()} | API: ${BASE} | Lulus: **${passed}/${rows.length}**`,
    '',
    '| Skenario | Pengujian | Request | Ekspektasi | HTTP | Waktu (ms) | Keterangan | Hasil |',
    '|---|---|---|---|---|---|---|---|',
    ...rows.map((x) => `| ${x.group} | ${x.name} | \`${x.req}\` | ${x.expect} | ${x.got} | ${x.ms} | ${String(x.note).replace(/\|/g, '/')} | ${x.pass ? '✅' : '❌'} |`),
    '',
    '## Log',
    '```',
    ...logLines,
    `recovery terakhir: ${JSON.stringify(leftover.json.data)}`,
    '```',
  ].join('\n');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, md);
  log(`\nLulus ${passed}/${rows.length}. Laporan: ${OUT}`);
  if (passed !== rows.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error('Pengujian berhenti:', err.message);
  process.exit(1);
});
