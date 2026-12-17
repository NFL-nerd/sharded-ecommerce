#!/usr/bin/env node
// =====================================================================
// BENCHMARK OTOMATIS 1, 2, 3 SHARD dengan autocannon
// (setara dengan menjalankan perintah berikut untuk tiap konfigurasi)
//   npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
//   npx autocannon -c 20 -d 15 http://localhost:3000/customers
//   npx autocannon -c 20 -d 15 http://localhost:3000/products
//
// Pemakaian (dari folder root repo, setelah `docker compose up -d --build`):
//   npm install
//   node scripts/benchmark.js                 # 1,2,3 shard, -c 20 -d 15
//   SHARDS=3 RUNS=3 node scripts/benchmark.js  # hanya 3 shard, diulang 3x (dirata-rata)
//
// Untuk lingkungan non-Docker, ganti perintah restart & seed lewat env:
//   RESTART_CMD="./restart-app.sh {n}" SEED_CMD="cd app && SHARD_COUNT={n} node scripts/seed.js"
// Hasil: results/raw/<n>-shard/*.json, results/benchmark-summary.{md,json,csv}
// =====================================================================
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const autocannon = require('autocannon');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SHARDS = (process.env.SHARDS || '1,2,3').split(',').map(Number);
const CONNECTIONS = parseInt(process.env.CONNECTIONS || '20', 10);
const DURATION = parseInt(process.env.DURATION || '15', 10);
const RUNS = parseInt(process.env.RUNS || '1', 10);
const WARMUP = parseInt(process.env.WARMUP || '5', 10);
const RESTART_CMD = process.env.RESTART_CMD ||
  (process.platform === 'win32'
    ? 'set SHARD_COUNT={n}&& docker compose up -d --no-deps --force-recreate app'
    : 'SHARD_COUNT={n} docker compose up -d --no-deps --force-recreate app');
const SEED_CMD = process.env.SEED_CMD || 'docker compose exec -T app node scripts/seed.js';
const RESULTS = path.join(__dirname, '..', 'results');

const SCENARIOS = [
  { key: 'customer_by_id', label: 'GET /customers/7 (single-shard)', path: '/customers/7' },
  { key: 'customers_list', label: 'GET /customers (scatter-gather)', path: '/customers' },
  { key: 'products_list', label: 'GET /products (replica read)', path: '/products' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd) => { console.log(`$ ${cmd}`); execSync(cmd, { stdio: 'inherit', shell: true }); };

function run(url, duration) {
  return new Promise((resolve, reject) => {
    autocannon({ url, connections: CONNECTIONS, duration }, (err, res) => (err ? reject(err) : resolve(res)));
  });
}

async function waitFor(n, timeoutMs = 90000) {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/health`);
      const j = await r.json();
      if (j.shardCount === n && j.shardsUp === n) return;
    } catch (_) { /* belum siap */ }
    await sleep(1000);
  }
  throw new Error(`API tidak siap dengan ${n} shard`);
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const r2 = (x) => Math.round(x * 100) / 100;

async function main() {
  const os = require('os');
  const env = { cpu: os.cpus()[0]?.model, cores: os.cpus().length, ramGB: r2(os.totalmem() / 2 ** 30), platform: `${os.platform()} ${os.release()}`, node: process.version };
  console.log('Lingkungan:', env);
  const summary = [];

  for (const n of SHARDS) {
    console.log(`\n================ KONFIGURASI ${n} SHARD ================`);
    sh(RESTART_CMD.replace(/\{n\}/g, n));
    await waitFor(n);
    sh(SEED_CMD.replace(/\{n\}/g, n));
    await sleep(2000);
    fs.mkdirSync(path.join(RESULTS, 'raw', `${n}-shard`), { recursive: true });

    for (const sc of SCENARIOS) {
      const url = BASE + sc.path;
      if (WARMUP > 0) await run(url, WARMUP); // pemanasan: cache, pool koneksi, JIT
      const runs = [];
      for (let k = 1; k <= RUNS; k++) {
        console.log(`> npx autocannon -c ${CONNECTIONS} -d ${DURATION} ${url}   [${n} shard, run ${k}/${RUNS}]`);
        const res = await run(url, DURATION);
        fs.writeFileSync(path.join(RESULTS, 'raw', `${n}-shard`, `${sc.key}-run${k}.json`), JSON.stringify(res, null, 2));
        runs.push(res);
        console.log(autocannon.printResult(res));
        await sleep(2000);
      }
      const row = {
        shards: n,
        scenario: sc.label,
        key: sc.key,
        reqPerSec: r2(mean(runs.map((x) => x.requests.average))),
        latencyAvgMs: r2(mean(runs.map((x) => x.latency.average))),
        latencyP50Ms: r2(mean(runs.map((x) => x.latency.p50))),
        latencyP99Ms: r2(mean(runs.map((x) => x.latency.p99))),
        totalRequests: Math.round(mean(runs.map((x) => x.requests.total))),
        errors: runs.reduce((a, x) => a + x.errors + x.timeouts + x.non2xx, 0),
        runs: RUNS,
      };
      summary.push(row);
      console.log(`  => ${row.reqPerSec} req/s | avg ${row.latencyAvgMs} ms | p99 ${row.latencyP99Ms} ms | errors ${row.errors}`);
    }
  }

  // Kembalikan ke konfigurasi 3 shard bila tersedia
  if (SHARDS.includes(3) && SHARDS[SHARDS.length - 1] !== 3) {
    sh(RESTART_CMD.replace(/\{n\}/g, 3));
    await waitFor(3);
    sh(SEED_CMD.replace(/\{n\}/g, 3));
  }

  // ---- ringkasan
  const lines = [
    '# Hasil Benchmark (autocannon)',
    '',
    `Parameter: \`-c ${CONNECTIONS} -d ${DURATION}\`, pemanasan ${WARMUP} s, ${RUNS} run per skenario. Waktu: ${new Date().toISOString()}`,
    '',
    `Lingkungan: ${env.cpu} (${env.cores} core), RAM ${env.ramGB} GB, ${env.platform}, Node ${env.node}`,
    '',
    '| Skenario | Shard | Req/s | Latensi rata-rata (ms) | p50 (ms) | p99 (ms) | Total request | Error |',
    '|---|---|---|---|---|---|---|---|',
    ...summary.map((r) => `| ${r.scenario} | ${r.shards} | ${r.reqPerSec} | ${r.latencyAvgMs} | ${r.latencyP50Ms} | ${r.latencyP99Ms} | ${r.totalRequests} | ${r.errors} |`),
    '',
    '## Perbandingan relatif terhadap 1 shard (req/s)',
    '',
    '| Skenario | ' + SHARDS.map((n) => `${n} shard`).join(' | ') + ' |',
    '|---|' + SHARDS.map(() => '---').join('|') + '|',
    ...SCENARIOS.map((sc) => {
      const basis = summary.find((r) => r.key === sc.key && r.shards === SHARDS[0]);
      return `| ${sc.label} | ` + SHARDS.map((n) => {
        const r = summary.find((x) => x.key === sc.key && x.shards === n);
        return `${r.reqPerSec} (${r2((r.reqPerSec / basis.reqPerSec) * 100)}%)`;
      }).join(' | ') + ' |';
    }),
  ];
  fs.writeFileSync(path.join(RESULTS, 'benchmark-summary.md'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(RESULTS, 'benchmark-summary.json'), JSON.stringify({ env, connections: CONNECTIONS, duration: DURATION, runs: RUNS, summary }, null, 2));
  fs.writeFileSync(
    path.join(RESULTS, 'benchmark-summary.csv'),
    ['shards,scenario,req_per_sec,latency_avg_ms,latency_p50_ms,latency_p99_ms,total_requests,errors',
      ...summary.map((r) => [r.shards, `"${r.scenario}"`, r.reqPerSec, r.latencyAvgMs, r.latencyP50Ms, r.latencyP99Ms, r.totalRequests, r.errors].join(','))].join('\n') + '\n'
  );
  console.log('\n' + lines.join('\n'));
  console.log(`\nTersimpan di ${RESULTS}`);
}

main().catch((err) => {
  console.error('Benchmark gagal:', err.message);
  process.exit(1);
});
