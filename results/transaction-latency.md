# Latensi Transaksi: 1PC vs 2PC (konfigurasi 3 shard)

Diukur dengan autocannon, 1 koneksi (tanpa kontensi lock) agar yang terlihat murni biaya protokol.
Lingkungan sama dengan benchmark utama (2 vCPU Xeon 2.3 GHz, PostgreSQL 16 native, Node 22).

| Operasi | Shard terlibat | Protokol | Req/s | Latensi rata-rata (ms) | p99 (ms) |
|---|---|---|---|---|---|
| Transfer 7 → 10 (satu shard) | 1 | 1PC (transaksi lokal) | 870.64 | 0.56 | 4 |
| Transfer 7 → 1 (shard1 → shard2) | 2 | 2PC | 439.90 | 1.69 | 5 |
| Checkout pelanggan 7 (shard pelanggan + 3 replika products) | 3 | 2PC | 285.72 | 2.62 | 7 |

Perintah:

```bash
npx autocannon -c 1 -d 10 -m POST -H content-type=application/json -b '{"fromId":7,"toId":10,"amount":1}' http://localhost:3000/transfers
npx autocannon -c 1 -d 10 -m POST -H content-type=application/json -b '{"fromId":7,"toId":1,"amount":1}'  http://localhost:3000/transfers
npx autocannon -c 1 -a 2000 -m POST -H content-type=application/json -b '{"customerId":7,"items":[{"productId":200,"qty":1}]}' http://localhost:3000/orders
```

(Sebelum mengukur checkout, harga produk 200 diubah ke 1000 lewat `PUT /products/200` agar saldo pelanggan cukup untuk 2000 pesanan.)
