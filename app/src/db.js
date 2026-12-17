const { Pool, types } = require('pg');
const cfg = require('./config');
const { ShardUnavailableError, isConnectionError } = require('./lib/errors');

// BIGINT & NUMERIC dikembalikan sebagai Number (semua ID < 2^53)
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1700, (v) => Number(v));

function makePool(url, name) {
  const pool = new Pool({
    connectionString: url,
    max: cfg.poolMax,
    connectionTimeoutMillis: cfg.connectTimeoutMs, // gagal cepat bila node mati
    query_timeout: cfg.queryTimeoutMs,
    idleTimeoutMillis: 30000,
  });
  // Tanpa handler ini, proses Node crash saat node DB dimatikan
  pool.on('error', (err) => console.warn(`[${name}] idle client error: ${err.message}`));
  // Satu listener per koneksi: koneksi yang sedang dipinjam bisa putus saat node dimatikan
  pool.on('connect', (client) => client.on('error', () => {}));
  pool.label = name;
  return pool;
}

const shards = cfg.shardUrls.map((url, i) => makePool(url, `shard${i + 1}`));
const coordinator = makePool(cfg.coordinatorUrl, 'coordinator');

// Query ke satu shard; error koneksi diubah jadi ShardUnavailableError (HTTP 503)
async function queryShard(idx, sql, params = []) {
  try {
    const res = await shards[idx].query(sql, params);
    return res.rows;
  } catch (err) {
    if (isConnectionError(err)) throw new ShardUnavailableError(idx, err);
    throw err;
  }
}

// SCATTER-GATHER: kirim query yang sama ke semua shard secara paralel,
// kumpulkan hasil yang berhasil dan catat shard yang gagal.
async function scatter(sql, params = []) {
  const started = Date.now();
  const settled = await Promise.allSettled(shards.map((_, i) => queryShard(i, sql, params)));
  const ok = [];
  const failed = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') ok.push({ shard: i, rows: r.value });
    else failed.push({ shard: i + 1, error: r.reason.message });
  });
  return { ok, failed, tookMs: Date.now() - started };
}

async function closeAll() {
  await Promise.allSettled([...shards, coordinator].map((p) => p.end()));
}

module.exports = { shards, coordinator, queryShard, scatter, closeAll };
