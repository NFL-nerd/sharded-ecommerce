class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// Shard tidak bisa dihubungi (mati, timeout, koneksi putus)
class ShardUnavailableError extends HttpError {
  constructor(shard, cause) {
    super(503, 'SHARD_UNAVAILABLE', `shard${shard + 1} tidak tersedia: ${cause?.message || cause}`, {
      shard: shard + 1,
    });
  }
}

// Kode error yang menandakan masalah koneksi / node, bukan kesalahan query
function isConnectionError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'EPIPE'].includes(code)) return true;
  if (code.startsWith('08') || code.startsWith('57P')) return true; // connection_exception, admin_shutdown, dll
  const msg = String(err.message || '').toLowerCase();
  return (
    msg.includes('timeout') ||
    msg.includes('connection terminated') ||
    msg.includes('connect econnrefused') ||
    msg.includes('the database system is') // starting up / shutting down
  );
}

module.exports = { HttpError, ShardUnavailableError, isConnectionError };
