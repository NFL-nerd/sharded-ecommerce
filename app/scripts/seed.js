// =====================================================================
// SEED DATA: membuat skema & data sintetis yang DETERMINISTIK (PRNG dengan
// seed tetap) sehingga konfigurasi 1, 2, 3 shard berisi data yang sama persis.
//
//   node scripts/seed.js                (pakai SHARD_COUNT dari env)
//   CUSTOMERS=20000 ORDERS=60000 node scripts/seed.js
//
// Data lama di SEMUA shard (termasuk shard yang tidak dipakai) dihapus dulu,
// lalu customers/orders dibagi sesuai fungsi hash, products disalin ke semua shard.
// =====================================================================
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const cfg = require('../src/config');
const { shardFor } = require('../src/shardRouter');

const N_CUSTOMERS = parseInt(process.env.CUSTOMERS || '10000', 10);
const N_PRODUCTS = parseInt(process.env.PRODUCTS || '200', 10);
const N_ORDERS = parseInt(process.env.ORDERS || '30000', 10);
const BATCH = 2000;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261217);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const FIRST = ['Andi', 'Budi', 'Citra', 'Dewi', 'Eka', 'Fajar', 'Gita', 'Hadi', 'Intan', 'Joko', 'Kartika', 'Lukman', 'Maya', 'Nanda',
  'Oki', 'Putri', 'Rizki', 'Sari', 'Tono', 'Umi', 'Vina', 'Wahyu', 'Yoga', 'Zahra', 'Asep', 'Siti', 'Dimas', 'Rina', 'Agus', 'Nur'];
const LAST = ['Pratama', 'Saputra', 'Wijaya', 'Hidayat', 'Nugroho', 'Lestari', 'Kusuma', 'Setiawan', 'Rahmawati', 'Gunawan',
  'Permana', 'Suryadi', 'Maulana', 'Santoso', 'Firmansyah', 'Ramadhan', 'Anggraini', 'Hakim', 'Sunarya', 'Kurniawan'];
const CITIES = ['Sukabumi', 'Bandung', 'Jakarta', 'Bogor', 'Bekasi', 'Surabaya', 'Yogyakarta', 'Semarang', 'Medan', 'Makassar', 'Denpasar', 'Malang'];
const CATEGORIES = {
  Elektronik: ['Earphone', 'Powerbank', 'Mouse', 'Keyboard', 'Speaker', 'Smartwatch', 'Kabel USB-C', 'Charger'],
  Fashion: ['Kaos', 'Kemeja', 'Celana Jeans', 'Jaket', 'Sepatu', 'Topi', 'Tas Ransel', 'Hijab'],
  Makanan: ['Kopi Bubuk', 'Keripik', 'Sambal', 'Teh Celup', 'Madu', 'Cokelat', 'Kacang', 'Mie Instan'],
  Buku: ['Novel', 'Komik', 'Buku Pemrograman', 'Kamus', 'Buku Resep', 'Majalah', 'Atlas', 'Buku Anak'],
  Olahraga: ['Matras Yoga', 'Dumbbell', 'Bola Futsal', 'Raket', 'Botol Minum', 'Tali Skipping', 'Sarung Tangan', 'Jersey'],
  'Rumah Tangga': ['Panci', 'Sapu', 'Lampu LED', 'Gelas', 'Rak Piring', 'Sprei', 'Handuk', 'Dispenser'],
  Kecantikan: ['Sabun Wajah', 'Lip Tint', 'Serum', 'Sunscreen', 'Masker', 'Parfum', 'Shampoo', 'Body Lotion'],
};

async function connect(url, label) {
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 3000 });
  try {
    await c.connect();
    return c;
  } catch (err) {
    console.warn(`  ! ${label} tidak bisa dihubungi (${err.message}) -> dilewati`);
    return null;
  }
}

async function insertUnnest(client, table, columns, types, rows) {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const arrays = columns.map((_, ci) => chunk.map((r) => r[ci]));
    const params = types.map((t, ci) => `$${ci + 1}::${t}[]`).join(', ');
    await client.query(`INSERT INTO ${table} (${columns.join(', ')}) SELECT * FROM unnest(${params})`, arrays);
  }
}

async function main() {
  const t0 = Date.now();
  const schema = fs.readFileSync(path.join(__dirname, '..', 'sql', 'shard-schema.sql'), 'utf8');
  const coordSchema = fs.readFileSync(path.join(__dirname, '..', 'sql', 'coordinator-schema.sql'), 'utf8');
  console.log(`Seed: ${N_CUSTOMERS} customers, ${N_PRODUCTS} products, ${N_ORDERS} orders -> ${cfg.shardCount} shard aktif`);

  // 1) Bersihkan SEMUA shard (agar sisa data konfigurasi sebelumnya tidak tertinggal)
  const all = [];
  for (let i = 0; i < cfg.allShardUrls.length; i++) all.push(await connect(cfg.allShardUrls[i], `shard${i + 1}`));
  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    if (!c) continue;
    const { rows } = await c.query(`SELECT gid FROM pg_prepared_xacts WHERE database = current_database()`);
    for (const r of rows) await c.query(`ROLLBACK PREPARED '${r.gid}'`);
    await c.query(schema);
    await c.query('TRUNCATE order_items, orders, wallet_ledger, customers, products RESTART IDENTITY CASCADE');
  }
  const active = all.slice(0, cfg.shardCount);
  if (active.some((c) => !c)) throw new Error('semua shard aktif harus hidup saat seeding');

  const coord = await connect(cfg.coordinatorUrl, 'coordinator');
  if (coord) {
    await coord.query(coordSchema);
    await coord.query('TRUNCATE tx_log');
  }

  // 2) PRODUCTS -> direplikasi ke semua shard aktif
  const products = [];
  const catNames = Object.keys(CATEGORIES);
  for (let id = 1; id <= N_PRODUCTS; id++) {
    const cat = catNames[(id - 1) % catNames.length];
    const base = pick(CATEGORIES[cat]);
    const price = Math.round(randInt(15, 750) * 1000);
    products.push([id, `${base} ${pick(['Lite', 'Pro', 'Plus', 'Max', 'Mini', 'Classic', 'Premium'])} #${id}`, cat, price, 1000000]);
  }
  for (const c of active) {
    await insertUnnest(c, 'products', ['id', 'name', 'category', 'price', 'stock'], ['int', 'text', 'text', 'numeric', 'int'], products);
  }

  // 3) CUSTOMERS -> di-shard berdasarkan hash(customer_id)
  const custByShard = active.map(() => []);
  const balanceOf = new Map();
  for (let id = 1; id <= N_CUSTOMERS; id++) {
    const first = pick(FIRST);
    const last = pick(LAST);
    const balance = randInt(500, 20000) * 1000;
    balanceOf.set(id, balance);
    custByShard[shardFor(id, cfg.shardCount)].push([
      id, `${first} ${last}`, `${first}.${last}${id}@mail.test`.toLowerCase(), pick(CITIES), balance,
    ]);
  }
  for (let s = 0; s < active.length; s++) {
    await insertUnnest(active[s], 'customers', ['id', 'name', 'email', 'city', 'balance'],
      ['bigint', 'text', 'text', 'text', 'numeric'], custByShard[s]);
  }

  // 4) ORDERS + ORDER_ITEMS -> ikut shard pelanggannya (co-location)
  const ordersByShard = active.map(() => []);
  const itemsByShard = active.map(() => []);
  const start = Date.UTC(2026, 0, 1);
  const span = Date.UTC(2026, 11, 1) - start;
  for (let oid = 1; oid <= N_ORDERS; oid++) {
    const cid = randInt(1, N_CUSTOMERS);
    const s = shardFor(cid, cfg.shardCount);
    const nItems = randInt(1, 4);
    const chosen = new Set();
    while (chosen.size < nItems) chosen.add(randInt(1, N_PRODUCTS));
    let total = 0;
    for (const pid of chosen) {
      const qty = randInt(1, 3);
      const price = products[pid - 1][3];
      total += qty * price;
      itemsByShard[s].push([oid, pid, qty, price]);
    }
    ordersByShard[s].push([oid, cid, 'PAID', total, new Date(start + rand() * span).toISOString()]);
  }
  for (let s = 0; s < active.length; s++) {
    await insertUnnest(active[s], 'orders', ['id', 'customer_id', 'status', 'total', 'created_at'],
      ['bigint', 'bigint', 'text', 'numeric', 'timestamptz'], ordersByShard[s]);
    await insertUnnest(active[s], 'order_items', ['order_id', 'product_id', 'qty', 'unit_price'],
      ['bigint', 'int', 'int', 'numeric'], itemsByShard[s]);
    await active[s].query('ANALYZE');
  }

  console.log('Distribusi data:');
  for (let s = 0; s < active.length; s++) {
    console.log(`  shard${s + 1}: ${custByShard[s].length} customers, ${ordersByShard[s].length} orders, ${itemsByShard[s].length} items, ${products.length} products (replika)`);
  }
  const totalBalance = [...balanceOf.values()].reduce((a, b) => a + b, 0);
  console.log(`  total saldo awal semua pelanggan: ${totalBalance}`);
  console.log(`Selesai dalam ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  await Promise.all([...all, coord].filter(Boolean).map((c) => c.end()));
}

main().catch((err) => {
  console.error('Seed gagal:', err.message);
  process.exit(1);
});
