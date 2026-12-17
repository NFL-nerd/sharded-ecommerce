# Hasil Benchmark (autocannon)

Parameter: `-c 20 -d 15`, pemanasan 5 s, 1 run per skenario. Waktu: 2026-12-17T03:22:24.786Z

Lingkungan: AMD Ryzen 3 3250U with Radeon Graphics          (4 core), RAM 13.95 GB, win32 10.0.26300, Node v22.20.0

| Skenario | Shard | Req/s | Latensi rata-rata (ms) | p50 (ms) | p99 (ms) | Total request | Error |
|---|---|---|---|---|---|---|---|
| GET /customers/7 (single-shard) | 1 | 692.47 | 28.29 | 24 | 114 | 10387 | 0 |
| GET /customers (scatter-gather) | 1 | 541.21 | 36.47 | 31 | 122 | 8118 | 0 |
| GET /products (replica read) | 1 | 653.07 | 30.1 | 29 | 58 | 9796 | 0 |
| GET /customers/7 (single-shard) | 2 | 759.94 | 25.79 | 24 | 60 | 11399 | 0 |
| GET /customers (scatter-gather) | 2 | 473.34 | 41.74 | 39 | 92 | 7100 | 0 |
| GET /products (replica read) | 2 | 631.8 | 31.15 | 30 | 61 | 9477 | 0 |
| GET /customers/7 (single-shard) | 3 | 758.27 | 25.87 | 24 | 57 | 11374 | 0 |
| GET /customers (scatter-gather) | 3 | 367.2 | 53.99 | 51 | 121 | 5508 | 0 |
| GET /products (replica read) | 3 | 609.47 | 32.32 | 30 | 73 | 9142 | 0 |

## Perbandingan relatif terhadap 1 shard (req/s)

| Skenario | 1 shard | 2 shard | 3 shard |
|---|---|---|---|
| GET /customers/7 (single-shard) | 692.47 (100%) | 759.94 (109.74%) | 758.27 (109.5%) |
| GET /customers (scatter-gather) | 541.21 (100%) | 473.34 (87.46%) | 367.2 (67.85%) |
| GET /products (replica read) | 653.07 (100%) | 631.8 (96.74%) | 609.47 (93.32%) |
