// node extension/tests/lights.test.mjs  (Node 22+). The value-snipe lights (lib/lights.js) against the research's own
// signals (research/lights_fixture.py) at 451 underdog-snipe entries, each fed only the candle history the engine fetches.
// Needs the research candle cache; skips without it.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { LIGHTS, toBars, agg, upSignals, lightsOf } from '../lib/lights.js';

const here = new URL('.', import.meta.url), fx = JSON.parse(readFileSync(new URL('lights-fixture.json', here)));
const cache = (g) => new URL(`../../research/cache/${fx.cache[g]}`, here);

// pure helpers first (no cache needed)
const rows = [[0, 1, 3, 2, 2.5, 1], [60, 2, 4, 2.5, 3, 2], [180, 1, 5, 3, 4, 3]]; // the 120 s bar is missing
const B = toBars(rows, 60, 300); // the grid stops at the newest row (180), never past it
assert.deepEqual(B.t, [0, 60, 120, 180]);
assert.deepEqual([B.o[2], B.h[2], B.l[2], B.c[2], B.v[2]], [3, 3, 3, 3, 0]); // a gap is flat at the last close, no volume
assert.deepEqual(toBars(rows, 60, 200).t, [0, 60, 120]); // the 180 s bar is still open at 200 s
const A = agg(B, 2, 60);
assert.deepEqual([A.t, A.h, A.l, A.c, A.v], [[0, 120], [4, 5], [1, 1], [3, 4], [3, 3]]);
const none = lightsOf(null, 1);
assert.equal(none.lit, 0); assert.equal(none.known, 0); assert.match(none.lights[0].tip, /Waiting for candles/);
const lit = lightsOf({ pull3: [1, 1, 1], stoch: [-1] }, -1); // underdog Down: Up candles run toward the favourite
assert.deepEqual(lit.lights.filter((l) => l.lit).map((l) => l.id), ['pull3', 'stoch']);
assert.deepEqual([lightsOf({ roc: [-1, -1, 1], stoch: [-1] }, -1).k, lit.n], [3, 28]); // a 2-of-3 light adds 2 to the total
assert.deepEqual([lit.side, lit.mine], ['down', false]); assert.match(lit.lights[6].tip, /ran toward the favourite\./);
const held = lightsOf({ pull3: [1, 1, 1] }, -1, true); // holding Down: same dots, worded for your side
assert.deepEqual([held.side, held.mine, held.lights[6].lit], ['down', true, true]);
assert.match(held.lights[6].tip, /ran toward the other side\./); assert.match(held.lights[0].tip, /on your side of the cloud/);

if (!Object.keys(fx.cache).every((g) => existsSync(cache(g)))) {
  console.log('lights: helpers ok; research candle cache missing, parity check skipped');
  process.exit(0);
}

// full bars from the cache, then per entry only the window the engine fetches (engine/candles.js PAGES × 300)
const full = (g) => toBars(JSON.parse(readFileSync(cache(g))), +g, 4e9);
const m1 = full('60'), h1 = full('3600'), d1 = full('86400'), m5 = agg(m1, 5, 60), m15 = agg(m1, 15, 60);
const win = (B, gran, nowS, n) => {
  const to = Math.floor(nowS / gran) * gran - gran, from = to - (n - 1) * gran;
  const i = B.t.findIndex((t) => t >= from), j = B.t.findLastIndex((t) => t <= to) + 1;
  return Object.fromEntries(Object.entries(B).map(([k, x]) => [k, x.slice(i, j)]));
};
const miss = {}, total = {};
for (const { t, up } of fx.rows) {
  const b15 = win(m15, 900, t, 600), b60 = win(h1, 3600, t, 1200);
  const bars = { 1: win(m1, 60, t, 300), 5: win(m5, 300, t, 300), 15: b15, 30: agg(b15, 2, 900), 60: b60, 240: agg(b60, 4, 3600), 1440: win(d1, 86400, t, 300) };
  const js = upSignals(bars, t);
  for (const L of LIGHTS) {
    total[L.id] = (total[L.id] ?? 0) + 1;
    if (JSON.stringify(js[L.id]) !== JSON.stringify(up[L.id])) miss[L.id] = (miss[L.id] ?? 0) + 1;
  }
}
const report = LIGHTS.map((L) => `${L.id} ${(100 * (1 - (miss[L.id] ?? 0) / total[L.id])).toFixed(1)}%`).join(', ');
console.log(`lights: agreement with research over ${fx.rows.length} entries: ${report}`);
for (const L of LIGHTS) assert.ok((miss[L.id] ?? 0) / total[L.id] <= 0.01, `${L.id} differs from the research on ${miss[L.id]} of ${total[L.id]} entries`);
console.log('lights: ok');
