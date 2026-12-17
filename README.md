# Sharded E-Commerce — Aplikasi Web dengan Basis Data Terdistribusi

Aplikasi REST API e-commerce (pelanggan, produk, pesanan, dompet saldo) di atas **3 shard PostgreSQL 16**
yang dijalankan dengan **Docker Compose**. Sharding dilakukan di level aplikasi (Node.js + Express).

| Fitur tugas | Implementasi |
|---|---|
| ≥ 3 shard + Docker Compose | `shard1`, `shard2`, `shard3` + `coordinator` (log 2PC) + `app` di `docker-compose.yml` |
| Fragmentasi & alokasi | `customers`, `orders`, `order_items`, `wallet_ledger` di-shard dengan kunci **`customer_id`** (hash FNV-1a mod N); `products` **direplikasi penuh** ke semua shard |
| Query satu shard | `GET /customers/:id`, `GET /customers/:id/orders` |
| Scatter-gather | `GET /customers` (merge terurut + keyset pagination) |
| Agregasi lintas shard | `GET /reports/summary`, `/reports/sales-by-category`, `/reports/customers-by-city`, `/reports/top-products` |
| Transaksi lintas shard | **2PC** dengan `PREPARE TRANSACTION`: `POST /transfers`, `POST /orders`, `PUT /products/:id` |
| Penanganan kegagalan | rollback otomatis, log keputusan di koordinator, recovery berkala, *presumed abort* |
| Uji kegagalan node | `node scripts/failure-test.js` → `results/failure-test.md` |
| Benchmark 1/2/3 shard | `node scripts/benchmark.js` → `results/benchmark-summary.md` |

## Arsitektur

```
                  ┌──────────────────────────────┐
  autocannon ───► │  app (Node.js, port 3000)    │
  / browser       │  • shard router (hash)       │
                  │  • scatter-gather + merge    │
                  │  • koordinator 2PC + recovery│
                  └───┬────────┬────────┬────┬───┘
                      │        │        │    │ tx_log
               ┌──────▼─┐ ┌────▼───┐ ┌──▼─────┐ ┌▼───────────┐
               │ shard1 │ │ shard2 │ │ shard3 │ │ coordinator│
               │ :5433  │ │ :5434  │ │ :5435  │ │ :5436      │
               └────────┘ └────────┘ └────────┘ └────────────┘
   customers/orders/items/ledger: dibagi per hash(customer_id)
   products: salinan lengkap di setiap shard
```

## Prasyarat

- Docker Desktop (Windows/macOS) atau Docker Engine + Compose v2 (Linux)
- Node.js ≥ 20 di komputer host (untuk autocannon, skrip benchmark & uji kegagalan)

## Cara menjalankan

```bash
# 1. Jalankan semua container (3 shard + koordinator + API)
docker compose up -d --build

# 2. Isi data contoh (10.000 pelanggan, 200 produk, 30.000 pesanan)
docker compose exec app node scripts/seed.js

# 3. Coba
curl http://localhost:3000/health
curl http://localhost:3000/customers/7
curl http://localhost:3000/customers
curl http://localhost:3000/products
curl http://localhost:3000/reports/summary
```

**Tampilan web:** buka http://localhost:3000/ di browser. Ada halaman toko (katalog, keranjang, checkout), pencarian dan daftar pelanggan, transfer saldo, laporan, dan log transaksi. Peta shard di bagian atas menyala setiap kali sebuah aksi menghubungi shard, dan berubah merah kalau shard mati. Daftar endpoint API ada di http://localhost:3000/api.

Besar data bisa diatur: `docker compose exec -e CUSTOMERS=20000 -e ORDERS=60000 app node scripts/seed.js`.

### Mengganti jumlah shard (1, 2, atau 3)

```bash
# Linux/macOS/Git Bash
SHARD_COUNT=1 docker compose up -d --no-deps --force-recreate app
docker compose exec app node scripts/seed.js     # data dibagi ulang sesuai jumlah shard

# Windows PowerShell
$env:SHARD_COUNT=1; docker compose up -d --no-deps --force-recreate app
docker compose exec app node scripts/seed.js
```

Ketiga container shard tetap hidup; API hanya memakai `SHARD_COUNT` shard pertama.

### Benchmark (otomatis untuk 1, 2, 3 shard)

```bash
npm install                  # memasang autocannon
node scripts/benchmark.js    # ±5 menit
```

Skrip ini, untuk setiap konfigurasi, me-restart API dengan `SHARD_COUNT` yang sesuai, menjalankan seed,
pemanasan 5 detik, lalu menjalankan tiga skenario yang setara dengan:

```bash
npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
npx autocannon -c 20 -d 15 http://localhost:3000/customers
npx autocannon -c 20 -d 15 http://localhost:3000/products
```

Hasil (req/s, latensi rata-rata, p50, p99) tersimpan di `results/benchmark-summary.md|json|csv`,
data mentah autocannon di `results/raw/`. Opsi: `RUNS=3` (ulang 3x lalu dirata-rata), `SHARDS=1,3`,
`DURATION=15`, `CONNECTIONS=20`.

Benchmark manual juga bisa: ganti `SHARD_COUNT`, seed, lalu jalankan tiga perintah `npx autocannon` di atas.

### Uji kegagalan node & 2PC

```bash
node scripts/failure-test.js   # ±1 menit, butuh SHARD_COUNT=3
```

Skrip mematikan/menyalakan container (`docker compose stop|start`) dan memeriksa 25 kondisi:
shard mati (read single-shard, scatter-gather parsial vs strict, failover replika, 2PC abort),
crash koordinator sebelum/sesudah keputusan, participant restart saat PREPARED, koordinator mati,
dan invarian total saldo. Hasil: `results/failure-test.md`.

Uji manual:

```bash
docker compose stop shard2
curl http://localhost:3000/customers              # 200, meta.partial = true
curl "http://localhost:3000/customers?strict=true" # 503
curl http://localhost:3000/products               # 200, dilayani replika lain
docker compose start shard2
```

### Demo untuk video

```bash
node scripts/demo.js                                     # semua fitur berurutan
node scripts/post.js /transfers fromId=7 toId=1 amount=50000   # panggil API tanpa repot JSON
node scripts/post.js /orders customerId=7 items=3x1,5x2
node scripts/post.js GET /customers/7
```

## Daftar endpoint

| Method | Path | Keterangan |
|---|---|---|
| GET | `/health` | status tiap shard & koordinator |
| GET | `/customers/:id` | **single-shard** (routing hash) |
| GET | `/customers/:id/orders` | single-shard, join lokal orders–items–products |
| GET | `/customers?limit=20&after=0&city=&strict=false` | **scatter-gather**, merge terurut berdasarkan id |
| POST | `/customers` | `{name,email,city,balance}` → ID global + routing |
| GET | `/products?limit=20&offset=0&category=` | baca replika (round-robin + failover) |
| GET | `/products/:id/replicas` | bandingkan isi replika di semua shard |
| PUT | `/products/:id` | `{price?,stock?}` → **2PC write-all** ke semua replika |
| POST | `/transfers` | `{fromId,toId,amount}` → **2PC** debit/kredit lintas shard |
| POST | `/orders` | `{customerId,items:[{productId,qty}]}` → **2PC** checkout |
| GET | `/reports/summary` | agregasi global + distribusi data per shard |
| GET | `/reports/sales-by-category` | SUM/COUNT per shard → digabung |
| GET | `/reports/customers-by-city` | AVG global dari SUM/COUNT |
| GET | `/reports/top-products?limit=10` | top-N global dari total per produk |
| GET | `/transactions`, `/transactions/:txid` | log 2PC di koordinator |
| POST | `/admin/recover` | jalankan recovery 2PC sekarang |
| GET | `/admin/route/:customerId` | lihat shard tujuan sebuah id |

Simulasi kegagalan 2PC: tambahkan `?simulate=crash_after_prepare`, `crash_after_decision`,
atau `fail_on_last_shard` ke `POST /transfers` atau `POST /orders`.

## Struktur repositori

```
docker-compose.yml          3 shard + koordinator + app
app/
  Dockerfile
  sql/shard-schema.sql      skema tiap shard (juga dipakai init container)
  sql/coordinator-schema.sql
  src/index.js              Express app, health, error handler, loop recovery
  src/config.js             SHARD_URLS, SHARD_COUNT, timeout
  src/db.js                 pool per shard, queryShard(), scatter()
  src/shardRouter.js        FNV-1a hash → shard
  src/routes/customers.js   single-shard & scatter-gather
  src/routes/products.js    replica read & write-all 2PC
  src/routes/reports.js     agregasi lintas shard
  src/routes/transactions.js transfer, checkout, log tx, admin
  src/tx/twoPhaseCommit.js  koordinator 2PC + recovery
  scripts/seed.js           data sintetis deterministik
scripts/
  benchmark.js              benchmark 1/2/3 shard
  failure-test.js           uji kegagalan node & 2PC
  demo.js                   demo untuk presentasi
results/                    hasil benchmark & uji kegagalan
```

## Catatan

- Port 5433–5436 dan 3000 harus kosong. Kalau bentrok, ubah bagian `ports` di `docker-compose.yml`.
- `docker compose down -v` menghapus semua container beserta datanya.
- Shard key memakai hash modulo; menambah shard berarti data harus dipindah ulang (di proyek ini lewat seed ulang).
  Di produksi biasanya memakai consistent hashing atau *virtual shard* agar perpindahan data minimal.
