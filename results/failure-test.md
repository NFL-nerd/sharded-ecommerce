# Hasil Pengujian Kegagalan Node & 2PC

Waktu: 2026-12-17T03:17:07.844Z | API: http://localhost:3000 | Lulus: **25/25**

| Skenario | Pengujian | Request | Ekspektasi | HTTP | Waktu (ms) | Keterangan | Hasil |
|---|---|---|---|---|---|---|---|
| A. shard2 mati | Health check | `GET /health` | shard2 down | 200 | 1011 | shardsUp=2 | ✅ |
| A. shard2 mati | Single-shard, data di shard hidup | `GET /customers/7` | 200 | 200 | 10 | tidak terpengaruh | ✅ |
| A. shard2 mati | Single-shard, data di shard mati | `GET /customers/1` | 503 | 503 | 1005 | SHARD_UNAVAILABLE | ✅ |
| A. shard2 mati | Scatter-gather (default) | `GET /customers` | 200 parsial | 200 | 1008 | partial=true, failed=[2] | ✅ |
| A. shard2 mati | Scatter-gather (strict) | `GET /customers?strict=true` | 503 | 503 | 1007 | SHARDS_UNAVAILABLE | ✅ |
| A. shard2 mati | Baca replika products (3x) | `GET /products` | 200 (failover) | 200 | 6 | servedBy: 3(failover dari 2), 3, 1 | ✅ |
| A. shard2 mati | Agregasi lintas shard | `GET /reports/summary` | 200 parsial | 200 | 1005 | partial=true, customers=6685 | ✅ |
| A. shard2 mati | 2PC shard1->shard3 (tidak melibatkan shard2) | `POST /transfers` | 200 | 200 | 55 | COMMITTED | ✅ |
| A. shard2 mati | 2PC shard1->shard2 | `POST /transfers` | 503 + rollback | 503 | 1015 | SHARD_UNAVAILABLE, status=ABORTED, rolledBack=[1] | ✅ |
| A. shard2 mati | Update replika (write-all 2PC) | `PUT /products/10` | 503 | 503 | 1015 | SHARD_UNAVAILABLE | ✅ |
| A. shard2 mati | Checkout (butuh semua replika) | `POST /orders` | 503 | 503 | 1016 | SHARD_UNAVAILABLE | ✅ |
| A. shard2 mati | Shard2 hidup kembali | `GET /customers/1` | 200 | 200 | 9 | pulih tanpa restart API | ✅ |
| A. shard2 mati | Replika tetap konsisten | `GET /products/10/replicas` | consistent | 200 | 7 | consistent=true | ✅ |
| B. crash setelah keputusan | Transfer, crash sebelum COMMIT PREPARED | `POST /transfers?simulate=crash_after_decision` | 200 COMMITTING | 200 | 19 | COMMITTING (simulasi crash setelah keputusan) | ✅ |
| B. crash setelah keputusan | Saldo sebelum recovery | `GET /customers/:id` | belum berubah | 200 | 0 | 7: 19753000->19753000, 1: 12731000->12731000 (masih PREPARED) | ✅ |
| B. crash setelah keputusan | Recovery menyelesaikan COMMIT | `POST /admin/recover` | COMMITTED | 200 | 5 | status=COMMITTED, 7: 19728000, 1: 12756000 | ✅ |
| C. participant restart | Transfer, crash setelah keputusan | `POST /transfers?simulate=crash_after_decision` | 200 COMMITTING | 200 | 13 | COMMITTING (simulasi crash setelah keputusan) | ✅ |
| C. participant restart | PREPARED bertahan setelah restart, lalu di-commit | `POST /admin/recover` | COMMITTED | 200 | 5 | status=COMMITTED, 1: 12756000->12761000 | ✅ |
| D. crash sebelum keputusan | Transfer, crash setelah PREPARE | `POST /transfers?simulate=crash_after_prepare` | 200 IN_DOUBT | 200 | 11 | IN_DOUBT (simulasi crash sebelum keputusan) | ✅ |
| D. crash sebelum keputusan | Presumed abort setelah timeout | `GET /transactions/:txid` | ABORTED | 200 | 16 | status=ABORTED, reason=timeout: presumed abort, saldo 7: 19723000->19723000 | ✅ |
| E. gagal saat prepare | Satu participant gagal PREPARE | `POST /transfers?simulate=fail_on_last_shard` | 500 + rollback | 500 | 40 | status=ABORTED, rolledBack=[1] | ✅ |
| E. gagal saat prepare | Saldo tidak cukup | `POST /transfers` | 409 + rollback | 409 | 35 | INSUFFICIENT_FUNDS, rolledBack=[2] | ✅ |
| F. koordinator mati | 2PC tanpa koordinator | `POST /transfers` | 503 | 503 | 1008 | COORDINATOR_UNAVAILABLE | ✅ |
| F. koordinator mati | Baca tetap jalan | `GET /customers/3` | 200 | 200 | 8 | read tidak butuh koordinator | ✅ |
| G. invarian | Total saldo awal = akhir | `GET /reports/summary` | sama | 200 | 19 | awal=102950145000, akhir=102950145000 | ✅ |

## Log
```
API: http://localhost:3000, shard aktif: 3
pelanggan contoh: shard1=7, shard2=1, shard3=3
total saldo awal (agregasi lintas shard): 102950145000
$ docker compose stop shard2
LULUS | A. shard2 mati | Health check | HTTP 200 (1011 ms) | shardsUp=2
LULUS | A. shard2 mati | Single-shard, data di shard hidup | HTTP 200 (10 ms) | tidak terpengaruh
LULUS | A. shard2 mati | Single-shard, data di shard mati | HTTP 503 (1005 ms) | SHARD_UNAVAILABLE
LULUS | A. shard2 mati | Scatter-gather (default) | HTTP 200 (1008 ms) | partial=true, failed=[2]
LULUS | A. shard2 mati | Scatter-gather (strict) | HTTP 503 (1007 ms) | SHARDS_UNAVAILABLE
LULUS | A. shard2 mati | Baca replika products (3x) | HTTP 200 (6 ms) | servedBy: 3(failover dari 2), 3, 1
LULUS | A. shard2 mati | Agregasi lintas shard | HTTP 200 (1005 ms) | partial=true, customers=6685
LULUS | A. shard2 mati | 2PC shard1->shard3 (tidak melibatkan shard2) | HTTP 200 (55 ms) | COMMITTED
LULUS | A. shard2 mati | 2PC shard1->shard2 | HTTP 503 (1015 ms) | SHARD_UNAVAILABLE, status=ABORTED, rolledBack=[1]
LULUS | A. shard2 mati | Update replika (write-all 2PC) | HTTP 503 (1015 ms) | SHARD_UNAVAILABLE
LULUS | A. shard2 mati | Checkout (butuh semua replika) | HTTP 503 (1016 ms) | SHARD_UNAVAILABLE
$ docker compose start shard2
LULUS | A. shard2 mati | Shard2 hidup kembali | HTTP 200 (9 ms) | pulih tanpa restart API
LULUS | A. shard2 mati | Replika tetap konsisten | HTTP 200 (7 ms) | consistent=true
LULUS | B. crash setelah keputusan | Transfer, crash sebelum COMMIT PREPARED | HTTP 200 (19 ms) | COMMITTING (simulasi crash setelah keputusan)
LULUS | B. crash setelah keputusan | Saldo sebelum recovery | HTTP 200 (0 ms) | 7: 19753000->19753000, 1: 12731000->12731000 (masih PREPARED)
LULUS | B. crash setelah keputusan | Recovery menyelesaikan COMMIT | HTTP 200 (5 ms) | status=COMMITTED, 7: 19728000, 1: 12756000
LULUS | C. participant restart | Transfer, crash setelah keputusan | HTTP 200 (13 ms) | COMMITTING (simulasi crash setelah keputusan)
$ docker compose stop shard2
$ docker compose start shard2
LULUS | C. participant restart | PREPARED bertahan setelah restart, lalu di-commit | HTTP 200 (5 ms) | status=COMMITTED, 1: 12756000->12761000
LULUS | D. crash sebelum keputusan | Transfer, crash setelah PREPARE | HTTP 200 (11 ms) | IN_DOUBT (simulasi crash sebelum keputusan)
menunggu 22000 ms (timeout prepared + interval recovery)...
LULUS | D. crash sebelum keputusan | Presumed abort setelah timeout | HTTP 200 (16 ms) | status=ABORTED, reason=timeout: presumed abort, saldo 7: 19723000->19723000
LULUS | E. gagal saat prepare | Satu participant gagal PREPARE | HTTP 500 (40 ms) | status=ABORTED, rolledBack=[1]
LULUS | E. gagal saat prepare | Saldo tidak cukup | HTTP 409 (35 ms) | INSUFFICIENT_FUNDS, rolledBack=[2]
$ docker compose stop coordinator
LULUS | F. koordinator mati | 2PC tanpa koordinator | HTTP 503 (1008 ms) | COORDINATOR_UNAVAILABLE
LULUS | F. koordinator mati | Baca tetap jalan | HTTP 200 (8 ms) | read tidak butuh koordinator
$ docker compose start coordinator
LULUS | G. invarian | Total saldo awal = akhir | HTTP 200 (19 ms) | awal=102950145000, akhir=102950145000
recovery terakhir: {"committed":[],"rolledBack":[],"finalized":[],"unreachable":[]}
```