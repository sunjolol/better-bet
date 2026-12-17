// node extension/tests/stats.test.mjs  (Node 22+; no dependencies). Stats tab maths (engine/stats.js sliceOf, betStats,
// slicesBy) and the dashboard's filterBets days/only (dashboard/data.js).
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import { sliceOf, betStats, slicesBy, sliceKey, localHour, PRICE_BUCKETS, balanceAfter } from '../engine/stats.js';
globalThis.location = { search: '' }; // data.js reads ?dev at load
const { filterBets, sinceDays } = await import('../dashboard/data.js');

const et = (d, h, m = 0) => Date.UTC(2026, 11, d, h + 5, m); // Dec 2026 wall clock in ET (UTC−5); Dec 12 is a Saturday
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);
let id = 0;
// a sold bet that ends 5 min after it starts unless `tLast` says otherwise
const bet = (t0, pnl, o = {}) => ({ slug: `b${++id}`, t0, tLast: t0 + 300e3, status: pnl == null ? 'open' : 'closed',
  market: { asset: 'btc', horizon: '15m', end: (t0 + 900e3) / 1000 }, pnl, gross: pnl == null ? null : pnl + 0.1, fees: 0.1, cost: 5, entry: 0.5, tags: [], ...o });

// sliceOf: completed bets only; no range under 2 bets
assert.deepEqual(sliceOf([]), { n: 0, net: 0, fees: 0, per: null, lo: null, hi: null, won: null });
assert.deepEqual(sliceOf([bet(et(10, 10), 2), bet(et(10, 11), null)]), { n: 1, net: 2, fees: 0.1, per: 2, lo: null, hi: null, won: 1 });
{ // under 5 trading days: iid, sd with n − 1
  const s = sliceOf([bet(et(10, 10), 1), bet(et(10, 11), -1), bet(et(11, 10), 3), bet(et(11, 11), -3)]);
  const half = 1.645 * Math.sqrt(20 / 3) / 2;
  assert.equal(s.n, 4); assert.equal(s.per, 0); assert.equal(s.won, 0.5);
  near(s.lo, -half); near(s.hi, half);
}
{ // 5+ trading days: clustered by day; with one bet a day it equals iid
  const one = sliceOf([1, 2, 3, 4, 5].map((x, i) => bet(et(10 + i, 10), x)));
  near(one.hi - one.per, 1.645 * Math.sqrt(10 / 4) / Math.sqrt(5));
  // two bets on one day move together, so the range is wider than iid
  const xs = [bet(et(10, 10), 4), bet(et(10, 11), 4), ...[11, 12, 13, 14].map((d) => bet(et(d, 10), 0))], m = 8 / 6;
  const cl = sliceOf(xs), half = 1.645 * Math.sqrt(((((4 - m) * 2) ** 2 + 4 * m ** 2) * 5) / 4) / 6;
  near(cl.per, m); near(cl.lo, m - half); near(cl.hi, m + half);
  const iid = sliceOf(xs.slice(0, 5)), m5 = 8 / 5; // 4 days: back to iid
  near(iid.hi - iid.per, 1.645 * Math.sqrt((2 * (4 - m5) ** 2 + 3 * m5 ** 2) / 4) / Math.sqrt(5));
}

// betStats: completion order, biggest drop, break-even, underwater strip
{
  const A = bet(et(10, 10), 2), B = bet(et(10, 11), 1);
  const C = bet(et(11, 10), 1, { tLast: et(11, 12) }); // started before D, finished after it
  const D = bet(et(11, 11), -3), E = bet(et(12, 10), -2), F = bet(et(12, 11), 1.5), G = bet(et(12, 12), 0), open = bet(et(12, 13), null);
  const s = betStats([open, G, F, E, D, C, B, A]); // newest first, as buildBets gives them
  assert.equal(s.n, 7); near(s.net, 0.5); near(s.fees, 0.7); assert.equal(s.staked, 35);
  near(s.mean, 0.5 / 7);
  const sd = Math.sqrt([2, 1, 1, -3, -2, 1.5, 0].reduce((a, x) => a + (x - 0.5 / 7) ** 2, 0) / 6);
  near(s.hi - s.mean, 1.645 * sd / Math.sqrt(7)); // 3 trading days: iid
  assert.equal(s.made, 4 / 7); // the $0 bet neither won nor lost
  assert.equal(s.avgWin, 5.5 / 4); assert.equal(s.avgLoss, -2.5);
  near(s.needed, 2.5 / (5.5 / 4 + 2.5));
  near(s.needed * s.avgWin + (1 - s.needed) * s.avgLoss, 0); // break-even share
  // running net 2, 3 (best, at B's end), 0 (D), 1 (C), −1 (E), 0.5 (F), 0.5 (G)
  assert.deepEqual([s.dd, s.ddFrom, s.ddTo, s.nowBelow], [-4, B.tLast, E.tLast, 2.5]);
  assert.deepEqual(s.uw, [['2026-12-10', 0], ['2026-12-11', -2], ['2026-12-12', -2.5]]);
}
{ // no losses: no break-even, no drop
  const s = betStats([bet(et(10, 10), 1), bet(et(10, 11), 2)]);
  assert.deepEqual([s.made, s.needed, s.avgWin, s.avgLoss, s.dd, s.ddFrom, s.ddTo, s.nowBelow], [1, null, 1.5, null, 0, null, null, 0]);
}
{ // no wins, one bet: the drop starts at the first bet's start (the $0 before any bet); no range
  const X = bet(et(10, 10), -1), s = betStats([X]);
  assert.deepEqual([s.mean, s.lo, s.hi, s.made, s.needed, s.avgWin, s.dd, s.ddFrom, s.ddTo, s.nowBelow], [-1, null, null, 0, null, null, -1, X.t0, X.tLast, 1]);
  assert.deepEqual(s.uw, [['2026-12-10', -1]]);
}
{ // back at the best (0.1 + 0.2 vs 0.3 in floats) before the fall: the drop starts at the return, not the first visit
  const xs = [0.1, 0.2, -0.3, 0.3, -1].map((x, i) => bet(et(10, 10 + i), x)), s = betStats(xs);
  assert.deepEqual([s.ddFrom, s.ddTo], [xs[3].tLast, xs[4].tLast]); near(s.dd, -1);
}
{ const s = betStats([bet(et(10, 10), null)]); // nothing completed
  assert.deepEqual([s.n, s.net, s.mean, s.lo, s.made, s.needed, s.dd, s.ddFrom, s.nowBelow, s.uw], [0, 0, null, null, null, null, 0, null, 0, []]);
}

// slicesBy
const late = bet(et(13, 3), -1); // 3 AM Sunday Dec 13 belongs to Saturday Dec 12's trading day
const list = [
  bet(et(12, 16, 30), 2, { entry: 0.05 }), bet(et(12, 16, 50), -1, { entry: 0.2 }), bet(et(12, 16, 40), null, { entry: 0.2 }),
  late, bet(et(13, 7), 1, { entry: 0.35 - 1e-12, market: { asset: 'btc', horizon: '5m', end: 0 } }), // a hair under 35¢ is 35¢
  bet(et(14, 9), 1, { entry: 0.65, market: { asset: 'btc', horizon: '5m', end: 0 } }),
  bet(et(14, 10), 1, { entry: 1, market: { asset: 'eth', horizon: '5m', end: 0 } }),
  bet(et(14, 11), -2, { entry: null, market: null }),
];
assert.equal(localHour(et(12, 16, 30)), 16);
const hours = slicesBy(list, 'hour');
assert.deepEqual(hours.map((x) => x.key), [...Array(24).keys()]);
assert.deepEqual([hours[16].n, hours[16].net, hours[3].n, hours[7].n], [2, 1, 1, 1]); // the open bet is left out
assert.deepEqual(hours[0], { key: 0, n: 0, net: 0, fees: 0, per: null, lo: null, hi: null, won: null });
assert.equal(slicesBy([], 'hour').length, 24);
const wd = slicesBy(list, 'weekday');
assert.equal(wd.length, 7);
assert.deepEqual(wd.map((x) => x.n), [1, 3, 0, 0, 0, 0, 3]); // Sun, Mon … Sat; the 3 AM Sunday bet counts on Saturday
assert.equal(sliceKey('weekday', late), 6);
const pr = slicesBy(list, 'price');
assert.deepEqual(pr.map((x) => x.key), [0, 1, 2, 3, 4]);
assert.deepEqual(pr.map((x) => x.n), [1, 1, 2, 1, 1]); // 5¢ · 20¢ · 35¢ and 50¢ · 65¢ · 100¢; no entry: no bucket
assert.equal(PRICE_BUCKETS[sliceKey('price', list[4])][2], '35–65¢');
assert.deepEqual(slicesBy(list, 'market').map((x) => [x.key, x.n]), [['BTC 15m', 3], ['BTC 5m', 2], ['ETH 5m', 1], ['Other', 1]]);

// filterBets: calendar days replace the range; `only` is one slice and survives a JSON round trip
const now = et(15, 12), keys = (xs) => xs.map((b) => b.slug);
const base = { range: 'today', asset: 'all', horizons: [], outcomes: [], closedBy: [], tags: [] };
assert.equal(filterBets(list, base, now).length, 0);
assert.deepEqual(keys(filterBets(list, { ...base, days: ['2026-12-12'] }, now)), keys(list.slice(0, 4)));
assert.deepEqual(keys(filterBets(list, { ...base, range: 'all', days: null }, now)), keys(list));
const only = (kind, value) => filterBets(list, JSON.parse(JSON.stringify({ ...base, range: 'all', only: { kind, value, label: 'x' } })), now);
assert.deepEqual(keys(only('hour', 16)), keys(list.slice(0, 3))); // open bets show in the Journal too
assert.deepEqual(keys(only('weekday', 6)), keys(list.slice(0, 4)));
assert.deepEqual(keys(only('price', 2)), keys(list.slice(3, 5)));
assert.deepEqual(keys(only('market', 'BTC 5m')), keys(list.slice(4, 6)));
assert.deepEqual(keys(only('market', 'Other')), keys(list.slice(7)));
assert.deepEqual(only('nope', 1), []); // a stale route's unknown kind shows nothing instead of throwing
assert.deepEqual(keys(filterBets(list, { ...base, days: ['2026-12-12', '2026-12-13'], only: { kind: 'hour', value: 7, label: '7 AM' } }, now)), [list[4].slug]);

// sinceDays: ranges start at 6 AM on the first included trading day even with a DST change inside them (ET here)
assert.equal(sinceDays(et(15, 12), 1), et(15, 6));
assert.equal(sinceDays(et(15, 3), 1), et(14, 6)); // 3 AM still belongs to yesterday's trading day
assert.equal(sinceDays(et(15, 12), 7), et(9, 6));
assert.equal(sinceDays(Date.UTC(2026, 10, 5, 17), 7), Date.UTC(2026, 9, 30, 10)); // Nov 5 noon EST → Oct 30 6 AM EDT (DST ended Nov 1)
assert.equal(sinceDays(Date.UTC(2027, 2, 18, 16), 7), Date.UTC(2027, 2, 12, 11)); // Mar 18 noon EDT → Mar 12 6 AM EST (DST began Mar 14)
assert.equal(sinceDays(Date.UTC(2026, 10, 5, 17), 30), Date.UTC(2026, 9, 7, 10)); // Oct 7 6 AM EDT

{ // balanceAfter: $100 start, +$2 then −$1, then an open bet of 10 at 50¢ with a 20¢ fee → live balance $95.80
  const a = bet(et(10, 10), 2), b = bet(et(10, 11), -1), o = bet(et(10, 12), null, { fills: [{ action: 'buy', qty: 10, price: 0.5, fee: 0.2 }] });
  const at = balanceAfter([o, b, a]);
  near(at(a.slug, 95.8), 102); near(at(b.slug, 95.8), 101);
  assert.equal(at(a.slug, null), null); assert.equal(at(o.slug, 95.8), null); // no live balance; an open bet has no point
}
{ // a $50 deposit between the two bets: live $145.80; only the bet before it sees the deposit taken out
  const a = bet(et(10, 10), 2), b = bet(et(10, 11), -1), o = bet(et(10, 12), null, { fills: [{ action: 'buy', qty: 10, price: 0.5, fee: 0.2 }] });
  const at = balanceAfter([o, b, a], [{ ts: et(10, 10, 30), amount: 50 }]);
  near(at(a.slug, 145.8), 102); near(at(b.slug, 145.8), 151);
}

console.log('stats ok');
