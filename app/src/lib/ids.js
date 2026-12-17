// Generator ID global tanpa koordinasi (mirip Snowflake, tapi muat di 2^53
// supaya aman di JavaScript): (ms sejak 2026-01-01) * 4096 + nodeId * 256 + urutan
const cfg = require('../config');

const EPOCH = Date.UTC(2026, 0, 1);
let lastMs = 0;
let seq = 0;

function nextId() {
  let ms = Date.now() - EPOCH;
  if (ms === lastMs) {
    seq = (seq + 1) % 256;
    if (seq === 0) {
      while (ms <= lastMs) ms = Date.now() - EPOCH; // tunggu milidetik berikutnya
    }
  } else {
    seq = 0;
  }
  lastMs = ms;
  return ms * 4096 + cfg.nodeId * 256 + seq;
}

module.exports = { nextId };
