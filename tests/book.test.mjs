// node extension/tests/book.test.mjs  (Node 22+; no dependencies). engine/book.js on a trimmed slice of the real
// Coinbase + Kraken capture (book-fixture.json) and on small made-up books; engine/spot.js with a fake WebSocket.
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { COL, BAND_ROWS, crc32, krChecksum, cbBook, cbApply, krBook, krApply, newGrid, addColumn, addTrade, bookView, flowOf, createBigTrades } from '../engine/book.js';
import { createSpotFeeds } from '../engine/spot.js';

const FX = JSON.parse(fs.readFileSync(new URL('./book-fixture.json', import.meta.url), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));

// CRC32 (IEEE), the standard check value
assert.equal(crc32('123456789'), 0xcbf43926);

// Kraken v2 on real data: the snapshot and 200 updates all match Kraken's checksums; top 500 per side, best first
{
  const b = krBook(), [snap, ...rest] = FX.kraken, ups = rest.filter((m) => m.channel === 'book');
  assert.equal(snap.type, 'snapshot');
  assert.equal(krApply(b, 'snapshot', snap.data[0]), true);
  assert.equal(b.bids.length, 500);
  for (const m of ups) {
    assert.equal(krApply(b, m.type, m.data[0]), true, `checksum at ${m.data[0].timestamp}`);
    assert.ok(b.bids.length <= 500 && b.asks.length <= 500);
  }
  assert.equal(ups.length, 200);
  assert.ok(b.bids.every((l, i) => i === 0 || b.bids[i - 1][0] > l[0]) && b.asks.every((l, i) => i === 0 || b.asks[i - 1][0] < l[0]));
  assert.ok(b.bids[0][0] < b.asks[0][0]);
  assert.equal(krChecksum(b), ups.at(-1).data[0].checksum);
  // a wrong qty fails the checksum; the book is then out of use and ignores updates until a new snapshot
  const bad = clone(ups[0].data[0]);
  (bad.bids[0] ?? bad.asks[0]).qty += 0.5;
  assert.equal(krApply(b, 'update', bad), false);
  assert.equal(b.ok, false);
  assert.equal(krApply(b, 'update', ups[1].data[0]), false);
  assert.equal(krApply(b, 'snapshot', snap.data[0]), true);
  // a qty of 0 removes the level; a new level past the 500th is dropped again by the truncation
  const top = b.bids[0][0];
  krApply(b, 'update', { bids: [{ price: top, qty: 0 }] });
  assert.notEqual(b.bids[0][0], top);
  krApply(b, 'update', { bids: [{ price: 1, qty: 1 }, { price: 0.5, qty: 1 }] }); // 499 + 2 levels
  assert.equal(b.bids.length, 500);
  assert.equal(b.bids.at(-1)[0], 1);
}

// Coinbase level2_batch on real data (trimmed to ± $300): every change lands, size "0" removes, the book never crosses
{
  const b = cbBook(), [snap, ...rest] = FX.coinbase;
  assert.equal(cbApply(b, { type: 'l2update', changes: [] }), false); // nothing before the snapshot
  assert.equal(cbApply(b, snap), true);
  assert.equal(b.bids.size + b.asks.size, snap.bids.length + snap.asks.length);
  let removed = 0;
  for (const m of rest.filter((x) => x.type === 'l2update')) {
    assert.equal(cbApply(b, m), true);
    const last = new Map(m.changes.map(([side, p, s]) => [`${side}|${p}`, [side, +p, +s]]));
    for (const [side, p, s] of last.values()) {
      const lv = side === 'buy' ? b.bids : b.asks;
      if (s === 0) { assert.equal(lv.has(p), false); removed++; } else assert.equal(lv.get(p), s);
    }
    assert.ok(Math.max(...b.bids.keys()) < Math.min(...b.asks.keys()));
  }
  assert.ok(removed > 0);
}

// made-up books: a $5 haze of $5K levels each side of a 50,000 mid (so W_min is the $500K floor), plus extra levels
const haze = (mid) => ({ bids: Array.from({ length: 20 }, (_, i) => [mid - 2 - 5 * i, 0.1]), asks: Array.from({ length: 20 }, (_, i) => [mid + 2 + 5 * i, 0.1]) });
function krOf(mid, extra = {}) {
  const b = krBook();
  krApply(b, 'snapshot', { bids: haze(mid).bids.map(([price, qty]) => ({ price, qty })), asks: haze(mid).asks.map(([price, qty]) => ({ price, qty })) });
  krApply(b, 'update', { bids: (extra.bids ?? []).map(([price, qty]) => ({ price, qty })), asks: (extra.asks ?? []).map(([price, qty]) => ({ price, qty })) });
  return b;
}
function cbOf(mid, extra = {}) {
  const b = cbBook(), s = (xs) => xs.map(([p, q]) => [p.toFixed(2), String(q)]);
  cbApply(b, { type: 'snapshot', bids: s([...haze(mid).bids, ...(extra.bids ?? [])]), asks: s([...haze(mid).asks, ...(extra.asks ?? [])]) });
  return b;
}
const krSet = (b, side, price, qty) => krApply(b, 'update', { [side]: [{ price, qty }] });

// grid sums: dollars per $5 row, bids and asks apart, in index terms (each venue shifted by its basis vs BRTI)
{
  const g = newGrid(), cb = cbBook(), kr = krBook();
  cbApply(cb, { type: 'snapshot', bids: [['49990.00', '1'], ['49985.50', '2']], asks: [['50010.00', '1'], ['50012.00', '0.5']] });
  krApply(kr, 'snapshot', { bids: [{ price: 49994, qty: 1 }], asks: [{ price: 50006, qty: 1 }] });
  const c = addColumn(g, 300, { coinbase: cb, kraken: kr }, 49995); // both venue mids are 50,000: basis +$5 each
  assert.equal(g.shift.coinbase, 5);
  assert.equal(c.mid, 49995);
  const at = (side, price) => c[side][Math.floor(price / 5) - c.b0];
  assert.equal(at('bid', 49985), 49990 + 49994); // 49,990 and 49,994 shift into the 49,985 row
  assert.equal(at('bid', 49980), 49985.5 * 2);
  assert.equal(at('ask', 50000), 50006);
  assert.equal(at('ask', 50005), 50010 + 50012 * 0.5);
  assert.equal(at('ask', 49985), 0);
  // buying vs selling: a trade that hits the asks is bought, one into the bids sold; each column takes what came before it
  addTrade(g, 'kraken', 'ask', 50000, 2); addTrade(g, 'coinbase', 'bid', 50000, 1);
  assert.deepEqual(addColumn(g, 303, { coinbase: cb, kraken: kr }, 49995).flow, [100000, 50000]);
  assert.deepEqual(g.flow, [0, 0]);
  const f = newGrid(); // flowOf: back 2 minutes along the newest unbroken run of columns, plus trades not in one yet
  f.cols = [0, 3, 30, 33, 36].map((t) => ({ t, flow: [t, 1] })); f.flow = [1000, 0];
  assert.deepEqual(flowOf(f, 37, 120), { buy: 1069, sell: 2, secs: 7 }); // the gap after 3 s starts the run at 30
  assert.deepEqual(flowOf(f, 37, 5), { buy: 1036, sell: 1, secs: 4 });
  assert.equal(flowOf(f, 46, 120), null); // newest column 10 s old: the feeds are down
  // the view: band = BTC ± $400 before a price to beat exists, one column, now split by side
  const v = bookView(g, { start: 480, now: 300, btc: 49995 });
  assert.equal(v.base, Math.floor(49995 / 5) - 80);
  assert.equal(v.t0, 300);
  assert.equal(v.cols.length, 1);
  assert.equal(v.cols[0].length, BAND_ROWS);
  const row = (p) => Math.floor(p / 5) - v.base;
  assert.equal(v.cols[0][row(49985)], 99984);
  assert.equal(v.cols[0][row(50005)], 75016);
  assert.equal(v.now.bid[row(49985)], 99984);
  assert.equal(v.now.ask[row(49985)], 0);
  assert.equal(v.now.ask[row(50000)], 50006);
  // basis = median of the last 20 readings; no BRTI reuses it; an out-of-sync venue is left out
  for (let i = 1; i <= 25; i++) addColumn(g, 300 + 3 * i, { coinbase: cb, kraken: kr }, 50000 - (i % 2 ? 1 : 3));
  assert.equal(g.shift.coinbase, 2); // readings alternate 1 and 3
  addColumn(g, 378, { coinbase: cb, kraken: kr });
  assert.equal(g.shift.coinbase, 2);
  const g2 = newGrid(); // a bad index price is skipped like a missing one, not taken into the median
  addColumn(g2, 3, { coinbase: cb }, 49995);
  assert.equal(addColumn(g2, 6, { coinbase: cb }, NaN).mid, 49995);
  assert.equal(g2.shift.coinbase, 5);
  kr.ok = false;
  const c2 = addColumn(g, 381, { coinbase: cb, kraken: kr }, 49998);
  assert.equal(c2.bid[Math.floor(49992 / 5) - c2.b0], 0); // Kraken's 49,994 bid (49,992 after its shift) is gone
  cb.ok = false;
  assert.equal(addColumn(g, 384, { coinbase: cb, kraken: kr }, 49998), null);
}

// bookView: missing columns are null, `from` sends the rest as `add`, a stale grid has no NOW, the heat scale
{
  const g = newGrid(), mk = (t, vals) => { // a column whose bid rows 0.. hold vals around a 50,000 mid
    const bid = new Float64Array(321), ask = new Float64Array(321);
    vals.forEach((v, i) => { bid[160 - 1 - i] = v; });
    return { t, b0: 10000 - 160, bid, ask, tr: new Map(), mid: 50000, wmin: 5e5 };
  };
  g.cols.push(mk(1020, [10e3, 20e3, 30e3, 40e3, 50e3]), mk(1026, [60e3, 70e3, 80e3, 90e3, 100e3]));
  const v = bookView(g, { start: 1200, now: 1027, ptb: 50000, vis: [49975, 50000] });
  assert.equal(v.t0, 1020);
  assert.deepEqual(v.cols.map((c) => c && c[79]), [10e3, null, 60e3]); // row 79 = 49,995
  assert.equal(v.base, 10000 - 80);
  assert.deepEqual(v.scale, { a: 30e3, b: 5e5 }); // P20 of the 10 cells; P98 = $100K is under W_min
  assert.equal(v.now.bid[79], 60e3);
  const w = bookView(g, { start: 1200, now: 1030, base: 9900, from: 2 });
  assert.equal(w.cols, null);
  // the port's newest column (1023) is sent again: it may have gone out as null before its books arrived
  assert.deepEqual(w.add.cols.map((c) => c && c[99]), [null, 60e3, null]); // 1023, 1026, 1029; row 99 = 49,995 here
  assert.equal(w.add.from, 1);
  assert.deepEqual(bookView(g, { start: 1200, now: 1030, base: 9900, from: 9 }).add.from, 3); // never past the end
  assert.equal(w.base, 9900);
  assert.equal(bookView(g, { start: 1200, now: 1040, ptb: 50000 }).now, null); // newest column 14 s old
  assert.equal(bookView(newGrid(), { start: 1200, now: 1040, ptb: 50000 }).scale, null);
}

// walls: ≥ W_min at one price in 5 columns in a row shows; still waiting while ≥ 50% of its peak; a drop with no
// trades at the price is a cancel and is not drawn; a drop the trades account for is drawn up to its last column
{
  const run = (fill) => {
    const g = newGrid(), kr = krOf(50000, { bids: [[49990, 30]] }); // 30 BTC ≈ $1.5M at 49,990
    let t = 0;
    const col = () => addColumn(g, (t += 3), { kraken: kr }, 50000);
    const walls = () => bookView(g, { start: 180, now: t, ptb: 50000 }).walls;
    for (let i = 0; i < 4; i++) col();
    assert.deepEqual(walls(), []); // 4 columns: not yet
    col();
    assert.deepEqual(walls(), [{ p: 49990, usd: 1499700, a: 3, b: 15, side: 'bid', venue: 'kraken' }]);
    krSet(kr, 'bids', 49990, 16); // 53% of its peak: still waiting
    col();
    assert.equal(walls()[0].usd, 49990 * 16);
    assert.equal(walls()[0].b, 18);
    if (fill) addTrade(g, 'kraken', 'bid', 49990, 9); // 9 of the 18 BTC it is about to lose
    krSet(kr, 'bids', 49990, 12); // 40%: it ends
    col();
    return walls();
  };
  assert.deepEqual(run(false), []);
  assert.deepEqual(run(true), [{ p: 49990, usd: 1499700, a: 3, b: 18, side: 'bid', venue: 'kraken' }]);

  // a level that drops below W_min before its 5th column never shows; one that comes back starts over
  const g = newGrid(), kr = krOf(50000, { asks: [[50020, 20]] });
  for (let t = 3; t <= 9; t += 3) addColumn(g, t, { kraken: kr }, 50000);
  krSet(kr, 'asks', 50020, 1);
  addColumn(g, 12, { kraken: kr }, 50000);
  krSet(kr, 'asks', 50020, 20);
  for (let t = 15; t <= 24; t += 3) addColumn(g, t, { kraken: kr }, 50000);
  assert.deepEqual(bookView(g, { start: 180, now: 24, ptb: 50000 }).walls, []);
  addColumn(g, 27, { kraken: kr }, 50000);
  assert.equal(bookView(g, { start: 180, now: 27, ptb: 50000 }).walls[0].a, 15);

  // same side, same $5 row, two venues: one wall, dollars summed, earliest start; another row stays apart
  const h = newGrid(), k2 = krOf(50000, { bids: [[49990, 30]] }), c2 = cbOf(50000);
  for (let t = 3; t <= 6; t += 3) addColumn(h, t, { kraken: k2, coinbase: c2 }, 50000);
  cbApply(c2, { type: 'l2update', changes: [['buy', '49991.00', '20'], ['sell', '50050.00', '15']] });
  for (let t = 9; t <= 24; t += 3) addColumn(h, t, { kraken: k2, coinbase: c2 }, 50000);
  const ws = bookView(h, { start: 180, now: 24, ptb: 50000 }).walls;
  assert.deepEqual(ws, [
    { p: 49990, usd: 1499700 + 999820, a: 3, b: 24, side: 'bid', venue: 'both' },
    { p: 50050, usd: 750750, a: 9, b: 24, side: 'ask', venue: 'coinbase' },
  ]);
  // a wall outside the band is not sent
  assert.deepEqual(bookView(h, { start: 180, now: 24, ptb: 50600 }).walls.map((w) => w.p), []);

  // nobody watched in between: a venue dark for over 9 s hides its walls, and on its return they start over
  const j = newGrid(), k3 = krOf(50000, { bids: [[49990, 30]] }), c3 = cbOf(50000);
  for (let t = 3; t <= 30; t += 3) addColumn(j, t, { kraken: k3, coinbase: c3 }, 50000);
  assert.equal(bookView(j, { start: 180, now: 30, ptb: 50000 }).walls.length, 1);
  for (let t = 33; t <= 42; t += 3) addColumn(j, t, { coinbase: c3 }, 50000); // Kraken out of sync
  assert.deepEqual(bookView(j, { start: 180, now: 42, ptb: 50000 }).walls, []);
  for (let t = 45; t <= 54; t += 3) addColumn(j, t, { kraken: k3, coinbase: c3 }, 50000);
  assert.deepEqual(bookView(j, { start: 180, now: 54, ptb: 50000 }).walls, []); // 4 columns since it came back
  addColumn(j, 57, { kraken: k3, coinbase: c3 }, 50000);
  assert.equal(bookView(j, { start: 180, now: 57, ptb: 50000 }).walls[0].a, 45);
  for (let t = 660; t <= 672; t += 3) addColumn(j, t, { kraken: k3, coinbase: c3 }, 50000); // feeds closed 10 min
  assert.equal(bookView(j, { start: 780, now: 672, ptb: 50000 }).walls[0].a, 660);
}

// TRADED: dollars by $5 row since the window start (trades before the column at the start are the lead-in's), the
// trades after the last column included; since = when watching began if that was after the start
{
  const g = newGrid(), kr = krOf(50000);
  addColumn(g, 297, { kraken: kr }, 50000);
  addTrade(g, 'kraken', 'ask', 50003, 1); // lands in the column at 300: before the start
  addColumn(g, 300, { kraken: kr }, 50000);
  addTrade(g, 'kraken', 'ask', 50003, 2);
  addTrade(g, 'kraken', 'bid', 49999.9, 1);
  addColumn(g, 303, { kraken: kr }, 50000);
  addTrade(g, 'kraken', 'bid', 49996, 0.5); // after the last column
  const v = bookView(g, { start: 300, now: 304, ptb: 50000 }), row = (p) => Math.floor(p / 5) - v.base;
  assert.equal(v.traded[row(50000)], 100006);
  assert.equal(v.traded[row(49995)], Math.round(49999.9 + 49996 * 0.5));
  assert.equal(v.tradedTotal, Math.round(100006 + 49999.9 + 24998));
  assert.equal(v.tradedSince, 300);
  // opened 30 s after the start, then a 30 s gap: counted since the newest unbroken run
  const h = newGrid();
  for (let t = 330; t <= 360; t += 3) addColumn(h, t, { kraken: kr }, 50000);
  assert.equal(bookView(h, { start: 300, now: 361, ptb: 50000 }).tradedSince, 330);
  for (let t = 390; t <= 399; t += 3) addColumn(h, t, { kraken: kr }, 50000);
  assert.equal(bookView(h, { start: 300, now: 400, ptb: 50000 }).tradedSince, 390);
}

// big trades: intent names the share, a Down share costs 1 − the Up-terms price, one taker order's fills merge
{
  const S = 'cpc-btc-updown-5m-2026-12-12-2145z', T = Date.UTC(2026, 11, 12, 21, 46, 0);
  const tr = (id, ms, intent, px, qty, slug = S) => ({
    marketSlug: slug, id, price: { value: px.toFixed(4), currency: 'USD' }, quantity: { value: qty.toFixed(4), currency: 'USD' },
    tradeTime: new Date(T + ms).toISOString().replace('Z', '720727Z'), taker: { side: 'ORDER_SIDE_BUY', intent },
  });
  const bt = createBigTrades();
  assert.equal(bt.add(tr('a', 0, 'ORDER_INTENT_BUY_SHORT', 0.15, 100)), S); // Down at 85¢: $85
  assert.deepEqual(bt.list(S), [{ t: (T) / 1000, share: 'down', buy: true, px: 0.85, usd: 85, qty: 100, fills: 1, mark: false }]);
  assert.equal(bt.add(tr('a', 0, 'ORDER_INTENT_BUY_SHORT', 0.15, 100)), null); // repeated id
  assert.equal(bt.add(tr('b', 1000, 'ORDER_INTENT_UNDEFINED', 0.5, 500)), null);
  assert.equal(bt.add(tr('c', 2000, 'ORDER_INTENT_BUY_LONG', 0.6, 40)), null); // $24: not yet
  assert.equal(bt.add(tr('d', 2000, 'ORDER_INTENT_BUY_LONG', 0.61, 50)), S); // same ms + intent: one order, $54.50
  assert.equal(bt.add(tr('e', 2000, 'ORDER_INTENT_SELL_LONG', 0.6, 10)), null); // same ms, other intent: apart, $6
  assert.deepEqual(bt.list(S)[0], { t: (T + 2000) / 1000, share: 'up', buy: true, px: 0.6056, usd: 54.5, qty: 90, fills: 2, mark: false });
  assert.equal(bt.add(tr('f', 1500, 'ORDER_INTENT_SELL_SHORT', 0.2, 300)), S); // sell Down at 80¢: $240, marked
  assert.deepEqual(bt.list(S).map((r) => [r.share, r.buy, r.usd, r.mark]), [['up', true, 54.5, false], ['down', false, 240, true], ['down', true, 85, false]]);
  // as bets for the Big bets line: buys only, at the share's own price
  assert.deepEqual(bt.bets(S).map((x) => [x.up, +x.q.toFixed(4), x.usd]), [[1, 0.6056, 54.5], [-1, 0.85, 85]]);
  // another slug has its own list; retain() clears the rest (the window roll); 40 kept, newest first
  const S2 = S.replace('2145z', '2150z');
  for (let i = 0; i < 45; i++) bt.add(tr(`g${i}`, 300e3 + i * 1000, 'ORDER_INTENT_BUY_LONG', 0.5, 100 + i, S2));
  assert.equal(bt.list(S2).length, 40);
  assert.equal(bt.list(S2)[0].qty, 144);
  assert.equal(bt.bets(S2).length, 45, 'the deck lists 40; the line counts all of them');
  assert.equal(bt.list(S).length, 3);
  bt.retain([S2]);
  assert.deepEqual(bt.list(S), []);
  assert.equal(bt.list(S2).length, 40);
  assert.equal(bt.add({ marketSlug: S }), null); // malformed prints are ignored
}

// spot.js with a fake WebSocket: opens both venues, subscribes, feeds the books, takes columns, resubscribes Kraken on a
// checksum miss and Coinbase every 10 min, stalls and reconnects with backoff, close() stops for good
{
  const sockets = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
    send(s) { this.sent.push(JSON.parse(s)); }
    close() { this.readyState = 3; this.onclose?.(); }
    open() { this.readyState = 1; this.onopen?.(); }
    fail() { this.onerror?.(); this.close(); }
  };
  const say = (sock, o) => sock.onmessage({ data: JSON.stringify(o) });
  let clock = 1797374865000;
  const statuses = [], cols = [], trades = [];
  const f = createSpotFeeds({ onStatus: (s) => statuses.push(s), onBook: (t) => cols.push(t), onTrade: (...a) => trades.push(a), now: () => clock });
  f.tick(clock);
  assert.equal(sockets.length, 0);
  assert.deepEqual(f.status(), { coinbase: 'off', kraken: 'off' });
  f.open();
  f.tick(clock);
  const [cbs, krs] = sockets;
  assert.deepEqual(sockets.map((s) => s.url), ['wss://ws-feed.exchange.coinbase.com', 'wss://ws.kraken.com/v2']);
  assert.deepEqual(f.status(), { coinbase: 'down', kraken: 'down' });
  cbs.open(); krs.open();
  assert.deepEqual(cbs.sent, [{ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['level2_batch', 'matches', 'heartbeat'] }]);
  assert.deepEqual(krs.sent, [
    { method: 'subscribe', params: { channel: 'book', symbol: ['BTC/USD'], depth: 500, snapshot: true } },
    { method: 'subscribe', params: { channel: 'trade', symbol: ['BTC/USD'], snapshot: false } },
  ]);
  assert.deepEqual(f.status(), { coinbase: 'stale', kraken: 'stale' }); // open, no book yet
  for (const m of FX.coinbase) say(cbs, m);
  for (const m of FX.kraken) say(krs, m);
  assert.deepEqual(f.status(), { coinbase: 'live', kraken: 'live' });
  assert.equal(trades.length, FX.coinbase.filter((m) => m.type === 'match').length + FX.kraken.filter((m) => m.channel === 'trade').reduce((n, m) => n + m.data.length, 0));
  assert.equal(trades.find((t) => t[0] === 'kraken')[1], FX.kraken.find((m) => m.channel === 'trade').data[0].side === 'buy' ? 'ask' : 'bid');
  f.tick(clock, 44950);
  assert.equal(cols.length, 1);
  assert.equal(cols[0], Math.floor(clock / 1000 / COL) * COL);
  f.tick(clock + 1000, 44950); // same 3 s column
  assert.equal(cols.length, 1);
  const v = f.view({ start: cols[0] + 180, now: cols[0], ptb: 44950 });
  assert.equal(v.cols.length, 1);
  assert.ok(v.cols[0].some((x) => x > 0) && v.now.bid.some((x) => x > 0) && v.now.ask.some((x) => x > 0));

  // a checksum miss: the Kraken book goes out of use and is resubscribed once 10 s have passed since the last subscribe
  const last = FX.kraken.filter((m) => m.channel === 'book').at(-1), bad = clone(last);
  bad.data[0].checksum = 1;
  krs.sent.length = 0;
  say(krs, bad);
  assert.equal(f.status().kraken, 'stale');
  assert.deepEqual(krs.sent, []);
  clock += 10e3;
  say(krs, { channel: 'heartbeat' }); say(cbs, { type: 'heartbeat' });
  f.tick(clock);
  assert.deepEqual(krs.sent, [
    { method: 'unsubscribe', params: { channel: 'book', symbol: ['BTC/USD'], depth: 500 } },
    { method: 'subscribe', params: { channel: 'book', symbol: ['BTC/USD'], depth: 500, snapshot: true } },
  ]);
  say(krs, FX.kraken[0]); // the new snapshot
  assert.equal(f.status().kraken, 'live');

  // Coinbase: a fresh snapshot every 10 min
  cbs.sent.length = 0;
  clock += 600e3;
  say(krs, { channel: 'heartbeat' }); say(cbs, { type: 'heartbeat' });
  f.tick(clock);
  assert.deepEqual(cbs.sent, [
    { type: 'unsubscribe', product_ids: ['BTC-USD'], channels: ['level2_batch'] },
    { type: 'subscribe', product_ids: ['BTC-USD'], channels: ['level2_batch'] },
  ]);

  // silence: stale after 5 s, closed after 15 s, retried after 1 s (the first backoff: a stall never counts as held),
  // then 2 s after a failed open
  clock += 6e3;
  assert.equal(f.status().coinbase, 'stale');
  clock += 10e3;
  say(krs, { channel: 'heartbeat' });
  f.tick(clock);
  assert.equal(cbs.readyState, 3);
  assert.deepEqual(f.status(), { coinbase: 'down', kraken: 'live' });
  f.tick(clock + 999);
  assert.equal(sockets.length, 2);
  clock += 1000;
  say(krs, { channel: 'heartbeat' });
  f.tick(clock);
  assert.equal(sockets.length, 3);
  sockets[2].fail();
  clock += 1000;
  f.tick(clock);
  assert.equal(sockets.length, 3);
  clock += 1000;
  say(krs, { channel: 'heartbeat' });
  f.tick(clock);
  assert.equal(sockets.length, 4);
  sockets[3].open();
  assert.equal(f.status().coinbase, 'stale'); // reopened: no book until its snapshot

  // close(): both sockets closed without a retry; the grid is kept, and no column is taken while closed
  const kept = f.grid.cols.length;
  assert.ok(kept > 1);
  f.close();
  assert.deepEqual(f.status(), { coinbase: 'off', kraken: 'off' });
  assert.equal(sockets[3].readyState, 3);
  assert.equal(krs.readyState, 3);
  clock += 120e3;
  f.tick(clock, 44950);
  assert.equal(sockets.length, 4);
  assert.equal(f.grid.cols.length, kept);
  assert.deepEqual(statuses.at(-1), { coinbase: 'off', kraken: 'off' });

  // a WebSocket that throws (as in engine-main.test) is a failed attempt, not an exception
  globalThis.WebSocket = class { constructor() { throw new Error('no sockets in tests'); } };
  const g = createSpotFeeds({ now: () => clock });
  g.open();
  g.tick(clock);
  assert.deepEqual(g.status(), { coinbase: 'down', kraken: 'down' });
  g.close();
}

console.log('book ok');
