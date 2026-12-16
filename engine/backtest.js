// Strategy builder backtest over past BTC windows (spec: v2 build plan §2.7, specs.md §7). Pure functions; runs in Node
// and on the dashboard page. Tested by tests/backtest.test.mjs.
//
// data/lab-windows.json (built by research/lab_windows.mjs from data/pm.sqlite):
//   { v: 1, generated: 'YYYY-MM-DD', source, note,
//     '15m': { L: 900, n, from, to, snapshots, w: [window, ...] },   // from/to: UTC dates of the first and last start
//     '5m':  { L: 300, ... } }                                        // 5m: only the window closing with each 15m one
//   window = [start /* epoch s */, upWon /* 1 Up won, 0 Down */, ptb /* $ */, rows]
//   rows   = L/60 − 1 entries; rows[i] is the snapshot i + 1 minutes after the start, so minutes left = rows.length − i
//            (15m: 14 … 1, 5m: 4 … 1). Each is null (no odds that minute) or
//            [upBid¢, upAsk¢, gap$ (raw BRTI one second before the snapshot − ptb, whole dollars; null if missing),
//             stale (1 when bid and ask equal the minute before: a frozen print, never an entry), and from v 2 on the
//             lights code, the gap line × 1000 and the past charts that finished Up (engine/history.js has the full row)].
//   The dashboard merges in the windows the extension has watched since (engine/history.js asFile).
//   Down's ask = 100 − upBid, Down's bid = 100 − upAsk. Odds are 1-minute samples, so quick touches inside a minute are missed.
//
// Rule (dashboard Strategy builder): { hz: '15m'|'5m', when: { minLeft: [A, B], maxGap: $, minFav: 0.70, price: [lo, hi] },
//   buy: { side: 'dog'|'fav'|'up'|'down', shares }, exits: { bidAtLeast: {on, px}, bidAtMost: {on, px}, minLeft: {on, min} },
//   theta }. Any condition may be missing; they are checked in the order of `when`'s keys. Prices in dollars.
import { fee } from '../lib/math.js';

const Z90 = 1.645;
const dayOf = (start) => Math.floor(start / 86400); // UTC day: only used to cluster trades and count days
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

export function unpack(file, hz) {
  const d = file[hz];
  return { hz, L: d.L, from: d.from, to: d.to, generated: file.generated, windows: d.w.map(([start, upWon, ptb, rows]) => ({ start, upWon, ptb, rows })) };
}

// The Up chance exactly as engine/state.js upChanceOf reads it (mid of dollar prices, whole percents), in cents
export const upCents = (bid, ask) => Math.round(((ask / 100 + bid / 100) / 2) * 100);

const askOf = (row, side) => (side === 'up' ? row[1] : 100 - row[0]);
const bidOf = (row, side) => (side === 'up' ? row[0] : 100 - row[1]);

// what a snapshot shows: minutes left, gap, the favorite's chance (valueFor: Up is the favorite at 50%), the side the
// rule buys and the ask paid for it, all in cents
function snap(row, i, M, buy) {
  const up = upCents(row[0], row[1]), fav = up >= 50 ? 'up' : 'down', dog = fav === 'up' ? 'down' : 'up';
  const side = buy === 'fav' ? fav : buy === 'dog' ? dog : buy;
  return { left: M - i, gap: row[2], fav: Math.max(up, 100 - up), side, a: askOf(row, side), stale: row[3] === 1 };
}

const COND = {
  minLeft: ([a, b]) => (s) => s.left >= a && s.left <= b,
  maxGap: (x) => (s) => s.gap != null && Math.abs(s.gap) <= x,
  minFav: (y) => { const c = Math.round(y * 100); return (s) => s.fav >= c; },
  price: ([lo, hi]) => { const a = Math.round(lo * 100), b = Math.round(hi * 100); return (s) => s.a >= a && s.a <= b; },
};
function conditions(when = {}) {
  return Object.entries(when).filter(([, v]) => v != null).map(([k, v]) => {
    if (!COND[k]) throw new Error(`unknown condition ${k}`);
    return COND[k](v);
  });
}

const exitsOf = (x = {}) => ({
  hi: x.bidAtLeast?.on ? Math.round(x.bidAtLeast.px * 100) : null,
  lo: x.bidAtMost?.on ? Math.round(x.bidAtMost.px * 100) : null,
  min: x.minLeft?.on ? x.minLeft.min : null,
});

// Hold `side` bought at a¢ on snapshot m until the first exit from the next snapshot on (target, then stop, then time
// left, in that order when several fire at once), else to the close. r = $ per share after both fees.
function play(w, side, m, a, ex, theta) {
  const M = w.rows.length, buyFee = fee(a / 100, theta);
  for (let k = m + 1; k < M; k++) {
    const row = w.rows[k];
    if (!row) continue;
    const b = bidOf(row, side);
    const hit = ex.hi != null && b >= ex.hi ? ['target', ex.hi] : ex.lo != null && b <= ex.lo ? ['stop', b] : ex.min != null && M - k <= ex.min ? ['time', b] : null;
    if (hit) return { exit: hit[0], k, px: hit[1] / 100, r: (hit[1] - a) / 100 - buyFee - fee(hit[1] / 100, theta) };
  }
  const won = side === 'up' ? w.upWon : 1 - w.upWon;
  return { exit: 'close', k: null, px: won, r: won - a / 100 - buyFee };
}

// [windows, windows matching condition 1, conditions 1 and 2, …]: a window counts when one snapshot meets them all at
// once. Stale snapshots never count, so the last number equals runRule's trades.
export function matchCounts(windows, rule) {
  const conds = conditions(rule.when), counts = new Array(conds.length + 1).fill(0);
  for (const w of windows) {
    let best = 0;
    w.rows.forEach((row, i) => {
      if (!row || row[3] === 1) return;
      const s = snap(row, i, w.rows.length, rule.buy?.side ?? 'dog');
      let k = 0;
      while (k < conds.length && conds[k](s)) k++;
      best = Math.max(best, k);
    });
    for (let k = 1; k <= best; k++) counts[k]++;
  }
  counts[0] = windows.length;
  return counts;
}

// One entry per window at the first snapshot where every condition holds, skipping stale ones (counted).
// Trade: { i (index in `windows`), start, day, m (snapshot index), left (minutes), side, a ($ paid), exit, k, px, won, r }.
export function runRule(windows, rule, theta = rule.theta) {
  const conds = conditions(rule.when), ex = exitsOf(rule.exits), trades = [];
  let staleSkipped = 0;
  windows.forEach((w, wi) => {
    const M = w.rows.length;
    for (let i = 0; i < M; i++) {
      if (!w.rows[i]) continue;
      const s = snap(w.rows[i], i, M, rule.buy?.side ?? 'dog');
      if (!conds.every((c) => c(s))) continue;
      if (s.stale) { staleSkipped++; continue; }
      const won = s.side === 'up' ? w.upWon : 1 - w.upWon;
      trades.push({ i: wi, start: w.start, day: dayOf(w.start), m: i, left: s.left, side: s.side, a: s.a / 100, won, ...play(w, s.side, i, s.a, ex, theta) });
      break;
    }
  });
  return { trades, staleSkipped, theta, windows: windows.length, days: new Set(windows.map((w) => dayOf(w.start))).size };
}

// Tune on the oldest two thirds by start; the newest third is held back for one check per rule version.
export function splitHeld(windows) {
  const w = [...windows].sort((a, b) => a.start - b.start), cut = Math.floor((2 * w.length) / 3);
  return { tune: w.slice(0, cut), held: w.slice(cut) };
}

// Per share mean with its 90% range (day-clustered standard error from 5 trading days up, else iid), per trade at
// `shares`, total, trades per day over the run's days, won % (r > 0) and the break-even win rate.
export function summary(run, shares = 10) {
  const T = run.trades, n = T.length;
  if (!n) return { n: 0, per: null, se: null, lo: null, hi: null, clustered: false, tradeDays: 0, perTrade: null, total: 0, perDay: 0, won: null, breakEven: null };
  const per = mean(T.map((t) => t.r)), byDay = new Map();
  for (const t of T) byDay.set(t.day, (byDay.get(t.day) ?? 0) + t.r - per);
  const G = byDay.size, clustered = G >= 5;
  const se = clustered ? Math.sqrt((G / (G - 1)) * [...byDay.values()].reduce((s, e) => s + e * e, 0)) / n
    : n > 1 ? Math.sqrt(T.reduce((s, t) => s + (t.r - per) ** 2, 0) / (n - 1) / n) : null;
  const wins = T.filter((t) => t.r > 0), losses = T.filter((t) => t.r <= 0);
  // held to the close the break-even win rate is exactly the average all-in price; with exits, the Stats formula
  const held = T.every((t) => t.exit === 'close'), avgWin = wins.length ? mean(wins.map((t) => t.r)) : null, avgLoss = losses.length ? mean(losses.map((t) => t.r)) : null;
  const breakEven = held ? mean(T.map((t) => t.a + fee(t.a, run.theta))) : avgWin != null && avgLoss != null ? -avgLoss / (avgWin - avgLoss) : null;
  return {
    n, per, se, lo: se == null ? null : per - Z90 * se, hi: se == null ? null : per + Z90 * se, clustered, tradeDays: G,
    perTrade: per * shares, total: per * n * shares, perDay: run.days ? n / run.days : 0, won: wins.length / n, breakEven,
  };
}

// FNV-1a over the rule's canonical form: the parts that change a per-share result (not shares, not exits left off).
export function ruleHash(rule) {
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  const when = sorted(Object.fromEntries(Object.entries(rule.when ?? {}).filter(([, v]) => v != null)));
  const exits = sorted(Object.fromEntries(Object.entries(rule.exits ?? {}).filter(([, v]) => v?.on).map(([k, v]) => [k, v.px ?? v.min])));
  const s = JSON.stringify({ hz: rule.hz, when, side: rule.buy?.side, exits, theta: rule.theta });
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Luck check (specs.md §7.5): each replay moves every trade to a random other window (of the same `windows` runRule
// ran on) whose ask on either side equals the trade's price at the same minute, widening to ±1¢ then ±2¢ under 5
// candidates, buys that side at its own ask and runs the same exits. Returns the replay means sorted ascending, how many
// did at least as well as the rule (beat), their median, and how many trades had under 5 candidates even at ±2¢ (thin;
// with none at all the trade keeps its own result, which only pulls the replays toward the rule).
export function luckCheck(windows, rule, run, { reps = 200, seed = parseInt(ruleHash(rule), 16) } = {}) {
  const T = run.trades;
  if (!T.length) return null;
  // trade.i indexes runRule's array: another array would replay the wrong windows without any error
  if (T.some((t) => windows[t.i]?.start !== t.start)) throw new Error('luckCheck needs the windows runRule ran on');
  const ex = exitsOf(rule.exits), at = new Map(); // `${m}:${ask¢}` → [[window index, side]]
  windows.forEach((w, wi) => w.rows.forEach((row, m) => {
    if (!row || row[3] === 1) return;
    for (const side of ['up', 'down']) {
      const key = `${m}:${askOf(row, side)}`;
      (at.get(key) ?? at.set(key, []).get(key)).push([wi, side]);
    }
  }));
  let thin = 0;
  const cands = T.map((t) => {
    const a = Math.round(t.a * 100), c = [];
    for (const d of [0, 1, 2]) {
      for (const x of d ? [a - d, a + d] : [a]) for (const p of at.get(`${t.m}:${x}`) ?? []) if (p[0] !== t.i) c.push(p);
      if (c.length >= 5) break;
    }
    if (c.length < 5) thin++;
    return c;
  });
  const rnd = mulberry32(seed), nulls = [];
  for (let k = 0; k < reps; k++) {
    let s = 0;
    T.forEach((t, j) => {
      const c = cands[j];
      if (!c.length) return void (s += t.r);
      const [wi, side] = c[Math.floor(rnd() * c.length)];
      s += play(windows[wi], side, t.m, askOf(windows[wi].rows[t.m], side), ex, run.theta).r;
    });
    nulls.push(s / T.length);
  }
  nulls.sort((a, b) => a - b);
  const per = mean(T.map((t) => t.r));
  return { nulls, per, beat: nulls.filter((x) => x >= per).length, median: nulls[Math.floor(reps / 2)], thin, seed };
}

// The result that luck alone reaches only 1 time in 20 across `versions` tested versions: null quantile 0.95^(1/N)
// (plan §10). Rounded up, so a rule with no information beats it at most that often: the replay at index i is beaten
// by about (n − i)/(n + 1) of such rules (a tie is not beating it: see luckTier). Past about 20 versions 200 replays
// cannot go higher than their best.
export function barToBeat(nulls, versions) {
  const n = nulls.length, q = 0.95 ** (1 / Math.max(1, versions));
  return nulls[Math.min(n - 1, Math.ceil(n * q - (1 - q)))];
}

// The builder's statement (plan §10), worst first: 'lost' (the whole likely range under 0), 'noProfit' (the average at
// or under 0: the replays pay fees too, so a losing rule can still sit above most of them), 'none' (at or under the
// replays' median), 'luck' (at or under the bar to beat), 'beats'. A tie counts as not beating: with few trades the
// replays take few distinct values, so a rule that knows nothing often equals the bar exactly.
export function luckTier(sum, luck, bar) {
  const EPS = 1e-9; // the same average summed in another order can differ in the last bit
  return sum.hi != null && sum.hi < 0 ? 'lost' : sum.per <= EPS ? 'noProfit' : sum.per <= luck.median + EPS ? 'none' : sum.per <= bar + EPS ? 'luck' : 'beats';
}
