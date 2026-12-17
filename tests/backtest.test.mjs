// node extension/tests/backtest.test.mjs  (Node 22+; no dependencies). Strategy builder backtest on small synthetic
// windows; the real-data block runs when extension/data/lab-windows.json exists and asserts its shape only.
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fee } from '../lib/math.js';
import { upChanceOf } from '../engine/state.js';
import * as B from '../engine/backtest.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b} (±${tol})`);
const T0 = 1795046400; // a UTC midnight (2026-11-19)
const W = (start, upWon, rows) => ({ start, upWon, ptb: 90000, rows });
const off = { bidAtLeast: { on: false, px: 0.55 }, bidAtMost: { on: false, px: 0.1 }, minLeft: { on: false, min: 2 } };

// ---------- favorite: the same odds as the engine ----------
for (let bid = 1; bid < 100; bid++) for (let ask = bid; ask < 100; ask++) {
  assert.equal(B.upCents(bid, ask), Math.round(upChanceOf({ ask: ask / 100, bid: bid / 100, source: 'ws' }) * 100), `${bid}/${ask}`);
}

// ---------- unpack ----------
{
  const d = B.unpack({ generated: '2026-12-15', '5m': { L: 300, from: '2026-11-19', to: '2026-11-19', w: [[T0, 1, 90000.5, [[40, 42, -3, 0], null, null, null]]] } }, '5m');
  assert.deepEqual(d.windows, [{ start: T0, upWon: 1, ptb: 90000.5, rows: [[40, 42, -3, 0], null, null, null] }]);
  assert.deepEqual([d.L, d.hz, d.generated], [300, '5m', '2026-12-15']);
}

// ---------- entry timing, stale skips, condition counts (15m: rows[i] has 14 − i minutes left) ----------
{
  const flat = (k) => Array.from({ length: 14 }, (_, i) => (i < k ? [50, 52, 0, 0] : null));
  const w1 = flat(14); w1[1] = [27, 29, 10, 1]; w1[2] = [27, 29, 10, 0]; w1[3] = [20, 22, 0, 0]; // stale match, then the entry
  const w2 = flat(14); w2[5] = [27, 29, 10, 0]; // matches only with 9 minutes left
  const w3 = flat(1); w3[2] = [27, 29, 150, 0]; // BTC too far
  const rule = { hz: '15m', when: { minLeft: [10, 13], maxGap: 100, minFav: 0.7, price: [0.18, 0.3] }, buy: { side: 'dog', shares: 10 }, exits: off, theta: 0.11 };
  const wins = [W(T0, 0, w1), W(T0 + 900, 1, w2), W(T0 + 1800, 1, w3)], run = B.runRule(wins, rule);
  assert.equal(run.trades.length, 1);
  assert.equal(run.staleSkipped, 1);
  const t = run.trades[0];
  assert.deepEqual([t.i, t.m, t.left, t.side, t.a, t.exit, t.won], [0, 2, 12, 'up', 0.29, 'close', 0]); // Up 28%: the underdog
  near(t.r, -0.29 - fee(0.29, 0.11));
  assert.deepEqual(B.matchCounts(wins, rule), [3, 3, 2, 1, 1]); // last = trades
  // the favorite at the same minute is Down, at its ask 100 − Up bid
  const fav = B.runRule(wins, { ...rule, when: { minLeft: [12, 12] }, buy: { side: 'fav' } }).trades[0];
  assert.deepEqual([fav.side, fav.a, fav.won], ['down', 0.73, 1]);
  // condition order follows `when`; a missing condition passes
  assert.deepEqual(B.matchCounts(wins, { ...rule, when: { maxGap: 100, minLeft: null } }), [3, 3]);
  assert.throws(() => B.runRule(wins, { ...rule, when: { gapAbove: 5 } }), /unknown condition/);
}

// ---------- exits (5m: 4, 3, 2, 1 minutes left), fees on both legs ----------
{
  const ex = { bidAtLeast: { on: true, px: 0.55 }, bidAtMost: { on: true, px: 0.1 }, minLeft: { on: true, min: 1 } };
  const rule = { hz: '5m', when: { minLeft: [4, 4] }, buy: { side: 'up', shares: 10 }, exits: ex, theta: 0.11 };
  const wins = [
    W(T0, 0, [[24, 25, 0, 0], [40, 41, 0, 0], [56, 57, 0, 0], [30, 31, 0, 0]]), // bid reaches 55: sells at 55, not 56
    W(T0 + 900, 1, [[24, 25, 0, 0], [8, 9, 0, 0], [60, 61, 0, 0], null]), // bid falls to 10: sells at the bid, 8
    W(T0 + 1800, 1, [[24, 25, 0, 0], [30, 31, 0, 0], [33, 34, 0, 0], [50, 51, 0, 0]]), // 1 minute left: sells at the bid
    W(T0 + 2700, 1, [[24, 25, 0, 0], null, null, null]), // nothing fires: held to $1, no exit fee
    W(T0 + 3600, 0, [[24, 25, 0, 0], [30, 31, 0, 0], [33, 34, 0, 0], [60, 61, 0, 0]]), // target and time at once: target
  ];
  const T = B.runRule(wins, rule).trades;
  assert.deepEqual(T.map((t) => [t.exit, t.k, t.px]), [['target', 2, 0.55], ['stop', 1, 0.08], ['time', 3, 0.5], ['close', null, 1], ['target', 3, 0.55]]);
  near(T[0].r, 0.25215); // 30¢ − 2.0625¢ buy fee − 2.7225¢ sell fee
  near(T[1].r, 0.08 - 0.25 - fee(0.25, 0.11) - fee(0.08, 0.11));
  near(T[2].r, 0.5 - 0.25 - fee(0.25, 0.11) - fee(0.5, 0.11));
  near(T[3].r, 0.729375);
  // the theta argument wins over the rule's; at 0 the result is exit − entry
  near(B.runRule(wins, rule, 0).trades[0].r, 0.3);
  // Down: bought at 100 − Up bid, sold at 100 − Up ask
  const d = B.runRule([W(T0, 0, [[74, 75, 0, 0], [40, 42, 0, 0], null, null])], { ...rule, buy: { side: 'down' } }).trades[0];
  assert.deepEqual([d.side, d.a, d.exit, d.px], ['down', 0.26, 'target', 0.55]);
  near(d.r, 0.29 - fee(0.26, 0.11) - fee(0.55, 0.11));
  // entry on the last snapshot holds to the close
  assert.equal(B.runRule([W(T0, 1, [null, null, null, [24, 25, 0, 0]])], { ...rule, when: {} }).trades[0].exit, 'close');
}

// ---------- held-back newest third, by start ----------
{
  const order = [5, 1, 9, 3, 7, 2, 8, 4, 6], ws = order.map((k) => W(T0 + k * 900, 1, [])), k = (w) => (w.start - T0) / 900;
  const { tune, held } = B.splitHeld(ws);
  assert.deepEqual([tune.map(k), held.map(k)], [[1, 2, 3, 4, 5, 6], [7, 8, 9]]);
  assert.deepEqual(ws.map(k), order); // input untouched
  assert.equal(B.splitHeld(Array.from({ length: 10 }, (_, k) => W(T0 + k, 1, []))).tune.length, 6);
}

// ---------- summary ----------
{
  const tr = (r, day, a = 0.25, exit = 'close') => ({ r, day, a, exit });
  // two days: iid standard error
  let s = B.summary({ trades: [tr(1, 0), tr(-1, 0), tr(0.5, 1), tr(-0.5, 1)], theta: 0.11, days: 4 }, 10);
  near(s.per, 0); near(s.se, Math.sqrt(2.5 / 3 / 4)); near(s.lo, -1.645 * Math.sqrt(2.5 / 3 / 4));
  assert.deepEqual([s.n, s.clustered, s.perDay, s.won, s.total], [4, false, 1, 0.5, 0]);
  near(s.breakEven, 0.25 + fee(0.25, 0.11)); // held to the close: the average all-in price
  // five days: day-clustered
  s = B.summary({ trades: [tr(0.2, 0), tr(0, 0), tr(0.1, 1), tr(0.1, 1), tr(-0.3, 2), tr(0.1, 2), tr(0, 3), tr(0, 3), tr(0.3, 4), tr(-0.5, 4)], theta: 0.11, days: 5 }, 10);
  assert.equal(s.clustered, true); near(s.per, 0); near(s.se, Math.sqrt(0.2) / 10); near(s.perTrade, 0);
  // with exits: the Stats break-even, −avg loss / (avg win − avg loss)
  s = B.summary({ trades: [tr(0.3, 0, 0.25, 'target'), tr(-0.1, 0), tr(-0.2, 1, 0.25, 'stop')], theta: 0.11, days: 2 }, 10);
  near(s.breakEven, 0.15 / 0.45); near(s.per, 0); near(s.perDay, 1.5); near(s.won, 1 / 3);
  assert.deepEqual([B.summary({ trades: [], theta: 0.11, days: 3 }).n, B.summary({ trades: [], theta: 0.11, days: 3 }).tradeDays], [0, 0]);
}

// ---------- rule hash ----------
{
  const r = { hz: '15m', when: { minLeft: [10, 14], maxGap: 100 }, buy: { side: 'dog', shares: 10 }, exits: off, theta: 0.11 };
  const h = B.ruleHash(r);
  assert.match(h, /^[0-9a-f]{8}$/);
  assert.equal(B.ruleHash({ ...r, buy: { side: 'dog', shares: 50 } }), h); // size does not change a per-share result
  assert.equal(B.ruleHash({ ...r, exits: { ...off, bidAtLeast: { on: false, px: 0.6 } } }), h); // nor an exit left off
  assert.equal(B.ruleHash({ ...r, when: { maxGap: 100, minLeft: [10, 14] } }), h); // nor key order
  for (const v of [{ theta: 0.0695 }, { when: { minLeft: [10, 13], maxGap: 100 } }, { buy: { side: 'fav' } }, { hz: '5m' }, { exits: { ...off, bidAtLeast: { on: true, px: 0.6 } } }]) {
    assert.notEqual(B.ruleHash({ ...r, ...v }), h, JSON.stringify(v));
  }
}

// ---------- luck check ----------
function lcg(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; }
// calibrated synthetic 5m windows: Up mid walks from a random start; Up wins with the last mid; the gap is noise
function synth(seed, n = 400) {
  const r = lcg(seed), out = [];
  for (let j = 0; j < n; j++) {
    let p = 20 + Math.floor(r() * 61);
    const rows = [];
    for (let i = 0; i < 4; i++) { if (i) p = Math.min(95, Math.max(5, p + Math.floor(r() * 7) - 3)); rows.push([p - 1, p + 1, Math.round(r() * 200 - 100), 0]); }
    out.push(W(T0 + j * 900, r() * 100 < p ? 1 : 0, rows));
  }
  return out;
}
{
  const rule = { hz: '5m', when: { minLeft: [4, 4], maxGap: 50 }, buy: { side: 'up', shares: 10 }, exits: off, theta: 0.11 };
  const ws = synth(7), run = B.runRule(ws, rule), L = B.luckCheck(ws, rule, run);
  assert.equal(L.nulls.length, 200);
  assert.ok(L.nulls.every((x, i) => !i || L.nulls[i - 1] <= x), 'sorted');
  assert.deepEqual(B.luckCheck(ws, rule, run), L); // same rule hash, same replays
  assert.equal(L.seed, parseInt(B.ruleHash(rule), 16));
  assert.notDeepEqual(B.luckCheck(ws, rule, run, { seed: 1 }).nulls, L.nulls);
  assert.equal(L.beat, L.nulls.filter((x) => x >= L.per).length);
  // a rule that knows nothing sits in the middle of its replays on average, and clears the bar to beat about 1 time
  // in 20 after one version (plan §10; the old 1 − 1/(N + 1) bar let it through about half the time)
  let sum = 0;
  const K = 300, hits = { 1: 0, 3: 0, 10: 0 };
  for (let k = 1; k <= K; k++) {
    const w = synth(1000 + k), L2 = B.luckCheck(w, rule, B.runRule(w, rule));
    if (k <= 30) sum += L2.beat / 200;
    for (const N of [1, 3, 10]) if (L2.per > B.barToBeat(L2.nulls, N)) hits[N]++; // a tie does not beat it (luckTier)
  }
  assert.ok(sum / 30 > 0.35 && sum / 30 < 0.65, `average rank ${sum / 30}`);
  assert.ok(hits[1] / K >= 0.02 && hits[1] / K <= 0.1, `beats the bar after 1 version ${hits[1] / K}`);
  assert.ok(hits[3] <= hits[1] && hits[10] <= hits[3] && hits[10] / K <= 0.03, JSON.stringify(hits));
  // a rule that knows the outcome beats every replay and the bar after 10 versions
  const told = synth(7).map((w) => (Math.abs(w.rows[0][2]) <= 20 ? { ...w, upWon: 1 } : w)), r3 = { ...rule, when: { minLeft: [4, 4], maxGap: 20 } };
  const run3 = B.runRule(told, r3), L3 = B.luckCheck(told, r3, run3);
  assert.equal(L3.beat, 0);
  assert.ok(L3.per > B.barToBeat(L3.nulls, 10));
}
{
  // widening: no window at 40¢, three at 41¢ and two at 42¢ → five candidates at ±2¢; their exits are replayed
  const rule = { hz: '5m', when: { minLeft: [4, 4] }, buy: { side: 'up', shares: 10 }, exits: { ...off, bidAtLeast: { on: true, px: 0.5 } }, theta: 0 };
  const own = W(T0, 0, [[38, 40, 0, 0], null, null, null]);
  const other = (k, ask, won) => W(T0 + k * 900, won, [[ask - 1, ask, 0, 0], [60, 61, 0, 0], null, null]); // Down's ask is ~60¢: never a candidate
  const ws = [own, other(1, 41, 0), other(2, 41, 0), other(3, 41, 0), other(4, 42, 0), other(5, 42, 0)];
  const run = { trades: [B.runRule(ws, rule).trades[0]], theta: 0, days: 1 };
  const L = B.luckCheck(ws, rule, run);
  assert.equal(L.thin, 0);
  assert.deepEqual([...new Set(L.nulls)], [0.08, 0.09]); // sells at 50¢ after buying at 42¢ or 41¢
  // under five even at ±2¢: counted as thin; none at all: the trade keeps its own result
  assert.equal(B.luckCheck(ws.slice(0, 3), rule, run).thin, 1);
  const alone = B.luckCheck([own], rule, run);
  assert.deepEqual([alone.thin, alone.beat], [1, 200]);
  assert.ok(alone.nulls.every((x) => x === run.trades[0].r));
  assert.equal(B.luckCheck(ws, rule, { trades: [], theta: 0, days: 1 }), null);
  // another windows array than runRule's would replay the wrong windows: refused
  const late = { trades: [B.runRule(ws, rule).trades[1]], theta: 0, days: 1 };
  assert.throws(() => B.luckCheck(ws.slice(1), rule, late), /windows runRule ran on/);
}

// ---------- bar to beat ----------
{
  const nulls = Array.from({ length: 200 }, (_, i) => i / 1000);
  // quantile 0.95^(1/N), rounded up: 95%, 98.3% and 99.49% of 200 replays
  assert.equal(B.barToBeat(nulls, 1), nulls[190]);
  assert.equal(B.barToBeat(nulls, 0), nulls[190]);
  assert.equal(B.barToBeat(nulls, 3), nulls[197]);
  assert.equal(B.barToBeat(nulls, 10), nulls[199]);
  assert.equal(B.barToBeat(nulls, 1000), nulls[199]);
}

// ---------- the builder's statement (luckTier) ----------
{
  // one trade that won at 30¢, with 19 look-alike windows of which 6 won: the replays take two values, the bar to beat
  // is the win itself, and a tie must read "Could be luck", not "Beats luck" (27–30% of no-information rules did)
  const rule = { hz: '5m', when: { minLeft: [4, 4] }, buy: { side: 'up', shares: 10 }, exits: off, theta: 0.11 };
  const ws = Array.from({ length: 20 }, (_, k) => W(T0 + k * 900, k === 0 || k % 3 === 1 ? 1 : 0, [[29, 30, 0, 0], null, null, null]));
  const run = { trades: [B.runRule(ws, rule).trades[0]], theta: 0.11, days: 1 }, L = B.luckCheck(ws, rule, run), bar = B.barToBeat(L.nulls, 1);
  const sum = B.summary(run);
  assert.equal(sum.per, bar);
  assert.ok(L.median < bar && L.beat >= 10, JSON.stringify([L.median, L.beat]));
  assert.equal(B.luckTier(sum, L, bar), 'luck');
  // five trades: the same average summed in another order may differ in its last bit; still a tie
  assert.equal(B.luckTier({ per: 0.1 + 0.2, hi: 0.5 }, { median: 0.1 }, 0.3), 'luck');
  assert.equal(B.luckTier({ per: 0.365, hi: 0.6 }, { median: 0.1 }, 0.3), 'beats');
  // losing after fees is said as such, even when the replays (which pay fees too) did worse
  assert.equal(B.luckTier({ per: -0.009, hi: 0.0003 }, { median: -0.0203 }, -0.0095), 'noProfit');
  assert.equal(B.luckTier({ per: 0, hi: 0.01 }, { median: -0.02 }, -0.01), 'noProfit');
  assert.equal(B.luckTier({ per: -0.009, hi: -0.001 }, { median: -0.0203 }, -0.0095), 'lost');
  assert.equal(B.luckTier({ per: 0.01, hi: null }, { median: 0.01 }, 0.05), 'none');
}

// ---------- the shipped file (shape only) ----------
{
  const f = path.join(HERE, '../data/lab-windows.json');
  if (fs.existsSync(f)) {
    assert.ok(fs.statSync(f).size <= 4.5e6, 'lab-windows.json over 4.5 MB'); // research/lab_windows.mjs: the size past-btc.bin already is
    const file = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const [hz, M] of [['15m', 14], ['5m', 4]]) {
      const d = B.unpack(file, hz);
      assert.equal(d.windows.length, file[hz].n);
      assert.ok(d.windows.every((w, i) => w.rows.length === M && (w.upWon === 0 || w.upWon === 1) && (!i || d.windows[i - 1].start < w.start)), hz);
      // 7 fields from research/lab_windows.mjs; 12 once research/big_bets.mjs adds walls, flow and the whale fields 9 to 11
      assert.ok(d.windows.every((w) => w.rows.every((r) => r === null || ((r.length === 7 || r.length === 12) && r[0] >= 1 && r[0] <= r[1] && r[1] <= 99))), `${hz} rows`);
    }
  }
}

console.log('backtest tests passed');
