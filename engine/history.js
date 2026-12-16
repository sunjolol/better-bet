// The window history: one row a minute for every BTC window, from the 60 days bundled in data/lab-windows.json plus
// every window the extension has watched since (IndexedDB 'history', recorded by engine/main.js logHistory). Every
// figure here is recomputed from it, so each grows more exact as windows are watched. Pure functions.
//
// Row: [Up bid ¢, Up ask ¢, gap $ (BTC − price to beat), stale (1: bid and ask as the minute before), lights code
// (lib/lights.js lightCode), gap line × 1000, past charts that finished Up (of LINES), walls line × 1000, buyers vs
// sellers line × 1000]. The bundled rows stop at the past charts: the walls and trade flow were never recorded then.
// rows[i] is i + 1 minutes after the start, so minutes left = rows.length − i.
import { fee } from '../lib/math.js';
import { LIGHTS, litIn } from '../lib/lights.js';
import { LINES } from './aids.js';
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

// ---------- the Reading as a chance ----------
// P(Up) = σ(logit(market's Up) + b + Σ wᵢ·lineᵢ): the market's odds, moved by each line as much as it has mattered in
// past windows. Weights come from a ridge logistic regression with the market as a fixed offset, so with no evidence a
// line weighs 0 and the needle sits on the market. The ridge strength is the one that best predicts held-out days
// (10-fold cross-validation by UTC day: the usual fold count, and whole days so a window's rows never sit on both sides).
export const LINE_NAMES = ['Gap vs typical move', 'Walls in the way', 'Buyers vs sellers', 'Past charts'];
const P = LINE_NAMES.length + 1; // the lines and a bias
const LAMBDAS = [0, 1, 10, 100, 1e3, 1e4, 1e5]; // from no shrinking to every weight pinned near 0 at this data size
const FOLDS = 10;
const logit = (p) => Math.log(p / (1 - p));
const sigm = (x) => 1 / (1 + Math.exp(-x));

// the four lines of a row, as finishScore's v (a line never recorded is 0: it adds nothing to the fit)
export const linesOf = (r) => [r[5] == null ? 0 : r[5] / 1000, r[7] == null ? 0 : r[7] / 1000, r[8] == null ? 0 : r[8] / 1000, r[6] == null ? 0 : (2 * r[6] - LINES) / LINES];

function design(windows) {
  const rows = [];
  for (const w of windows) {
    if (w.upWon == null) continue;
    w.rows.forEach((r) => { if (r && !r[3]) rows.push([...linesOf(r), 1, logit((r[0] + r[1]) / 200), w.upWon, dayOf(w.start) % FOLDS]); });
  }
  const n = rows.length, X = new Float64Array(n * P), off = new Float64Array(n), y = new Float64Array(n), fold = new Uint8Array(n);
  rows.forEach((r, i) => { for (let j = 0; j < P; j++) X[i * P + j] = r[j]; off[i] = r[P]; y[i] = r[P + 1]; fold[i] = r[P + 2]; });
  return { n, X, off, y, fold };
}

// Newton steps on the penalized log-likelihood over rows where keep(i); columns that are all 0 stay at weight 0
function fit(D, lambda, keep, w0) {
  const w = Float64Array.from(w0 ?? new Float64Array(P)), used = new Array(P).fill(false);
  for (let i = 0; i < D.n; i++) if (keep(i)) for (let j = 0; j < P; j++) if (D.X[i * P + j] !== 0) used[j] = true;
  const J = used.flatMap((u, j) => (u ? [j] : []));
  for (let it = 0; it < 50; it++) {
    const g = new Float64Array(P), H = new Float64Array(P * P);
    for (let i = 0; i < D.n; i++) {
      if (!keep(i)) continue;
      let eta = D.off[i];
      for (const j of J) eta += w[j] * D.X[i * P + j];
      const p = sigm(eta), r = p - D.y[i], v = p * (1 - p);
      for (const a of J) { const xa = D.X[i * P + a]; g[a] += r * xa; for (const b of J) H[a * P + b] += v * xa * D.X[i * P + b]; }
    }
    for (const a of J) { g[a] += lambda * w[a]; H[a * P + a] += lambda; }
    const d = solve(J.map((a) => J.map((b) => H[a * P + b])), J.map((a) => g[a]));
    if (!d) break;
    let big = 0;
    J.forEach((a, k) => { w[a] -= d[k]; big = Math.max(big, Math.abs(d[k])); });
    if (big < 1e-8) break;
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
const devianceOf = (D, w, keep) => {
  let s = 0;
  for (let i = 0; i < D.n; i++) {
    if (!keep(i)) continue;
    let eta = D.off[i];
    for (let j = 0; j < P; j++) eta += w[j] * D.X[i * P + j];
    const p = Math.min(1 - 1e-12, Math.max(1e-12, sigm(eta)));
    s -= 2 * (D.y[i] ? Math.log(p) : Math.log(1 - p));
  }
  return s;
};

// windows of one length -> { w: [4 line weights], b, lambda, n (rows), windows, gain (held-out deviance the lines save
// against the market alone, as a share), days } | null
export function fitReading(windows) {
  const D = design(windows);
  if (!D.n) return null;
  const days = new Set(windows.map((w) => dayOf(w.start))).size;
  let best = null;
  if (days >= FOLDS) {
    for (const lambda of LAMBDAS) {
      let dev = 0;
      for (let f = 0; f < FOLDS; f++) dev += devianceOf(D, fit(D, lambda, (i) => D.fold[i] !== f), (i) => D.fold[i] === f);
      if (!best || dev < best.dev) best = { lambda, dev };
    }
  } else best = { lambda: LAMBDAS.at(-1), dev: null }; // under 10 days: too few to cross-validate, so shrink the most
  const w = fit(D, best.lambda, () => true), all = () => true, base = devianceOf(D, new Float64Array(P), all);
  return { w: [...w.slice(0, P - 1)], b: w[P - 1], lambda: best.lambda, n: D.n, windows: windows.length, days, gain: base ? 1 - devianceOf(D, w, all) / base : 0 };
}

// the Reading's chance that Up wins: market's Up chance (0–1) and the four lines (finishScore v) -> 0–1, or null
export function readingChance(f, marketUp, v) {
  if (!f || marketUp == null || !(marketUp > 0 && marketUp < 1)) return null;
  return sigm(logit(marketUp) + f.b + f.w.reduce((s, x, i) => s + x * (v[i] ?? 0), 0));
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
    const r4 = (x) => Math.round(x * 1e4) / 1e4;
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
