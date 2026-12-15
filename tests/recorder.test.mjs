// node extension/tests/recorder.test.mjs  (Node 22+; no dependencies). engine/recorder.js with a fake clock and a fake
// write store (docs/recorder-spec.md 9.1).
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { REC_V, KEEP_DAYS, recSlugs, ladderOf, diffLadder, applyEvent, tradeSide, pruneCutoff, pruneRecording, createRecorder, recSummary, exportRecording } from '../engine/recorder.js';
import { parseBook } from '../engine/ws.js';
import { slugOf, windowStart } from '../lib/markets.js';

const S0 = Date.UTC(2026, 11, 12, 22, 0, 0) / 1000; // a 15m boundary
const A = slugOf('btc', '5m', S0), B = slugOf('btc', '5m', S0 + 300), C = slugOf('btc', '15m', S0); // recorded from 22:00:05 to 22:05:05
const MS = (s) => s * 1000;
const ISO = (ms) => new Date(ms).toISOString().replace('Z', '456789Z'); // the server's ns ISO
const DAY = 86400e3;

// one MARKET_DATA message as ws.js hands it over: (slug, parseBook(md), md)
function msg(slug, bids, offers, at, vol = 100) {
  const lv = (xs) => xs.map(([p, q]) => ({ px: { value: p.toFixed(4), currency: 'USD' }, qty: String(q) }));
  const md = { marketSlug: slug, bids: lv(bids), offers: lv(offers), transactTime: ISO(at), stats: { sharesTraded: String(vol) } };
  return [slug, parseBook(md), md];
}
const trade = (slug, id, px, qty, at, intent = 'ORDER_INTENT_BUY_LONG', side) => ({
  marketSlug: slug, id, price: { value: px.toFixed(4) }, quantity: { value: qty.toFixed(4) }, tradeTime: ISO(at), taker: { intent, side },
});

const key = (k) => JSON.stringify(k);
function env(t0, shared, skew = 0) { // clock.t is server time; the PC's clock reads skew ms more
  const clock = { t: t0 }, store = shared ?? { rec: new Map(), recgaps: new Map(), recclock: new Map(), meta: new Map() };
  const batches = [];
  let mode = 'ok', release = null;
  const write = (b) => {
    batches.push(b);
    if (mode === 'reject') return Promise.reject(new Error('QuotaExceededError'));
    const apply = () => {
      for (const r of b.rec) { assert.ok(!store.rec.has(key(r.k)), `row overwritten: ${key(r.k)}`); store.rec.set(key(r.k), r); }
      for (const g of b.recgaps) store.recgaps.set(g.from, g);
      for (const c of b.recclock) store.recclock.set(c.at, c);
      for (const m of b.meta) store.meta.set(m.k, m);
    };
    if (mode === 'hang') return new Promise((ok) => { release = () => { apply(); ok(); }; });
    apply();
    return Promise.resolve();
  };
  const rec = createRecorder({ write, now: () => clock.t + skew, serverNow: () => clock.t });
  let cur = null;
  const tick = async (r, stats) => { cur = r; return rec.tick(r, stats); };
  const at = (ms) => { clock.t = ms; };
  // the engine ticks every 250 ms: walk to `ms` a second at a time with the current reason, then tick there with `r`
  const go = async (ms, r = cur, stats) => {
    while (clock.t + 1000 < ms) { clock.t += 1000; await rec.tick(cur); }
    clock.t = ms;
    return tick(r, stats);
  };
  const rows = () => [...store.rec.values()];
  const gaps = () => [...store.recgaps.values()].sort((a, b) => a.from - b.from);
  return { clock, store, batches, rec, tick, at, go, rows, gaps, setMode: (m) => { mode = m; }, release: () => release?.() };
}

// ---------- 1. recSlugs ----------
{
  const t0 = S0 + 7;
  let prev = null, changes = 0;
  for (let s = t0; s < t0 + 1800; s++) {
    const set = recSlugs(s);
    assert.ok(set.includes(slugOf('btc', '5m', windowStart('5m', s))) && set.includes(slugOf('btc', '15m', windowStart('15m', s))), `current windows at ${s}`);
    assert.ok(set.length >= 3 && set.length <= 4, `${set.length} slugs at ${s}`);
    assert.ok(set.every((x) => x.startsWith('cpc-btc-updown-5m-') || x.startsWith('cpc-btc-updown-15m-')));
    if (prev && set.join() !== prev.join()) { changes++; assert.equal(s % 300, 5, `changed at ${s % 300} s past a boundary`); }
    prev = set;
  }
  assert.equal(changes, 6);
  const next = S0 + 600;
  assert.ok(recSlugs(next - 295).includes(slugOf('btc', '5m', next)));
  assert.ok(!recSlugs(next - 296).includes(slugOf('btc', '5m', next)));
  assert.deepEqual(recSlugs(S0 + 10).sort(), [A, B, C].sort());
}

// ---------- 2–4. rows, units, trades ----------
{
  const e = env(MS(S0) + 10e3);
  e.rec.boot(null);
  await e.tick(null);
  // 3. units: 0.47 bid -> 47, 0.48 offer -> −48, qty "1040.55" -> 104055, x from the ns ISO transactTime
  assert.deepEqual([...ladderOf(parseBook({ bids: [{ px: { value: '0.4700' }, qty: '1040.55' }], offers: [{ px: { value: '0.4700' }, qty: '1' }] }))], [[47, 104055], [-47, 100]]);
  await e.go(MS(S0) + 20e3);
  e.rec.book(...msg(A, [[0.47, 1040.55], [0.46, 10]], [[0.48, 5]], MS(S0) + 19970, 1000.5));
  await e.go(MS(S0) + 20100);
  e.rec.book(...msg(A, [[0.47, 1040.55], [0.46, 11]], [[0.48, 5]], MS(S0) + 20050, 1001)); // one qty changes
  await e.go(MS(S0) + 20200);
  e.rec.book(...msg(A, [[0.47, 1040.55]], [[0.48, 5]], MS(S0) + 20150, 1002)); // a level goes
  await e.go(MS(S0) + 20300);
  e.rec.book(...msg(A, [[0.47, 1040.55]], [[0.48, 5]], MS(S0) + 20150, 1002)); // identical: nothing
  await e.go(MS(S0) + 59999);
  e.rec.book(...msg(A, [[0.47, 1040.55]], [[0.48, 6]], MS(S0) + 59990, 1003));
  await e.go(MS(S0) + 60000);
  e.rec.book(...msg(A, [[0.47, 1040.55]], [[0.48, 6]], MS(S0) + 59990, 1003)); // a new minute: a new row, full
  // 4. trades: a dupe id, a merge on (ms, px, up), a different up, a print from before boot
  const t1 = MS(S0) + 60040;
  for (const tr of [trade(A, 'a1', 0.47, 2, t1), trade(A, 'a1', 0.47, 2, t1), trade(A, 'a2', 0.47, 3, t1), trade(A, 'a3', 0.47, 1, t1, 'ORDER_INTENT_SELL_LONG'), trade(A, 'a4', 0.5, 1, MS(S0) + 9000)]) e.rec.trade(tr);
  await e.tick(null);
  // the rollover flushes exactly the rows below the new minute and sets lastAt to its start
  const b = e.batches.at(-1);
  assert.deepEqual(b.rec.map((r) => r.k.slice(0, 2)), [[S0, A]]);
  assert.equal(b.meta[0].v.lastAt, MS(S0 + 60));
  const r0 = b.rec[0], x = (ms) => ms - MS(S0);
  assert.deepEqual(r0.b, [
    [20000, x(MS(S0) + 19970), 1, 47, 104055, 46, 1000, -48, 500],
    [20100, x(MS(S0) + 20050), 0, 46, 1100],
    [20200, x(MS(S0) + 20150), 0, 46, 0],
    [59999, x(MS(S0) + 59990), 0, -48, 600],
  ]);
  assert.deepEqual([r0.tr, r0.vol], [[], [100050, 100300]]);
  assert.equal(Date.parse(ISO(MS(S0) + 19970)), MS(S0) + 19970);
  await e.go(MS(S0) + 76e3);
  e.rec.trade(trade(A, 'a5', 0.47, 1, MS(S0) + 75e3)); // newest is now 75 s
  e.rec.trade(trade(A, 'a6', 0.47, 1, MS(S0) + 75e3 - 60001)); // more than 60 s older than the newest: a replay
  e.rec.trade(trade(A, 'a7', 0.47, 1, MS(S0) + 75e3 - 60000));
  await e.go(MS(S0 + 120), null, { wireBytes: 5, busyMs: 1.4, staleSubMsgs: 2, ext: 'permessage-deflate', err: null });
  const r1 = e.batches.at(-1).rec[0];
  assert.deepEqual(r1.k.slice(0, 2), [S0 + 60, A]);
  assert.deepEqual(r1.b, [[0, x(MS(S0) + 59990) - 60000, 1, 47, 104055, -48, 600]]);
  assert.deepEqual(r1.tr, [40, 47, 500, 1, 40, 47, 100, 0, 15000, 47, 100, 1, -45000, 47, 100, 1]);
  assert.deepEqual(e.batches.at(-1).meta[0].v.stats, { since: MS(S0) + 10e3, wireBytes: 5, busyMs: 1, dupTrades: 3, staleSubMsgs: 2, ext: 'permessage-deflate', err: null });
  // tradeSide: the five intents, and the UNDEFINED fallback to taker.side
  assert.deepEqual(['BUY_LONG', 'SELL_SHORT', 'SELL_LONG', 'BUY_SHORT'].map((i) => tradeSide({ intent: `ORDER_INTENT_${i}` })), [1, 1, 0, 0]);
  assert.deepEqual(['ORDER_SIDE_BUY', 'ORDER_SIDE_SELL', undefined].map((side) => tradeSide({ intent: 'ORDER_INTENT_UNDEFINED', side })), [1, 0, -1]);
  assert.equal(tradeSide({}), -1);
  // diff and replay helpers
  const p = new Map([[47, 100], [-48, 5]]), n = new Map([[47, 100], [46, 3]]);
  assert.deepEqual(diffLadder(p, n), [46, 3, -48, 0]);
  assert.deepEqual([...applyEvent(new Map(p), [0, 0, 0, ...diffLadder(p, n)])].sort(), [...n].sort());
}

// ---------- 5. gaps ----------
{
  const e = env(MS(S0) + 10e3);
  e.rec.boot(null);
  await e.tick(null);
  await e.go(MS(S0) + 11e3);
  e.rec.book(...msg(A, [[0.5, 1]], [[0.51, 1]], MS(S0) + 11e3));
  await e.go(MS(S0) + 13e3);
  await e.tick('socket'); // noticed 2 s after the last message
  await e.go(MS(S0) + 14e3);
  await e.tick('resub');
  await e.go(MS(S0) + 14500);
  await e.tick(null);
  e.rec.book(...msg(A, [[0.5, 1]], [[0.51, 1]], MS(S0) + 14500)); // unchanged, but the first after a gap: full
  // input is ignored in off, key and rejected, and for slugs outside recSlugs
  for (const r of ['off', 'key', 'rejected']) {
    await e.go(e.clock.t + 1000);
    await e.tick(r);
    e.rec.book(...msg(A, [[0.4, 1]], [[0.41, 1]], e.clock.t));
    e.rec.trade(trade(A, `x-${r}`, 0.4, 1, e.clock.t));
  }
  await e.go(MS(S0) + 20e3, null);
  e.rec.book(...msg('cpceth-eth-updown-5m-2026-12-12-2200z', [[0.5, 1]], [], e.clock.t));
  e.rec.book(...msg(slugOf('btc', '5m', S0 - 300), [[0.5, 1]], [], e.clock.t)); // ended at 22:00, dropped from 22:00:05
  e.rec.book(...msg(B, [[0.3, 1]], [], e.clock.t));
  await e.go(MS(S0) + 30e3, 'socket');
  await e.go(MS(S0 + 60));
  const g1 = e.gaps();
  assert.deepEqual(g1.slice(0, 2), [{ from: MS(S0) + 11e3, to: MS(S0) + 14e3, reason: 'socket' }, { from: MS(S0) + 14e3, to: MS(S0) + 14500, reason: 'resub' }]);
  assert.deepEqual(g1.slice(2).map((g) => g.reason), ['off', 'key', 'rejected', 'socket']);
  assert.deepEqual(g1.at(-1), { from: MS(S0) + 20e3, to: MS(S0 + 60), reason: 'socket' }); // the open gap, written up to the flush
  const rows = e.rows();
  assert.deepEqual(rows.map((r) => r.k[1]).sort(), [A, B].sort());
  assert.deepEqual(rows.find((r) => r.k[1] === A).b.map((ev) => ev[2]), [1, 1]);
  // the open gap's `to` advances at each flush
  await e.go(MS(S0 + 120));
  assert.equal(e.gaps().at(-1).to, MS(S0 + 120));
  await e.go(MS(S0 + 130), null);
  // a 120 s jump between ticks writes exactly one suspend gap covering it
  e.at(MS(S0 + 250));
  await e.tick(null);
  await e.go(MS(S0 + 300));
  assert.deepEqual(e.gaps().filter((g) => g.reason === 'suspend'), [{ from: MS(S0 + 130), to: MS(S0 + 250), reason: 'suspend' }]);
  // boot: an engine gap from the last flushed minute; none on a first boot
  const f = env(MS(S0 + 400));
  f.rec.boot({ lastAt: MS(S0 + 300), exportedThrough: null });
  await f.go(MS(S0 + 420), 'off');
  assert.deepEqual(f.gaps()[0], { from: MS(S0 + 300), to: MS(S0 + 400), reason: 'engine' });
  assert.deepEqual(env(0).gaps(), []);
  const g = env(MS(S0) + 10e3);
  g.rec.boot(null);
  await g.go(MS(S0 + 60), null);
  assert.deepEqual(g.gaps(), []);
}

// ---------- 6. clock step ----------
{
  const e = env(MS(S0) + 50e3), order = [];
  e.rec.boot(null);
  await e.tick(null);
  await e.go(MS(S0) + 55e3);
  e.rec.book(...msg(A, [[0.5, 1]], [], e.clock.t));
  await e.go(MS(S0) + 50e3); // Windows steps the clock back 5 s
  e.rec.book(...msg(A, [[0.5, 2]], [], e.clock.t));
  await e.go(MS(S0) + 61e3);
  await e.tick(null);
  order.push(...e.batches.at(-1).rec.map((r) => key(r.k)));
  e.rec.book(...msg(A, [[0.5, 3]], [], e.clock.t));
  await e.go(MS(S0) + 57e3); // back again, across the minute: m must not go back
  e.rec.book(...msg(A, [[0.5, 4]], [], e.clock.t));
  await e.tick(null);
  await e.go(MS(S0 + 120));
  await e.tick(null);
  order.push(...e.batches.at(-1).rec.map((r) => key(r.k)));
  const rows = e.rows();
  assert.deepEqual(rows.map((r) => r.b.map((ev) => ev[0])), [[55000, 55000], [1000, 1000]]);
  assert.deepEqual(rows.map((r) => r.k[0]), [S0, S0 + 60]);
  assert.deepEqual([...e.store.rec.keys()].sort((a, b) => (JSON.parse(a)[2] - JSON.parse(b)[2]) || (a < b ? -1 : 1)), order);
  assert.ok(rows[1].k[2] > rows[0].k[2]);
}

// ---------- 7. storage ----------
{
  // a rejected write: a storage gap from the batch's first minute; down until a flush succeeds
  const e = env(MS(S0) + 10e3);
  e.rec.boot(null);
  await e.tick(null);
  await e.go(MS(S0) + 20e3);
  e.rec.book(...msg(A, [[0.5, 1]], [], e.clock.t));
  e.setMode('reject');
  await e.go(MS(S0 + 59));
  e.at(MS(S0 + 60));
  await assert.rejects(e.tick(null), /QuotaExceeded/);
  await e.go(MS(S0 + 61));
  await e.tick(null);
  assert.deepEqual(e.rec.status(), { status: 'down', reason: 'storage', since: MS(S0 + 61), exportedThrough: null });
  e.rec.book(...msg(A, [[0.5, 1]], [], e.clock.t));
  e.setMode('ok');
  await e.go(MS(S0 + 120));
  await e.tick(null);
  await e.go(MS(S0 + 121));
  await e.tick(null);
  assert.equal(e.rec.status().status, 'live');
  assert.deepEqual(e.gaps(), [{ from: MS(S0), to: MS(S0 + 60), reason: 'storage' }]);
  assert.deepEqual(e.rows().map((r) => [r.k[0], r.b[0][2]]), [[S0 + 60, 1]]); // the failed minute is gone; the next row starts full

  // a write that never resolves: after 30 s the buffers are dropped and a storage gap opens
  const h = env(MS(S0) + 10e3);
  h.rec.boot(null);
  await h.tick(null);
  await h.go(MS(S0) + 20e3);
  h.rec.book(...msg(A, [[0.5, 1]], [], h.clock.t));
  h.setMode('hang');
  await h.go(MS(S0 + 59));
  h.at(MS(S0 + 60));
  const stuck = h.tick(null);
  await h.go(MS(S0 + 70));
  h.rec.book(...msg(A, [[0.5, 2]], [], h.clock.t));
  await h.go(MS(S0 + 91));
  await h.tick(null);
  assert.equal(h.rec.status().reason, 'storage');
  h.setMode('ok');
  h.release(); // it lands late after all
  await stuck;
  await h.go(MS(S0 + 95));
  h.rec.book(...msg(A, [[0.5, 3]], [], h.clock.t));
  await h.go(MS(S0 + 120));
  await h.tick(null);
  assert.deepEqual(h.gaps(), [{ from: MS(S0), to: MS(S0 + 91), reason: 'storage' }]);
  assert.deepEqual(h.rows().map((r) => [r.k[0], r.b.map((ev) => ev[0])]), [[S0, [20000]], [S0 + 60, [35000]]]); // the 70 s event was dropped

  // more than 100,000 buffered events: the same
  const o = env(MS(S0) + 10e3);
  o.rec.boot(null);
  await o.tick(null);
  await o.go(MS(S0) + 11e3);
  for (let i = 0; i < 100001; i++) o.rec.book(...msg(A, [[0.5, 1 + (i % 2)]], [], o.clock.t));
  await o.go(MS(S0) + 12e3);
  await o.tick(null);
  assert.equal(o.rec.status().reason, 'storage');
  await o.go(MS(S0 + 60));
  await o.tick(null);
  assert.deepEqual([o.gaps(), o.rows()], [[{ from: MS(S0) + 11e3, to: MS(S0) + 12e3, reason: 'storage' }], []]);
}

// ---------- 8. restart ----------
{
  const e = env(MS(S0) + 10e3);
  e.rec.boot(null);
  await e.tick(null);
  await e.go(MS(S0) + 30e3);
  e.rec.book(...msg(A, [[0.5, 1]], [], e.clock.t));
  await e.go(MS(S0 + 60));
  await e.tick(null);
  await e.go(MS(S0 + 65));
  e.rec.book(...msg(A, [[0.5, 2]], [], e.clock.t)); // then the engine dies before the next flush
  const r = env(MS(S0 + 80), e.store); // a new engine in the same minute, over the same store
  r.rec.boot(e.store.meta.get('rec').v);
  await r.tick(null);
  await r.go(MS(S0 + 90));
  r.rec.book(...msg(A, [[0.5, 2]], [], r.clock.t));
  await r.go(MS(S0 + 120));
  await r.tick(null);
  const keys = [...e.store.rec.keys()];
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(r.rows().map((x) => [x.k[0], x.b[0][2]]), [[S0, 1], [S0 + 60, 1]]);
  assert.deepEqual(r.gaps(), [{ from: MS(S0 + 60), to: MS(S0 + 80), reason: 'engine' }]);
}

// ---------- 9. prune ----------
{
  const cmp = (a, b) => {
    if (!Array.isArray(a)) return a < b ? -1 : a > b ? 1 : 0;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length) return -1;
      if (i >= b.length) return 1;
      if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return 0;
  };
  globalThis.IDBKeyRange = { upperBound: (upper, open) => ({ upper, open }), lowerBound: (lower) => ({ lower }) };
  const now = MS(S0) + 20 * DAY, cut = pruneCutoff(now);
  assert.equal(cut, now - KEEP_DAYS * DAY);
  const cs = cut / 1000;
  const fresh = () => ({
    rec: new Map([[cs - 60, A], [cs - 0.5, A], [cs, A], [cs + 60, B]].map(([m, s]) => [key([m, s, 1]), { k: [m, s, 1] }])),
    recclock: new Map([[cut - 1, {}], [cut, {}]]),
    recgaps: new Map([[cut - 500, { from: cut - 500, to: cut - 1 }], [cut - 400, { from: cut - 400, to: cut + 5 }]]),
  });
  let S = fresh();
  const fakeDb = {
    getAll: async (s, { range, limit } = {}) => [...S[s].values()].filter((r) => !range || cmp(r.k, range.lower) >= 0).slice(0, limit),
    del: async (s, k) => {
      for (const [kk, row] of S[s]) {
        const rk = s === 'rec' ? row.k : kk;
        if (k?.upper !== undefined ? cmp(rk, k.upper) < (k.open ? 0 : 1) : rk === k) S[s].delete(kk);
      }
    },
  };
  // the oldest unexported row left decides when deletion of unexported data starts
  assert.equal(await pruneRecording(fakeDb, now, { exportedThrough: MS(cs - 60) }), MS(cs) + KEEP_DAYS * DAY);
  assert.deepEqual([...S.rec.values()].map((r) => r.k[0]), [cs, cs + 60]);
  assert.deepEqual([...S.recclock.keys()], [cut]);
  assert.deepEqual([...S.recgaps.keys()], [cut - 400]);
  // spare (the user has not been warned for 48 h yet): unexported rows stay, with their gaps and clocks, however old
  S = fresh();
  assert.equal(await pruneRecording(fakeDb, now, { exportedThrough: MS(cs - 60), spare: true }), MS(cs - 60) + KEEP_DAYS * DAY);
  assert.deepEqual([[...S.rec.values()].length, S.recclock.size, S.recgaps.size], [4, 2, 2]);
  assert.equal(await pruneRecording(fakeDb, now, { exportedThrough: MS(cs + 120), spare: true }), null); // all exported
  assert.deepEqual([...S.rec.values()].map((r) => r.k[0]), [cs, cs + 60]);
}

// ---------- 10. export round trip ----------
{
  const e = env(MS(S0) + 10e3), want = new Map(), trades = new Map(); // want: `${slug} ${t local}` -> ladder; trades: slug -> quads
  e.rec.boot(null);
  await e.tick(null);
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let s = S0 + 11; s < S0 + 300; s++) {
    for (let k = 0; k < 2; k++) {
      for (const [i, slug] of [A, B, C].entries()) {
        await e.go(MS(s) + k * 400 + i * 100);
        const bids = [[0.4 + rnd(3) / 100, 1 + rnd(4)], [0.38, 5]], offers = rnd(5) ? [[0.45, 2 + rnd(3)], [0.47, 9]] : [];
        e.rec.book(...msg(slug, bids, offers, e.clock.t - 20, s * 10));
        want.set(`${slug} ${e.clock.t}`, ladderOf(parseBook({ bids: bids.map(([p, q]) => ({ px: p, qty: q })), offers: offers.map(([p, q]) => ({ px: p, qty: q })) })));
      }
    }
    for (const [i, slug] of [A, B, C].entries()) {
      if (s % 7 === i) {
        const tt = MS(s) + 150, px = 0.45, up = rnd(2);
        e.rec.trade(trade(slug, `t${s}-${i}-1`, px, 1.5, tt, up ? 'ORDER_INTENT_BUY_LONG' : 'ORDER_INTENT_BUY_SHORT'));
        e.rec.trade(trade(slug, `t${s}-${i}-2`, px, 2, tt, up ? 'ORDER_INTENT_BUY_LONG' : 'ORDER_INTENT_BUY_SHORT')); // merges
        (trades.get(slug) ?? trades.set(slug, []).get(slug)).push([tt, 45, 350, up]);
      }
    }
    if (s === S0 + 100) { e.at(MS(s) + 900); await e.tick('resub'); e.at(MS(s) + 950); await e.tick(null); }
    if (s % 60 === 0) await e.tick(null);
  }
  e.rec.clock({ at: MS(S0 + 70), cb: MS(S0 + 70) + 632, rtt: 80 });
  e.rec.clock({ at: MS(S0 + 270), cb: MS(S0 + 270) + 630, rtt: 90 });
  await e.go(MS(S0 + 300));
  await e.tick(null);
  // filler rows of another slug inside the range, so the reader is called for several 200-row batches
  for (let i = 0; i < 450; i++) e.store.rec.set(key([S0 + 120, `zz-filler-${String(i).padStart(3, '0')}`, 1]), { k: [S0 + 120, `zz-filler-${String(i).padStart(3, '0')}`, 1], b: [[0, 0, 1, 50, 100]], tr: [], vol: null });
  e.store.recgaps.set(MS(S0) - 5000, { from: MS(S0) - 5000, to: MS(S0) - 1000, reason: 'engine' }); // ends before the range
  const cmpK = (a, b) => (a[0] - b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || (a[2] - b[2]);
  let inFlight = 0, maxInFlight = 0, calls = 0;
  const from = MS(S0 + 60), to = MS(S0 + 240);
  const io = {
    readRows: async (after, limit) => {
      calls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      const out = [...e.store.rec.values()].map((r) => r).sort((a, b) => cmpK(a.k, b.k)).filter((r) => after == null || cmpK(r.k, after) > 0).slice(0, limit);
      inFlight--;
      return out;
    },
    readGaps: async () => [...e.store.recgaps.values()],
    readClock: async () => [...e.store.recclock.values()],
    meta: e.store.meta.get('rec'),
  };
  const progress = [];
  const { stream, done } = exportRecording(io, { from, to, onProgress: (p) => progress.push(p) });
  const text = zlib.gunzipSync(Buffer.from(await new Response(stream).arrayBuffer())).toString('utf8');
  const lines = text.trim().split('\n').map((l) => JSON.parse(l));
  const types = lines.map((l) => l.type);
  const order = ['header', 'gap', 'clock', 'chunk', 'end'];
  assert.ok(types.every((t, i) => i === 0 || order.indexOf(types[i - 1]) <= order.indexOf(t)), `line order ${[...new Set(types)]}`);
  assert.deepEqual([types[0], types.at(-1)], ['header', 'end']);
  const hd = lines[0];
  assert.deepEqual([hd.v, hd.from, hd.to, Object.keys(hd.engine)], [REC_V, from, to, ['since', 'wireBytes', 'busyMs', 'dupTrades', 'staleSubMsgs', 'ext', 'err']]);
  const gapLines = lines.filter((l) => l.type === 'gap'), clockLines = lines.filter((l) => l.type === 'clock'), chunks = lines.filter((l) => l.type === 'chunk');
  assert.deepEqual(gapLines.map((g) => g.reason), ['resub']); // the engine gap before the range is left out
  assert.deepEqual(clockLines, [{ type: 'clock', at: MS(S0 + 70), cb: MS(S0 + 70) + 632, rtt: 80 }]);
  assert.ok(chunks.every((c) => c.k[0] >= S0 + 60 && c.k[0] < S0 + 240));
  assert.equal(chunks.filter((c) => !c.k[1].startsWith('zz')).length, 9); // 3 slugs × 3 minutes
  assert.deepEqual(lines.at(-1), { type: 'end', chunks: chunks.length, gaps: 1, clocks: 1 });
  assert.deepEqual(await done, { chunks: chunks.length, gaps: 1, clocks: 1 });
  assert.equal(maxInFlight, 1);
  assert.ok(calls >= 3, `${calls} reader calls`);
  assert.equal(progress.at(-1), 1);
  // replaying the events reproduces every input ladder exactly; trades equal the merged inputs
  let checked = 0;
  for (const c of chunks.filter((x) => !x.k[1].startsWith('zz'))) {
    const [m, slug] = c.k;
    let lad = null;
    for (const ev of c.b) {
      assert.ok(ev[2] === 1 || lad, 'a row starts full');
      lad = applyEvent(lad, ev);
      const t = m * 1000 + ev[0], w = want.get(`${slug} ${t}`);
      assert.deepEqual([...lad].sort((a, b) => a[0] - b[0]), [...w].sort((a, b) => a[0] - b[0]), `${slug} at ${t}`);
      assert.equal(m * 1000 + ev[1], t - 20); // x = server time
      checked++;
    }
    const got = [];
    for (let i = 0; i < c.tr.length; i += 4) got.push([m * 1000 + c.tr[i], c.tr[i + 1], c.tr[i + 2], c.tr[i + 3]]);
    assert.deepEqual(got, trades.get(slug).filter((q) => q[0] >= m * 1000 && q[0] < m * 1000 + 60000));
  }
  assert.ok(checked > 100, `${checked} events replayed`);
}

// ---------- 11. recSummary ----------
{
  const H = 3600e3, gaps = [{ from: 1 * H, to: 2 * H }, { from: 1.5 * H, to: 3 * H }];
  const s = recSummary({ firstAt: 0, lastAt: 10 * H, gaps, exportedThrough: 4 * H, now: 10 * H });
  assert.deepEqual(s, { recordedMs: 8 * H, notExportedMs: 6 * H, pruneAt: 4 * H + 14 * DAY, caution: false });
  assert.equal(recSummary({ firstAt: 0, lastAt: 10 * H, gaps, exportedThrough: 4 * H, now: 4 * H + 12 * DAY - 1 }).caution, false);
  assert.equal(recSummary({ firstAt: 0, lastAt: 10 * H, gaps, exportedThrough: 4 * H, now: 4 * H + 12 * DAY }).caution, true);
  // exported up to the middle of a gap: the oldest unexported recording starts where the gap ends
  assert.equal(recSummary({ firstAt: 0, lastAt: 10 * H, gaps, exportedThrough: 1.2 * H, now: 0 }).pruneAt, 3 * H + 14 * DAY);
  assert.deepEqual(recSummary({ firstAt: 0, lastAt: 10 * H, gaps, exportedThrough: null, now: 0 }).notExportedMs, 8 * H);
  assert.deepEqual(recSummary({ firstAt: 0, lastAt: 10 * H, gaps, exportedThrough: 10 * H, now: 0 }), { recordedMs: 8 * H, notExportedMs: 0, pruneAt: null, caution: false });
  assert.deepEqual(recSummary({ firstAt: null, lastAt: 10 * H, gaps: [], exportedThrough: null, now: 0 }), { recordedMs: 0, notExportedMs: 0, pruneAt: null, caution: false });
}

// ---------- 12. an export is stored at the next tick, not the next minute, so a restart cannot undo it ----------
{
  const e = env(MS(S0) + 10e3);
  e.rec.boot(null);
  await e.go(MS(S0 + 70), null);
  const n = e.batches.length;
  e.rec.setExported(MS(S0 + 60));
  assert.equal(e.rec.status().exportedThrough, MS(S0 + 60));
  await e.go(MS(S0 + 70) + 250);
  assert.equal(e.batches.length, n + 1);
  assert.deepEqual([e.store.meta.get('rec').v.exportedThrough, e.store.meta.get('rec').v.lastAt], [MS(S0 + 60), MS(S0 + 60)]);
  await e.go(MS(S0 + 100));
  assert.equal(e.batches.length, n + 1); // then only at the next minute again
}

// ---------- 13. a PC clock 8 s ahead: the recorded set and the boot cut follow server time ----------
{
  const e = env(MS(S0 + 270), undefined, 8000);
  e.rec.boot(null);
  await e.tick(null);
  e.rec.trade(trade(A, 'k1', 0.5, 1, MS(S0 + 271))); // after boot in server time, before it on the PC's clock
  for (let s = S0 + 290; s < S0 + 300; s += 0.5) { await e.go(MS(s)); e.rec.book(...msg(A, [[0.5, 1 + ((s * 2) % 7)]], [], MS(s))); }
  await e.go(MS(S0 + 360));
  await e.tick(null);
  const rows = e.rows().filter((r) => r.k[1] === A);
  assert.equal(rows.reduce((n, r) => n + r.b.length, 0), 20); // the window's last 10 s are all kept
  assert.equal(rows.reduce((n, r) => n + r.tr.length / 4, 0), 1);
  assert.equal(e.batches.at(-1).meta[0].v.stats.dupTrades, 0);
}

console.log('recorder ok');
