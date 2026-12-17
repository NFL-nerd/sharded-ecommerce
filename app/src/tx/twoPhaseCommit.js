// =====================================================================
// TWO-PHASE COMMIT (2PC) lintas shard memakai PREPARE TRANSACTION PostgreSQL
//
//  Fase 0  catat tx di tx_log koordinator           status = PREPARING
//  Fase 1  tiap shard: BEGIN -> kerjakan -> PREPARE TRANSACTION 'gid'
//          (data sudah durable di disk shard, tapi belum terlihat & masih terkunci)
//  Keputusan:
//    semua PREPARED -> UPDATE tx_log = COMMITTING   (titik komit; durable)
//    ada yang gagal -> UPDATE tx_log = ABORTING -> ROLLBACK PREPARED semua
//  Fase 2  COMMIT PREPARED di tiap shard -> tx_log = COMMITTED
//
//  Penanganan kegagalan:
//   - shard mati / data tidak valid saat fase 1 -> abort, semua di-rollback
//   - koordinator tidak bisa mencatat keputusan  -> abort
//   - shard mati saat fase 2 -> keputusan sudah COMMITTING, recovery akan
//     mengulang COMMIT PREPARED begitu shard hidup lagi
//   - aplikasi crash di tengah jalan -> recovery() membaca pg_prepared_xacts
//     dan tx_log, lalu menyelesaikan (commit) atau presumed-abort (rollback)
// =====================================================================
const crypto = require('crypto');
const cfg = require('../config');
const { shards, coordinator } = require('../db');
const { HttpError, isConnectionError } = require('../lib/errors');

const GID_SEP = '__s'; // gid = <txid>__s<nomorShard>

function newTxid() {
  return 'tx_' + crypto.randomBytes(8).toString('hex');
}

async function logInsert(txid, type, participants, payload) {
  await coordinator.query(
    `INSERT INTO tx_log(txid, type, status, participants, payload) VALUES ($1,$2,'PREPARING',$3,$4)`,
    [txid, type, participants.map((s) => s + 1), payload]
  );
}

// Transisi status bersyarat (compare-and-set) -> mencegah race antara
// koordinator yang lambat dan proses recovery.
async function logTransition(txid, from, to, reason = null) {
  const res = await coordinator.query(
    `UPDATE tx_log SET status=$3, reason=COALESCE($4, reason), updated_at=now()
      WHERE txid=$1 AND status = ANY($2::text[])`,
    [txid, from, to, reason]
  );
  return res.rowCount === 1;
}

async function finishPrepared(shardIdx, gid, verb /* COMMIT | ROLLBACK */, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      await shards[shardIdx].query(`${verb} PREPARED '${gid}'`);
      return true;
    } catch (err) {
      if (err.code === '42704') return true; // gid sudah tidak ada = sudah selesai sebelumnya
      lastErr = err;
      await new Promise((r) => setTimeout(r, 200 * (i + 1)));
    }
  }
  console.warn(`[2pc] ${verb} PREPARED ${gid} di shard${shardIdx + 1} gagal: ${lastErr?.message} (akan diulang oleh recovery)`);
  return false;
}

// Fase 1 untuk satu shard: jalankan semua pekerjaan lalu PREPARE.
async function prepareOnShard(txid, shardIdx, works) {
  const gid = `${txid}${GID_SEP}${shardIdx + 1}`;
  let client;
  try {
    client = await shards[shardIdx].connect();
  } catch (err) {
    throw Object.assign(new Error(`shard${shardIdx + 1} tidak tersedia: ${err.message}`), { unavailable: true, shard: shardIdx + 1 });
  }
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '2s'`); // cegah deadlock terdistribusi menggantung
    for (const work of works) await work(client);
    await client.query(`PREPARE TRANSACTION '${gid}'`);
    return { shard: shardIdx, gid };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    err.shard = shardIdx + 1;
    if (isConnectionError(err)) err.unavailable = true;
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Jalankan transaksi terdistribusi.
 * @param {object} o
 * @param {string} o.type        jenis transaksi (untuk log)
 * @param {Array<{shard:number, work:(client)=>Promise}>} o.steps  pekerjaan per shard (indeks 0-based)
 * @param {object} [o.payload]   disimpan di tx_log
 * @param {string} [o.simulate]  'crash_after_prepare' | 'crash_after_decision' | 'fail_on_last_shard'
 */
async function runDistributed({ type, steps, payload = {}, simulate }) {
  // Kelompokkan pekerjaan per shard (satu shard = satu participant)
  const byShard = new Map();
  for (const s of steps) {
    if (!byShard.has(s.shard)) byShard.set(s.shard, []);
    byShard.get(s.shard).push(s.work);
  }
  const participants = [...byShard.keys()].sort((a, b) => a - b);
  const txid = newTxid();

  // Optimasi: kalau hanya satu shard yang terlibat -> transaksi lokal biasa (1PC)
  if (participants.length === 1 && !simulate) {
    const idx = participants[0];
    let client;
    try {
      client = await shards[idx].connect();
    } catch (err) {
      throw new HttpError(503, 'SHARD_UNAVAILABLE', `shard${idx + 1} tidak tersedia`, { txid, shard: idx + 1 });
    }
    try {
      await client.query('BEGIN');
      for (const work of byShard.get(idx)) await work(client, txid);
      await client.query('COMMIT');
      return { txid, protocol: '1PC (single-shard)', status: 'COMMITTED', participants: [idx + 1] };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw mapBusinessError(err, txid);
    } finally {
      client.release();
    }
  }

  // ---- Fase 0: catat di koordinator
  try {
    await logInsert(txid, type, participants, payload);
  } catch (err) {
    throw new HttpError(503, 'COORDINATOR_UNAVAILABLE', `koordinator tidak tersedia: ${err.message}`, { txid });
  }

  // ---- Fase 1: PREPARE paralel di semua participant
  const settled = await Promise.allSettled(
    participants.map((idx, i) => {
      const works = byShard.get(idx).map((w) => (client) => w(client, txid));
      if (simulate === 'fail_on_last_shard' && i === participants.length - 1) {
        works.push(async () => { throw Object.assign(new Error('simulasi kegagalan saat PREPARE'), { code: 'SIMULATED' }); });
      }
      return prepareOnShard(txid, idx, works);
    })
  );
  const prepared = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const failures = settled.filter((r) => r.status === 'rejected').map((r) => r.reason);

  if (failures.length > 0) {
    const reason = failures.map((f) => `shard${f.shard}: ${f.message}`).join('; ');
    await logTransition(txid, ['PREPARING'], 'ABORTING', reason).catch(() => {});
    const rb = await Promise.all(prepared.map((p) => finishPrepared(p.shard, p.gid, 'ROLLBACK')));
    if (rb.every(Boolean)) await logTransition(txid, ['ABORTING'], 'ABORTED').catch(() => {});
    const first = failures.find((f) => !f.unavailable) || failures[0];
    const err = first.unavailable
      ? new HttpError(503, 'SHARD_UNAVAILABLE', `transaksi dibatalkan: ${reason}`, { txid, shard: first.shard })
      : mapBusinessError(first, txid);
    err.extra = { ...err.extra, txid, status: 'ABORTED', participants: participants.map((s) => s + 1),
      failedShard: first.shard, rolledBack: prepared.map((p) => p.shard + 1) };
    throw err;
  }

  if (simulate === 'crash_after_prepare') {
    // Aplikasi "mati" setelah semua PREPARED tapi sebelum keputusan dicatat.
    return { txid, protocol: '2PC', status: 'IN_DOUBT (simulasi crash sebelum keputusan)', participants: participants.map((s) => s + 1),
      note: `recovery akan me-ROLLBACK setelah ${cfg.preparedTimeoutMs} ms (presumed abort)` };
  }

  // ---- Titik keputusan: COMMIT dicatat secara durable di koordinator
  let decided = false;
  try {
    decided = await logTransition(txid, ['PREPARING'], 'COMMITTING');
  } catch (err) {
    decided = false;
  }
  if (!decided) {
    await Promise.all(prepared.map((p) => finishPrepared(p.shard, p.gid, 'ROLLBACK')));
    await logTransition(txid, ['PREPARING', 'ABORTING'], 'ABORTED', 'keputusan tidak bisa dicatat').catch(() => {});
    throw new HttpError(503, 'COORDINATOR_UNAVAILABLE', 'keputusan commit tidak bisa dicatat, transaksi dibatalkan', { txid, status: 'ABORTED' });
  }

  if (simulate === 'crash_after_decision') {
    return { txid, protocol: '2PC', status: 'COMMITTING (simulasi crash setelah keputusan)', participants: participants.map((s) => s + 1),
      note: 'recovery akan menjalankan COMMIT PREPARED di semua shard' };
  }

  // ---- Fase 2: COMMIT PREPARED
  const done = await Promise.all(prepared.map((p) => finishPrepared(p.shard, p.gid, 'COMMIT')));
  const pending = prepared.filter((_, i) => !done[i]).map((p) => p.shard + 1);
  if (pending.length === 0) await logTransition(txid, ['COMMITTING'], 'COMMITTED').catch(() => {});
  return {
    txid,
    protocol: '2PC',
    status: pending.length ? 'COMMITTED (sebagian shard menyusul via recovery)' : 'COMMITTED',
    participants: participants.map((s) => s + 1),
    pendingShards: pending,
  };
}

function mapBusinessError(err, txid) {
  if (err instanceof HttpError) return err;
  if (err.status) return err;
  if (err.code === '55P03' || err.code === '40P01') return new HttpError(409, 'LOCK_CONFLICT', 'konflik lock, coba lagi', { txid });
  if (err.code === 'SIMULATED') return new HttpError(500, 'SIMULATED_FAILURE', err.message, { txid, shard: err.shard });
  if (isConnectionError(err)) return new HttpError(503, 'SHARD_UNAVAILABLE', err.message, { txid, shard: err.shard });
  return new HttpError(500, 'TX_FAILED', err.message, { txid, shard: err.shard });
}

// =====================================================================
// RECOVERY: menyelesaikan transaksi in-doubt. Dijalankan saat start dan berkala.
// =====================================================================
let recovering = false;
async function recover() {
  if (recovering) return { skipped: true };
  recovering = true;
  const report = { committed: [], rolledBack: [], finalized: [], unreachable: [] };
  try {
    // 1) Kumpulkan transaksi PREPARED yang masih menggantung di tiap shard
    const reachable = new Set();
    const pendingGids = [];
    for (let i = 0; i < shards.length; i++) {
      try {
        const { rows } = await shards[i].query(
          `SELECT gid, extract(epoch FROM now() - prepared) * 1000 AS age_ms
             FROM pg_prepared_xacts WHERE database = current_database() AND gid LIKE 'tx\\_%'`
        );
        reachable.add(i + 1);
        rows.forEach((r) => pendingGids.push({ shard: i, gid: r.gid, ageMs: Number(r.age_ms) }));
      } catch (err) {
        report.unreachable.push(i + 1);
      }
    }

    // 2) Putuskan nasib tiap gid berdasarkan tx_log
    for (const p of pendingGids) {
      const txid = p.gid.split(GID_SEP)[0];
      const { rows } = await coordinator.query('SELECT status FROM tx_log WHERE txid=$1', [txid]);
      let status = rows[0]?.status;
      if ((status === 'PREPARING' || !status) && p.ageMs > cfg.preparedTimeoutMs) {
        // Presumed abort: koordinator tidak pernah memutuskan dalam batas waktu
        if (status === 'PREPARING') await logTransition(txid, ['PREPARING'], 'ABORTING', 'timeout: presumed abort');
        const again = await coordinator.query('SELECT status FROM tx_log WHERE txid=$1', [txid]);
        status = again.rows[0]?.status || 'ABORTING';
      }
      if (status === 'COMMITTING' || status === 'COMMITTED') {
        if (await finishPrepared(p.shard, p.gid, 'COMMIT', 1)) report.committed.push(p.gid);
      } else if (status === 'ABORTING' || status === 'ABORTED') {
        if (await finishPrepared(p.shard, p.gid, 'ROLLBACK', 1)) report.rolledBack.push(p.gid);
      }
    }

    // 3) Finalisasi status di tx_log bila semua participant sudah bersih
    const { rows: open } = await coordinator.query(
      `SELECT txid, status, participants FROM tx_log
        WHERE status IN ('COMMITTING','ABORTING')
           OR (status = 'PREPARING' AND created_at < now() - ($1 || ' milliseconds')::interval)`,
      [String(cfg.preparedTimeoutMs)]
    );
    const stillPending = new Set();
    for (let i = 0; i < shards.length; i++) {
      if (!reachable.has(i + 1)) continue;
      const { rows } = await shards[i].query(
        `SELECT gid FROM pg_prepared_xacts WHERE database = current_database() AND gid LIKE 'tx\\_%'`
      ).catch(() => ({ rows: [] }));
      rows.forEach((r) => stillPending.add(r.gid.split(GID_SEP)[0]));
    }
    for (const tx of open) {
      const allReachable = tx.participants.every((s) => reachable.has(s));
      if (!allReachable || stillPending.has(tx.txid)) continue;
      const to = tx.status === 'COMMITTING' ? 'COMMITTED' : 'ABORTED';
      if (await logTransition(tx.txid, [tx.status], to)) report.finalized.push(`${tx.txid} -> ${to}`);
    }
  } catch (err) {
    report.error = err.message; // mis. koordinator mati -> coba lagi nanti
  } finally {
    recovering = false;
  }
  const changed = report.committed.length + report.rolledBack.length + report.finalized.length;
  if (changed) console.log('[recovery]', JSON.stringify(report));
  return report;
}

module.exports = { runDistributed, recover };
