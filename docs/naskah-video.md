# Naskah Video Presentasi (±10 menit)

Rekam layar (OBS / Xbox Game Bar / Zoom) dengan terminal + browser + kode terbuka. Upload ke YouTube sebagai *Unlisted* lalu tempel link-nya di laporan.

| Menit | Tampilan di layar | Yang diucapkan (garis besar) |
|---|---|---|
| 0:00–0:45 | Judul laporan / slide judul | Perkenalan nama, NIM. "Saya membuat aplikasi e-commerce dengan basis data terdistribusi: 3 shard PostgreSQL, dijalankan dengan Docker Compose." |
| 0:45–2:00 | `docker-compose.yml`, diagram arsitektur | Lima container: shard1–3, coordinator untuk log 2PC, dan app Node.js. Jelaskan `max_prepared_transactions` dan `SHARD_COUNT`. Jalankan `docker compose up -d --build` lalu `docker compose ps`. |
| 2:00–3:15 | `app/sql/shard-schema.sql`, `src/shardRouter.js`, output seed | Fragmentasi: customers/orders/order_items/wallet_ledger di-shard dengan `customer_id` (hash FNV-1a mod N), orders ikut customer (co-location), products direplikasi. Tunjukkan distribusi data hasil seed (±3.300 pelanggan per shard). |
| 3:15–4:45 | Terminal: `node scripts/demo.js` | Query satu shard (`/customers/7` → meta.shard), scatter-gather (`/customers` → shardsOk, nextCursor), baca replika (`/products` → servedBy), agregasi (`/reports/summary`, `/reports/sales-by-category`). Tekankan AVG = SUM/COUNT gabungan, top-N bukan top-N lokal. |
| 4:45–6:15 | `src/tx/twoPhaseCommit.js` + demo transfer | Alur 2PC: tx_log PREPARING → PREPARE TRANSACTION di tiap shard → COMMITTING → COMMIT PREPARED. Tunjukkan transfer sukses dan transfer saldo kurang yang di-rollback (`rolledBack`). |
| 6:15–8:00 | `docker compose stop shard2` + curl / `node scripts/failure-test.js` | Shard mati: id di shard lain tetap 200, id di shard2 503, `/customers` partial, `?strict=true` 503, products failover, transfer ke shard2 ABORTED. Simulasi `crash_after_decision` → recovery commit. Hasil 25/25 lulus. |
| 8:00–8:45 | Tabel CAP/PACELC di laporan | Read = PA (hasil parsial, failover), write lintas node = PC/EC (2PC, ±3× lebih lambat dari transaksi lokal). Checkout paling rendah ketersediaannya; alternatif Saga. |
| 8:45–9:45 | `results/benchmark-summary.md` + grafik | Satu shard & replika datar, scatter-gather turun ke 42% di 3 shard. Alasannya: fan-out N query, menunggu shard paling lambat, semua shard di satu mesin. |
| 9:45–10:00 | Kesimpulan | Ringkas 3 poin kesimpulan, terima kasih. |

Tips: perbesar font terminal (≥ 16 pt), jalankan `docker compose exec app node scripts/seed.js` sebelum merekam agar data bersih, dan jalankan benchmark sebelum merekam (cukup tunjukkan hasilnya, jangan menunggu 5 menit di video).
