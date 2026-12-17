// The window history: one row a minute for every BTC window, from the 60 days bundled in data/lab-windows.json plus
// every window the extension has watched since (IndexedDB 'history', recorded by engine/main.js logHistory). Every
// figure here is recomputed from it, so each grows more exact as windows are watched. Pure functions.
//
// Row: [Up bid ¢, Up ask ¢, gap $ (BTC − price to beat), stale (1: bid and ask as the minute before), lights code
// (lib/lights.js lightCode), gap line × 1000, past charts that finished Up (of LINES), walls line × 1000 (no longer
// written: walls left the gauge 2026-12-16), buyers vs sellers line × 1000, then the big bets inputs × 1000
// (betInputs cols): international all, underdog ($100 or more at 25¢ or less), skill, Polymarket US all, underdog]. The bundled rows have no walls,
// buyers vs sellers or Polymarket US bets: those were never recorded then.
// rows[i] is i + 1 minutes after the start, so minutes left = rows.length − i.
import { fee } from '../lib/math.js';
import { LIGHTS, litIn } from '../lib/lights.js';
import { LINES, DOG_USD, DOG_Q, FEED_USD, TOP_STAKE, TOP_RETURN } from './aids.js';
import { upCents } from './backtest.js';

const Z90 = 1.645;
const dayOf = (start) => Math.floor(start / 86400);
const iso = (s) => new Date(s * 1000).toISOString().slice(0, 10);

// bundled file + live windows -> { '15m': {L, windows: [{start, upWon, ptb, rows}], from, to, live}, '5m': ... }; a live
// window replaces a bundled one with the same start (it has the walls and flow lines)
export function mergeHistory(file, live = []) {
  const out = {};
  for (const hz of ['15m', '5m']) {
    const by = new Map((file?.[hz]?.w ?? []).map(([start, upWon, ptb, rows]) => [start, { start, upWon, ptb, rows }]));
    let n = 0;
    for (const w of live) if (w.hz === hz && w.upWon != null && w.rows?.some(Boolean)) { by.set(w.start, { start: w.start, upWon: w.upWon, ptb: w.ptb, rows: w.rows }); n++; }
    const windows = [...by.values()].sort((a, b) => a.start - b.start);
    out[hz] = { L: hz === '15m' ? 900 : 300, windows, live: n, from: windows.length ? iso(windows[0].start) : null, to: windows.length ? iso(windows.at(-1).start) : null };
  }
  return out;
}

// ---------- the Reading ----------
// Two fits per window length, both logistic regressions over every recorded minute that has a result:
// - the needle: the charts' own chance that Up wins, from the inputs below alone (never the market's odds), so it can
//   disagree with the market;
// - the worth: the market's odds moved by as much of each line's push on the needle as has been right where the
//   market was not (the market's log-odds as a fixed offset). The "worth vs costs" line uses it.
// Ridge shrinking keeps an input with little evidence near 0, and each group of inputs gets its own strength, so a
// group that predicts well is never held down by one that does not: the strengths that best predict held-out days
// (10-fold cross-validation by UTC day: the usual fold count, whole days so a window's rows never sit on both sides),
// found as one strength for all, then each group tried at every strength in turn, once. A group is judged only once
// every fold holds some of its rows (10 UTC days of it): before that, some held-out days could never show whether it
// helps, and a line seen on a few days can fit their windows perfectly and run its weight away. Until then its weight is 0
// and its line says it is still learning.
export const LINE_NAMES = ['Gap vs typical move', 'Whales', 'Buyers vs sellers', 'Past charts'];
// from no shrinking to speak of at the 60 days' size (1, never 0: no weight can run to infinity) to every weight pinned
// near 0
const LAMBDAS = [1, 10, 100, 1e3, 1e4, 1e5];
const FOLDS = 10;
const logit = (p) => Math.log(p / (1 - p));
const sigm = (x) => 1 / (1 + Math.exp(-x));
const k1 = (x) => (x == null ? 0 : x / 1000);
// [id, line (LINE_NAMES index), shrink group, row -> input]; an input never recorded is 0, which adds nothing to the fit.
// gap: the gap line (2·Φ(z) − 1) as the log-odds of its own chance, clamped to its stored resolution (0.0005)
export const COLS = [
  ['gap', 0, 'gap', (r) => (r[5] == null ? 0 : logit(Math.min(0.9995, Math.max(0.0005, (r[5] / 1000 + 1) / 2))))],
  ['intl', 1, 'intl', (r) => k1(r[9])], ['intlDog', 1, 'intl', (r) => k1(r[10])], ['intlSkill', 1, 'intl', (r) => k1(r[11])],
  ['us', 1, 'us', (r) => k1(r[12])], ['usDog', 1, 'us', (r) => k1(r[13])],
  ['flow', 2, 'flow', (r) => k1(r[8])],
  ['past', 3, 'past', (r) => (r[6] == null ? 0 : (2 * r[6] - LINES) / LINES)],
];
export const featuresOf = (r) => COLS.map((c) => c[3](r));
const GROUPS = [...new Set(COLS.map((c) => c[2]))];

// windows -> the needle's rows: X (inputs, then 1 for the bias), the market's Up chance, the result and the fold
function design(windows) {
  const rows = [];
  for (const w of windows) {
    if (w.upWon == null) continue;
    for (const r of w.rows) {
      const m = r && (r[0] + r[1]) / 200;
      if (r && !r[3] && m > 0 && m < 1) rows.push([...featuresOf(r), 1, m, w.upWon, dayOf(w.start) % FOLDS]);
    }
  }
  const p = COLS.length + 1, n = rows.length, X = new Float64Array(n * p), m = new Float64Array(n), y = new Float64Array(n), fold = new Uint8Array(n);
  rows.forEach((r, i) => { for (let j = 0; j < p; j++) X[i * p + j] = r[j]; m[i] = r[p]; y[i] = r[p + 1]; fold[i] = r[p + 2]; });
  return { n, p, X, off: new Float64Array(n), m, y, fold };
}

// Newton steps on the penalized log-likelihood over rows whose fold is not `skip` (−1: every row); lam[j] is column
// j's ridge strength, null to leave it out. Columns left out or all 0 there stay at weight 0.
function fit(D, lam, skip = -1, w0 = null) {
  const { n, p, X, off, y, fold } = D, w = w0 ? Float64Array.from(w0) : new Float64Array(p), used = new Array(p).fill(false);
  for (let i = 0; i < n; i++) if (fold[i] !== skip) for (let j = 0; j < p; j++) if (X[i * p + j] !== 0 && lam[j] != null) used[j] = true;
  const J = used.flatMap((u, j) => (u ? [j] : []));
  for (let j = 0; j < p; j++) if (!used[j]) w[j] = 0;
  for (let it = 0; it < 50; it++) {
    const g = new Float64Array(p), H = new Float64Array(p * p);
    for (let i = 0; i < n; i++) {
      if (fold[i] === skip) continue;
      const o = i * p;
      let eta = off[i];
      for (const j of J) eta += w[j] * X[o + j];
      const q = sigm(eta), r = q - y[i], v = q * (1 - q);
      for (let a = 0; a < J.length; a++) {
        const xa = X[o + J[a]];
        if (xa === 0) continue;
        g[J[a]] += r * xa;
        const va = v * xa;
        for (let b = a; b < J.length; b++) H[J[a] * p + J[b]] += va * X[o + J[b]];
      }
    }
    for (const a of J) { g[a] += lam[a] * w[a]; H[a * p + a] += lam[a]; }
    const d = solve(J.map((a) => J.map((b) => (a <= b ? H[a * p + b] : H[b * p + a]))), J.map((a) => g[a]));
    if (!d) break;
    let big = 0;
    J.forEach((a, k) => { w[a] -= d[k]; big = Math.max(big, Math.abs(d[k])); });
    if (big < 1e-7) break;
  }
  return w;
}
// Gaussian elimination with partial pivoting -> x with A x = b, or null when singular
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}
const etaOf = (D, w, i) => { let e = D.off[i]; for (let j = 0; j < D.p; j++) e += w[j] * D.X[i * D.p + j]; return e; };
function devianceOf(D, w, only) { // only: the fold to score (−1: every row)
  let s = 0;
  for (let i = 0; i < D.n; i++) {
    if (only >= 0 && D.fold[i] !== only) continue;
    const q = Math.min(1 - 1e-12, Math.max(1e-12, sigm(etaOf(D, w, i))));
    s -= 2 * (D.y[i] ? Math.log(q) : Math.log(1 - q));
  }
  return s;
}

// The ridge strengths (one per group; group[j] −1: the bias, never shrunk) with the least held-out deviance -> { lam
// (per column), at (group -> strength), w (the fit on every row), folds (each fold's fit without it) }
function shrink(D, group) {
  const G = Math.max(...group) + 1, folds = Array.from({ length: G }, () => new Set());
  for (let i = 0; i < D.n; i++) for (let j = 0; j < D.p; j++) if (group[j] >= 0 && D.X[i * D.p + j] !== 0) folds[group[j]].add(D.fold[i]);
  const judged = folds.map((f) => f.size === FOLDS);
  const vec = (lg) => group.map((g) => (g < 0 ? 0 : judged[g] ? LAMBDAS[lg[g]] : null));
  let warm = null;
  const cv = (lg) => {
    const lam = vec(lg), all = (warm = fit(D, lam, -1, warm)), folds = [];
    let dev = 0;
    for (let f = 0; f < FOLDS; f++) { folds.push(fit(D, lam, f, all)); dev += devianceOf(D, folds[f], f); }
    return { lg, dev, w: all, folds };
  };
  let best = null;
  for (let l = 0; l < LAMBDAS.length; l++) { const c = cv(Array(G).fill(l)); if (!best || c.dev < best.dev) best = c; }
  for (let g = 0; g < G; g++) {
    if (!judged[g]) continue;
    for (let l = 0; l < LAMBDAS.length; l++) {
      if (l === best.lg[g]) continue;
      const lg = best.lg.slice(); lg[g] = l;
      const c = cv(lg);
      if (c.dev < best.dev) best = c;
    }
  }
  return { lam: vec(best.lg), at: best.lg.map((l, g) => (judged[g] ? LAMBDAS[l] : null)), w: best.w, folds: best.folds };
}

// each line's push on the needle (log-odds): its inputs × their weights
const pushesOf = (w, x) => {
  const out = [0, 0, 0, 0];
  COLS.forEach((c, j) => { out[c[1]] += w[j] * x[j]; });
  return out;
};
// How the needle did where it disagreed with the market, on held-out days: by how far apart they were (under 5 points,
// 5 to 10, 10 or more; 5 points is past what buying at the ask and the fee cost at even odds, about 4¢), how often the
// side the needle favored won, against the chance the needle and the market gave it.
const APART = [0, 0.05, 0.1];

// windows of one length -> the needle's weights and record, and the worth's | null
export function fitReading(windows) {
  const D = design(windows);
  if (!D.n) return null;
  const days = new Set(windows.filter((w) => w.upWon != null).map((w) => dayOf(w.start))).size;
  const N = shrink(D, [...COLS.map((c) => GROUPS.indexOf(c[2])), -1]);
  // held-out needle for every row (its fold's fit), for the record and the worth
  const P = new Float64Array(D.n), C = new Float64Array(D.n * 5), rec = APART.map((lo) => ({ lo, n: 0, won: 0, said: 0, market: 0 }));
  let loss = 0; // the held-out log loss, which research/big_bets.mjs compares across bet sizes
  for (let i = 0; i < D.n; i++) {
    const w = N.folds[D.fold[i]], x = Array.from(D.X.subarray(i * D.p, i * D.p + COLS.length));
    P[i] = sigm(w[D.p - 1] + x.reduce((s, v, j) => s + w[j] * v, 0));
    pushesOf(w, x).forEach((v, l) => { C[i * 5 + l] = v; });
    C[i * 5 + 4] = 1;
    loss -= Math.log(Math.min(1 - 1e-12, Math.max(1e-12, D.y[i] ? P[i] : 1 - P[i])));
    const up = P[i] >= D.m[i], d = Math.abs(P[i] - D.m[i]), b = rec[APART.findLastIndex((lo) => d >= lo)];
    b.n++; b.won += up ? D.y[i] : 1 - D.y[i]; b.said += up ? P[i] : 1 - P[i]; b.market += up ? D.m[i] : 1 - D.m[i];
  }
  const W = shrink({ n: D.n, p: 5, X: C, off: D.m.map(logit), y: D.y, fold: D.fold }, [0, 1, 2, 3, -1]);
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  return {
    v: 2, cols: COLS.map((c) => c[0]), w: [...N.w.slice(0, COLS.length)], b: N.w[COLS.length], shrink: Object.fromEntries(GROUPS.map((g, i) => [g, N.at[i]])),
    worth: { a: [...W.w.slice(0, 4)], b: W.w[4], shrink: W.at },
    record: rec.map((b) => ({ lo: b.lo, n: b.n, won: b.n ? r4(b.won / b.n) : null, said: b.n ? r4(b.said / b.n) : null, market: b.n ? r4(b.market / b.n) : null })),
    loss: loss / D.n, n: D.n, windows: windows.length, days,
  };
}

// A fit saved before this format (the market-anchored needle, or v 1, which could run a line's weight away) is not used:
// the needle waits for the next one
const usable = (f) => f?.v === 2 && Array.isArray(f.cols) && f.cols.join() === COLS.map((c) => c[0]).join();
// the needle: the charts' chance that Up wins (0–1) from featuresOf(row); before the first fit, the gap line's own chance
export function needleOf(f, x) {
  return usable(f) ? sigm(f.b + f.w.reduce((s, w, j) => s + w * x[j], 0)) : sigm(x[0]);
}
// whether the needle has learned line l: a weight on one of its inputs (before the first fit, the gap line alone)
export const lineLearned = (f, l) => (usable(f) ? COLS.some((c, j) => c[1] === l && f.w[j] !== 0) : l === 0);
// each line's push on the needle, in log-odds (LINE_NAMES order)
export const linePushes = (f, x) => (usable(f) ? pushesOf(f.w, x) : [x[0], 0, 0, 0]);
// the worth of an Up share (0–1): the market's Up chance moved as the fit says the lines have earned; null without odds
export function worthOf(f, marketUp, x) {
  if (!(marketUp > 0 && marketUp < 1)) return null;
  if (!usable(f)) return marketUp;
  const c = pushesOf(f.w, x);
  return sigm(logit(marketUp) + f.worth.b + f.worth.a.reduce((s, a, l) => s + a * c[l], 0));
}
// the record bucket for a needle this far from the market
export const recordAt = (f, needle, marketUp) => (usable(f) && marketUp != null ? f.record[APART.findLastIndex((lo) => Math.abs(needle - marketUp) >= lo)] : null);

// ---------- big bets ----------
// A bet: { t (s), up (+1 backs Up, −1 Down), q (the price of the side it backs, 0–1), usd, wallet (international only) }.
// Only buys are bets: a sale mostly closes a position (profit taken or a loss cut) rather than taking a new view.
// One wallet's orders on one side in the same second are one bet (a big order is sometimes sent in pieces).
export function joinBets(bets) {
  const by = new Map();
  for (const b of bets) {
    const key = b.wallet ? `${b.wallet}|${b.up}|${b.t}` : null, g = key && by.get(key);
    if (g) { const sh = g.usd / g.q + b.usd / b.q; g.usd += b.usd; g.q = g.usd / sh; } else by.set(key ?? Symbol(), { ...b });
  }
  return [...by.values()];
}
// One source's inputs and what its tip lists. Each input is sign·log(1 + |x| / unit): in units of one bet of the
// smallest size it counts, the log keeping one huge bet from swamping the rest.
//   all: net dollars backing Up in bets of T or more;
//   dog: the same over underdog bets (DOG_USD and DOG_Q), so the fit can weigh those apart from the rest;
//   top: net dollars from top bettors (judge(wallet).top) in the window's second half (from mid on), of any size the feed
//   keeps: copying those bets is what paid (aids.js TOP_STAKE). 0 without wallets (Polymarket US is anonymous).
// up, down: the bets of T or more on each side; dog.up, dog.down: the underdog bets; late.up, late.down: the top
// bettors' second-half bets; each { usd, n, accounts, top } (accounts: different wallets, top: those judge() calls top
// bettors; 0 without wallets).
const sq = (x, unit) => Math.sign(x) * Math.log1p(Math.abs(x) / unit);
export function betInputs(bets, T, judge = null, mid = -Infinity) {
  const side = () => ({ usd: 0, n: 0, who: new Set(), top: new Set() });
  const S = { up: side(), down: side() }, D = { up: side(), down: side() }, L = { up: side(), down: side() }, none = { top: false };
  const add = (s, b, j) => { s.usd += b.usd; s.n++; if (b.wallet) { s.who.add(b.wallet); if (j.top) s.top.add(b.wallet); } };
  for (const b of bets) {
    const j = (judge && b.wallet && judge(b.wallet)) || none, k = b.up > 0 ? 'up' : 'down';
    if (b.usd >= T) add(S[k], b, j);
    if (b.usd >= DOG_USD && b.q <= DOG_Q) add(D[k], b, j);
    if (j.top && b.t >= mid) add(L[k], b, j);
  }
  const out = (s) => ({ usd: s.usd, n: s.n, accounts: s.who.size, top: s.top.size });
  const net = S.up.usd - S.down.usd, dog = D.up.usd - D.down.usd, top = L.up.usd - L.down.usd;
  return { n: S.up.n + S.down.n, net, top, up: out(S.up), down: out(S.down), dog: { up: out(D.up), down: out(D.down) }, late: { up: out(L.up), down: out(L.down) },
    cols: [sq(net, T), sq(dog, DOG_USD), sq(top, FEED_USD)] };
}

// ---------- wallet ratings (the international site, where every trade names its wallet) ----------
// A wallet's record over its settled bets: n, e = Σ(won − q) (what its bets won beyond the prices paid), v = Σ q(1 − q)
// (the spread luck alone gives each bet). Its rating is its average beyond the prices, shrunk toward 0 by how much luck
// could explain, in units of the spread of skill between wallets: ē·n / (n + k) / τ, where k = σ² / τ², σ² the average
// bet's luck spread and τ² the spread of true skill between wallets (the spread of the wallets' averages less the part
// luck explains: the usual moment estimate). No spread left (τ² ≤ 0): every rating 0, the skill input off.
export function ratingModel(records) {
  let N = 0, se = 0, see = 0, sl = 0, sv = 0;
  for (const r of records) { if (!(r?.n > 0)) continue; const e = r.e / r.n; N++; se += e; see += e * e; sl += r.v / r.n / r.n; sv += r.v / r.n; }
  if (N < 2) return { k: null, tau: 0, wallets: N };
  const tau2 = (see - (se * se) / N) / (N - 1) - sl / N;
  return tau2 > 0 ? { k: sv / N / tau2, tau: Math.sqrt(tau2), wallets: N } : { k: null, tau: 0, wallets: N };
}
export const ratingOf = (rec, M) => (rec?.n > 0 && M?.tau > 0 ? ((rec.e / rec.n) * rec.n) / (rec.n + M.k) / M.tau : 0);
// A wallet's rating per share (r) and whether it is a top bettor by dollars (aids.js TOP_STAKE: staked S, profit P)
export const judgeOf = (rec, M) => ({ r: ratingOf(rec, M), top: rec?.S >= TOP_STAKE && rec.P >= TOP_RETURN * rec.S });
// a settled window's bets -> each wallet's record grows by one bet per side it backed (its pieces joined, at their
// average price), and by its dollars: S staked, P profit (a stake buys stake / price shares, each paying $1 if it wins);
// upWon: the international result
export function addRecords(recs, bets, upWon) {
  const per = new Map();
  for (const b of bets) {
    if (!b.wallet) continue;
    const k = `${b.wallet}|${b.up}`, g = per.get(k) ?? per.set(k, { wallet: b.wallet, up: b.up, usd: 0, sh: 0 }).get(k);
    g.usd += b.usd; g.sh += b.usd / b.q;
  }
  for (const g of per.values()) {
    const q = g.usd / g.sh, won = (g.up > 0) === !!upWon ? 1 : 0, r = recs.get(g.wallet) ?? recs.set(g.wallet, { n: 0, e: 0, v: 0, S: 0, P: 0 }).get(g.wallet);
    r.n++; r.e += won - q; r.v += q * (1 - q); r.S = (r.S ?? 0) + g.usd; r.P = (r.P ?? 0) + won * g.sh - g.usd;
  }
  return recs;
}

// ---------- the value snipe over the history ----------
// The first row of each window where the user's rule holds (as engine/state.js valueFor: more than minMins left, BTC
// within maxGap, the favorite at minOdds or more; never a frozen print), and the underdog bought there at the ask and held
// to the close at fee rate theta -> [{ start, sideUp (the underdog's ±1), net (¢ a share), lights (code) }]
export function snipesOf(windows, { minMins, maxGap, minOdds }, theta) {
  const out = [];
  for (const w of windows) {
    if (w.upWon == null) continue;
    const i = w.rows.findIndex((r, k) => {
      if (!r || r[3] || r[2] == null) return false;
      const up = upCents(r[0], r[1]);
      return w.rows.length - k > minMins && Math.abs(r[2]) <= maxGap && Math.max(up, 100 - up) >= minOdds;
    });
    if (i < 0) continue;
    const r = w.rows[i], favUp = upCents(r[0], r[1]) >= 50, ask = favUp ? 100 - r[0] : r[1], won = favUp ? 1 - w.upWon : w.upWon;
    out.push({ start: w.start, sideUp: favUp ? -1 : 1, net: 100 * won - ask - 100 * fee(ask / 100, theta), lights: r[4] ?? 0 });
  }
  return out;
}
// mean ¢ a share, its 90% range (± half), and the count
const statOf = (xs) => {
  if (!xs.length) return { mean: null, half: null, n: 0 };
  const m = xs.reduce((s, x) => s + x, 0) / xs.length, sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, xs.length - 1));
  return { mean: m, half: (Z90 * sd) / Math.sqrt(xs.length), n: xs.length };
};
// -> { all: stat, lights: {id: stat}, from, to } for the snipes the rule finds, each light counted where it was lit
// for the underdog
export function snipeFigures(windows, rule, theta) {
  const s = snipesOf(windows, rule, theta);
  return {
    all: statOf(s.map((x) => x.net)),
    lights: Object.fromEntries(LIGHTS.map((L, i) => [L.id, statOf(s.filter((x) => litIn(x.lights, i, x.sideUp)).map((x) => x.net))])),
    from: s.length ? iso(s[0].start) : null, to: s.length ? iso(s.at(-1).start) : null,
  };
}

// ---------- base rates (engine/baserates.js reads these, as it read data/base-rates.json) ----------
// Every row, each side: bought at the ask, held to the close at theta; and whether the side's bid later reached each
// target. Cells by minutes left and 5¢ ask bucket. Target prices: the ones the Market lab's cell card lists.
const TARGETS = [0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70];
export function baseRatesOf(hist, theta, volByHour = null) {
  const out = { generated: new Date().toISOString().slice(0, 10), theta, volByHour };
  for (const hz of ['15m', '5m']) {
    const agg = new Map(), H = hist?.[hz];
    let used = 0;
    for (const w of H?.windows ?? []) {
      if (w.upWon == null) continue;
      used++;
      w.rows.forEach((r, i) => {
        if (!r) return;
        const later = w.rows.slice(i + 1).filter(Boolean);
        for (const up of [true, false]) {
          const a = up ? r[1] / 100 : 1 - r[0] / 100;
          if (!(a >= 0.02 && a <= 0.98)) continue; // a 1¢ or 99¢ ask is the book's edge, not a price anyone set
          const won = up ? w.upWon : 1 - w.upWon, peak = Math.max(0, ...later.map((q) => (up ? q[0] / 100 : 1 - q[1] / 100)));
          const k = `${w.rows.length - i}:${Math.floor(a * 20 + 1e-9)}`, c = agg.get(k) ?? agg.set(k, { m: w.rows.length - i, b: Math.floor(a * 20 + 1e-9), n: 0, win: 0, hold: 0, touch: {} }).get(k);
          c.n++; c.win += won; c.hold += won - a - fee(a, theta);
          for (const X of TARGETS) if (X > a) c.touch[X] = (c.touch[X] ?? 0) + (peak >= X - 1e-9);
        }
      });
    }
    const cells = [...agg.values()].sort((p, q) => p.m - q.m || p.b - q.b).map((c) => ({
      minLeft: c.m, askLo: (c.b * 5) / 100, n: c.n, win: r4(c.win / c.n), evHold: r4(c.hold / c.n),
      touchFloor: Object.fromEntries(TARGETS.filter((X) => X > (c.b * 5) / 100 + 0.05).map((X) => [X.toFixed(2), r4((c.touch[X] ?? 0) / c.n)])),
    }));
    out[hz] = { windows: used, from: H?.from ?? null, to: H?.to ?? null, live: H?.live ?? 0, cells };
  }
  return out;
}

// the bundled file with the live windows merged in, in the file's own shape (engine/backtest.js unpack reads it)
export function asFile(file, live = []) {
  const H = mergeHistory(file, live), out = { ...file };
  for (const hz of ['15m', '5m']) {
    if (file?.[hz]) out[hz] = { ...file[hz], n: H[hz].windows.length, from: H[hz].from, to: H[hz].to, live: H[hz].live, w: H[hz].windows.map((w) => [w.start, w.upWon, w.ptb, w.rows]) };
  }
  return out;
}

// ---------- the aids' records, the cone's width and typical move by hour ----------
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const HZS = ['15m', '5m'];

// Waves' and Project's records (the panel's tips): the bundled ones (data/aid-records.json) pooled with every watched
// window that has a result and was graded after its close (engine/main.js aidHalves; aids.js gradeHalf).
export function aidRecordsOf(file, live = []) {
  const out = { waves: {}, project: {} };
  for (const hz of HZS) {
    const w0 = file?.waves?.[hz], p0 = file?.project?.[hz], wn = w0?.n ?? 0, pn = p0?.n ?? 0, pk = p0?.picks ?? 0;
    const W = { n: wn, hit: (w0?.hit ?? 0) * wn, luck: (w0?.luck ?? 0) * wn, from: w0?.from ?? null, to: w0?.to ?? null };
    const P = { n: pn, inside: (p0?.inside ?? 0) * pn, picks: pk, right: (p0?.right ?? 0) * pk, side: (p0?.side ?? 0) * pk, from: p0?.from ?? null, to: p0?.to ?? null };
    const span = (R, d) => { if (!R.from || d < R.from) R.from = d; if (!R.to || d > R.to) R.to = d; };
    for (const x of live) {
      const a = x.aid;
      if (x.hz !== hz || x.upWon == null || !a) continue;
      const d = iso(x.start);
      if (a.wave) { W.n++; W.hit += a.wave[0]; W.luck += a.wave[1]; span(W, d); }
      if (a.inside != null) { P.n++; P.inside += a.inside; span(P, d); }
      if (a.lines != null && a.lines * 2 !== LINES) { P.picks++; P.right += +((a.lines * 2 > LINES) === !!x.upWon); P.side += +(!!a.above === !!x.upWon); }
    }
    out.waves[hz] = W.n ? { n: W.n, hit: r4(W.hit / W.n), luck: r4(W.luck / W.n), from: W.from, to: W.to } : null;
    out.project[hz] = P.n ? { n: P.n, inside: r4(P.inside / P.n), picks: P.picks, right: P.picks ? r4(P.right / P.picks) : null,
      side: P.picks ? r4(P.side / P.picks) : null, from: P.from, to: P.to } : null;
  }
  return out;
}

// The cone shows where BTC stayed 8 times in 10, so its width is the multiple of σ$·√Δt that held 80% of the 5 s points
// of second halves so far: the bundled counts (aid-records.json cone: points by z rounded up to 0.01, the last slot
// holding everything at or past it) plus every graded watched window's points (z × 100, rounded up). null with none.
export const zKey = (z) => Math.max(0, Math.ceil(z * 100 - 1e-9)); // − 1e-9: 1.2 is 120, not 121 by float error
export function coneWidthOf(counts, liveKeys = []) {
  const c = counts?.length ? counts.slice() : Array(401).fill(0);
  for (const k of liveKeys) c[Math.min(k, c.length - 1)]++;
  const total = c.reduce((s, x) => s + x, 0);
  let cum = 0;
  for (let k = 0; k < c.length; k++) if (total && (cum += c[k]) >= 0.8 * total) return k / 100;
  return null;
}
export const conesOf = (file, live = []) => Object.fromEntries(HZS.map((hz) => [hz,
  coneWidthOf(file?.cone?.[hz]?.counts, live.flatMap((x) => (x.hz === hz && x.upWon != null && x.aid?.z ? x.aid.z : [])))]));

// Typical move by hour (aids.js sigUsd's stand-in while the live σ has too few minutes): σ per second of one UTC hour h
// of a 5 s grid (G[i] at T0 + 5i, T0 ≡ 4 mod 5), from the 60 one-minute log returns that end inside it, with at least 45
// of them present: the rule base-rates.json's figures were made with (research/base_rates.py). null with fewer.
export function hourSigma(T0, G, h) {
  const r = [];
  for (let k = 0; k < 60; k++) {
    const i = (h - 56 + 60 * k - T0) / 5, a = G[i], b = G[i + 12];
    if (a > 0 && b > 0) r.push(Math.log(b / a));
  }
  if (r.length < 45) return null;
  const m = r.reduce((s, x) => s + x, 0) / r.length;
  return Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / r.length / 60);
}
// every whole hour of a grid -> Map(hour start -> σ)
export function hoursOf(T0, G) {
  const out = new Map();
  for (let h = Math.ceil(T0 / 3600) * 3600; h + 3600 <= T0 + 5 * G.length; h += 3600) { const s = hourSigma(T0, G, h); if (s != null) out.set(h, s); }
  return out;
}
// Map(hour start -> σ) -> { weekday: [24], weekend: [24] }: the median of each UTC hour's σ over every weekday or weekend
// day so far; an hour of the day with none keeps the shipped figure (fallback, base-rates.json volByHour)
export function volByHourOf(hours, fallback = null) {
  const by = { weekday: Array.from({ length: 24 }, () => []), weekend: Array.from({ length: 24 }, () => []) };
  for (const [h, s] of hours) { const d = new Date(h * 1000), wd = d.getUTCDay(); by[wd === 0 || wd === 6 ? 'weekend' : 'weekday'][d.getUTCHours()].push(s); }
  const med = (a) => { const b = a.slice().sort((x, y) => x - y), k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
  return Object.fromEntries(Object.entries(by).map(([k, a]) => [k, a.map((v, i) => (v.length ? Math.round(med(v) * 1e8) / 1e8 : fallback?.[k]?.[i] ?? null))]));
}
