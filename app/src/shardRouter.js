// Penentuan lokasi data: shard = FNV-1a(customer_id) mod jumlah_shard
// Hash (bukan range) dipilih agar distribusi merata dan tidak ada "hot shard"
// untuk pelanggan baru (ID terus naik).
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function shardFor(customerId, shardCount) {
  return fnv1a(String(customerId)) % shardCount; // indeks 0-based
}

module.exports = { fnv1a, shardFor };
