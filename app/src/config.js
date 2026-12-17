// Konfigurasi dari environment variable.
// SHARD_URLS  : daftar SEMUA shard yang tersedia (dipisah koma)
// SHARD_COUNT : berapa shard yang DIPAKAI (1, 2, atau 3) -> untuk eksperimen 1/2/3 shard
const DEFAULT_URLS = [
  'postgres://app:app@localhost:5433/shop',
  'postgres://app:app@localhost:5434/shop',
  'postgres://app:app@localhost:5435/shop',
].join(',');

const allShardUrls = (process.env.SHARD_URLS || DEFAULT_URLS)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const requested = parseInt(process.env.SHARD_COUNT || String(allShardUrls.length), 10);
const shardCount = Math.max(1, Math.min(requested, allShardUrls.length));

module.exports = {
  port: parseInt(process.env.PORT || '3000', 10),
  allShardUrls,
  shardUrls: allShardUrls.slice(0, shardCount),
  shardCount,
  coordinatorUrl: process.env.COORDINATOR_URL || 'postgres://app:app@localhost:5436/coord',
  poolMax: parseInt(process.env.POOL_MAX || '20', 10),             // koneksi per shard
  connectTimeoutMs: parseInt(process.env.CONNECT_TIMEOUT_MS || '1000', 10),
  queryTimeoutMs: parseInt(process.env.QUERY_TIMEOUT_MS || '3000', 10),
  // Transaksi PREPARED tanpa keputusan lebih lama dari ini dianggap abort (presumed abort)
  preparedTimeoutMs: parseInt(process.env.PREPARED_TIMEOUT_MS || '15000', 10),
  recoveryIntervalMs: parseInt(process.env.RECOVERY_INTERVAL_MS || '5000', 10),
  nodeId: parseInt(process.env.NODE_ID || '1', 10) % 16,
};
