// Reading aids for BTC windows: Waves, Project and the Finish score, plus the grading the shipped records come from
// (docs/v2-build-plan.md §2.1–2.4). Pure: the offscreen engine and research/aid_records.mjs import the same code, so the
// record shown is the record of this algorithm. Nothing here predicts: no aid has a tested edge, each ships its record.
import { Phi, effSeconds, zScore } from '../lib/math.js';

const GRID = 5, LEAD = 180, COUNT_FROM = 60, Z80 = 1.2816, PATHS = 40, KEEP = 8, AR = 0.985, AR_AMP = 0.55;
const NAMES = [null, '1', '2', '3', '4', '5', 'A', 'B', 'C']; // NAMES[i]: the wave that ends at pivot i
const r2 = (v) => Math.round(v * 100) / 100, r1 = (v) => Math.round(v * 10) / 10;
const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const usd = (v) => `$${Math.round(Math.abs(v)).toLocaleString('en-US')}`;
const big = (v) => (v >= 999500 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`); // never "$1000K"
const pct = (r) => `${Math.round(r * 100)}%`;
const took = (s) => (s < 60 ? 'in under a minute' : `in about ${Math.round(s / 60)} minute${Math.round(s / 60) === 1 ? '' : 's'}`);

// ---------- shared inputs ----------

// The 5 s grid live and history share: at each T ≡ 4 (mod 5) in [from, to], the newest sample in (T − 5, T], else no
// point. History stores 5 s closes at label + 4, which are exactly these points. samples: [{t, px}] oldest first.
export function gridOf(samples, from, to) {
  const out = [];
  let j = 0;
  for (let T = from + ((((4 - from) % GRID) + GRID) % GRID); T <= to; T += GRID) {
    while (j < samples.length && samples[j].t <= T) j++;
    const s = samples[j - 1];
    if (s && s.t > T - GRID) out.push({ t: T, px: s.px });
  }
  return out;
}

// The 61 one-minute prices of the trailing hour that σ comes from (sigmaFrom); a minute with no sample in the 60 s
// before it is null and skipped. Factored out of updateSigma (engine/main.js) so research uses the same points.
export function minutePoints(s, nowSec) {
  const pts = [];
  if (!s.length) return pts;
  for (let k = 0, j = 0; k <= 60; k++) {
    const T = nowSec - 3600 + 60 * k;
    while (j + 1 < s.length && s[j + 1].t <= T) j++;
    pts.push(s[j].t <= T && T - s[j].t < 60 ? s[j].px : null);
  }
  return pts;
}

// σ$ ($ per √s): the live σ times BTC, else the median σ for this UTC hour (base-rates.json volByHour).
export function sigUsd(sigma, px, volByHour, nowSec) {
  const d = new Date(nowSec * 1000), wd = d.getUTCDay();
  const s = sigma ?? volByHour?.[wd === 0 || wd === 6 ? 'weekend' : 'weekday']?.[d.getUTCHours()];
  return s && px ? s * px : null;
}

// ---------- waves ----------

// Swings: a pivot is confirmed once price reverses by h from the running extreme since the last pivot. ext is that
// running extreme (the end of the leg still in progress), the only part that changes as points arrive. each(pivots, ext),
// if given, runs after every point.
export function zigzag(grid, h, each = null) {
  const pivots = [];
  let dir = 0, ext = null, hi = null, lo = null;
  for (const p of grid) {
    if (!dir) {
      if (!hi || p.px > hi.px) hi = p;
      if (!lo || p.px < lo.px) lo = p;
      if (hi.px - p.px >= h) { pivots.push({ t: hi.t, px: hi.px, kind: 'high' }); dir = -1; ext = p; }
      else if (p.px - lo.px >= h) { pivots.push({ t: lo.t, px: lo.px, kind: 'low' }); dir = 1; ext = p; }
    } else if (dir * (p.px - ext.px) > 0) ext = p;
    else if (dir * (ext.px - p.px) >= h) { pivots.push({ t: ext.t, px: ext.px, kind: dir > 0 ? 'high' : 'low' }); dir = -dir; ext = p; }
    each?.(pivots, ext);
  }
  return { pivots, ext, dir };
}

// Whether pivots piv = P0…Pk (k = 2, 3, 4, 5 or 7) pass as one Elliott count (specs.md §1.2), the leg in progress being
// wave NAMES[k + 1]. x is the in-progress extreme, so a wave 4 already inside wave 1's range fails R3 before it is confirmed.
export function fits(piv, x) {
  const n = piv.length;
  if (![3, 4, 5, 6, 8].includes(n)) return false;
  const P = piv.map((p) => p.px), d = Math.sign(P[1] - P[0]), W = (i) => Math.abs(P[i] - P[i - 1]);
  return d * (P[2] - P[0]) > 0 // R1: wave 2 does not retrace past the start of wave 1
    && (n < 4 || d * (P[3] - P[1]) > 0) // R2: wave 3 goes past the end of wave 1
    && (n < 4 || d * ((n === 4 ? x : P[4]) - P[1]) > 0) // R3: wave 4 stays out of wave 1's range
    && (n < 6 || !(W(3) < W(1) && W(3) < W(5))) // R4: wave 3 is not the shortest of 1, 3, 5
    && (n < 8 || d * (P[5] - P[7]) > 0); // B does not pass the end of wave 5
}

// Elliott count on the newest confirmed pivots: the largest that passes, as { piv, d }. Tried in turn: 5 + A + B
// (C in progress), a full 5 (A), then k = 4, 3, 2.
export function countWaves(pivots, x) {
  for (const n of [8, 6, 5, 4, 3]) {
    if (pivots.length < n) continue;
    const piv = pivots.slice(-n);
    if (fits(piv, x)) return { piv, d: Math.sign(piv[1].px - piv[0].px) };
  }
  return null;
}

// The count shown at the last point of g, held steady (plan §10): a count keeps its first turn while it and every turn
// confirmed since still pass as one count (fits); once it fails, or reaches 7 or 9 turns, countWaves picks a new one on
// the newest turns. Picking afresh on every update renumbered the turns in 86% of past 15m windows. Replayed point by
// point, so the count at a moment is the same live, after a restart and in research.
// Only turns from `from` on are counted.
export function steadyCount(g, h, from) {
  const pv = [];
  let a = -1, k = 0;
  zigzag(g, h, (pivots, ext) => {
    if (pivots.length > k && pivots[k++].t >= from) pv.push(pivots.at(-1));
    if (a >= 0 && !fits(pv.slice(a), ext?.px)) a = -1;
    if (a < 0) { const c = countWaves(pv, ext?.px); a = c ? pv.indexOf(c.piv[0]) : -1; }
  });
  return a < 0 ? null : { piv: pv.slice(a), d: Math.sign(pv[a + 1].px - pv[a].px) };
}

// Fibonacci box for the wave after pivots P (prices P0…Pk; wave NAMES[P.length]) and where the count is wrong
// (specs.md §1.3; the invalidation is the pivot price itself). 'B' has no table row: 0.5–0.618 of A is used only to
// carry the Project spine on to C. At least $4 tall.
export function targetBox(P, d) {
  const n = P.length, W = (i) => Math.abs(P[i] - P[i - 1]);
  let base, s, a, b, inv;
  if (n === 2) [base, s, a, b, inv] = [P[1], -d, 0.5 * W(1), 0.618 * W(1), P[0]];
  else if (n === 3) [base, s, a, b, inv] = [P[2], d, 1.618 * W(1), 2.618 * W(1), P[0]];
  else if (n === 4) { const room = Math.abs(P[3] - P[1]); [base, s, a, b, inv] = [P[3], -d, Math.min(0.236 * W(3), room), Math.min(0.382 * W(3), room), P[1]]; } // clipped at P1
  else if (n === 5) {
    [a, b] = [W(1), 0.618 * Math.abs(P[3] - P[0])].sort((u, v) => u - v);
    if (W(3) < W(1)) { b = Math.min(b, W(3)); a = Math.min(a, b); } // wave 5 may not outrun wave 3 (R4)
    [base, s, inv] = [P[4], d, P[4]];
  } else if (n === 6) [base, s, a, b, inv] = [P[5], -d, 0.382 * Math.abs(P[5] - P[0]), 0.618 * Math.abs(P[5] - P[0]), P[5]];
  else if (n === 7) [base, s, a, b, inv] = [P[6], d, 0.5 * W(6), 0.618 * W(6), P[5]];
  else if (n === 8) [base, s, a, b, inv] = [P[7], -d, W(6), 1.618 * W(6), P[7]];
  else return null;
  let [lo, hi] = [base + s * a, base + s * b].sort((u, v) => u - v);
  if (hi - lo < 4) { const m = (lo + hi) / 2; [lo, hi] = [m - 2, m + 2]; }
  // impulse waves are wrong once price goes back past the level against the trend; corrections once it goes on with it
  const dir = (n <= 5) === d > 0 ? 'below' : 'above';
  // widening never pushes the box past the level that voids the count (a short wave 4 clipped at P1)
  if (dir === 'below' && lo < inv) [lo, hi] = [inv, inv + hi - lo];
  if (dir === 'above' && hi > inv) [lo, hi] = [inv - (hi - lo), inv];
  return { wave: NAMES[n], target: [lo, hi], invalid: { px: inv, dir } };
}

// plain-word tip body for the leg that ends at pivots[i]
function legText(pv, i, d) {
  const m = pv[i].move, lab = pv[i].label, turn = m > 0 ? 'bounce' : 'dip';
  // "so far" is read now, so it is checked against every confirmed leg, later ones included
  const longest = i > 1 && pv.every((p, j) => !j || j === i || Math.abs(m) > Math.abs(p.move));
  const what = longest ? 'the longest swing so far' : {
    1: () => 'the first swing of the count',
    2: () => `a ${turn} that took back ${pct(Math.abs(m / pv[1].move))} of wave 1`,
    3: () => 'past the end of wave 1',
    4: () => `a ${turn} that stayed ${d < 0 ? "under wave 1's low" : "above wave 1's high"}`,
    5: () => 'the fifth and last swing of the count',
    A: () => 'the first swing against the five waves',
    B: () => `a ${turn} that took back ${pct(Math.abs(m / pv[6].move))} of wave A`,
  }[lab]();
  return `BTC ${m > 0 ? 'rose' : 'fell'} ${usd(m)} ${took(pv[i].secs)}, ${what}.`;
}

// aids.waves at `now` (plan §3.1 shape) or null without a valid count. grid: gridOf points; sig: σ$.
// The zigzag runs from start − 180 s; only pivots from start − 60 s are counted. A turn needs a reversal of one typical
// move over a fifteenth of the window (σ$·√60 in 15m, σ$·√20 in 5m), at least $5: half that renumbered the count in 86% of
// past 15m windows and switched it on and off about 6 times per window (plan §11, steady wave count).
export function wavesAt(grid, { start, end, sig, now }) {
  const g = grid.filter((p) => p.t >= start - LEAD && p.t <= now);
  if (g.length < 2 || !(sig > 0)) return null;
  const c = steadyCount(g, Math.max(5, sig * Math.sqrt((end - start) / 15)), start - COUNT_FROM);
  if (!c) return null;
  const box = targetBox(c.piv.map((p) => p.px), c.d), [lo, hi] = box.target;
  const pivots = c.piv.map((p, i) => ({
    t: p.t, px: r2(p.px), kind: p.kind, label: NAMES[i],
    move: i ? r2(p.px - c.piv[i - 1].px) : null, secs: i ? p.t - c.piv[i - 1].t : null,
  }));
  const tips = {};
  for (let i = 1; i < pivots.length; i++) tips[pivots[i].label] = `Wave ${pivots[i].label}\n${legText(pivots, i, c.d)}`;
  const last = pivots.at(-1), dx = g.at(-1).px - last.px;
  tips[box.wave] = `Wave ${box.wave}\nIn progress: ${Math.round(Math.abs(dx)) ? `BTC is ${usd(dx)} ${dx > 0 ? 'above' : 'below'}` : 'BTC is back'} where wave ${last.label} ended.`;
  return {
    pivots, wave: box.wave, target: [r2(lo), r2(hi)], invalid: { px: r2(box.invalid.px), dir: box.invalid.dir },
    tip: {
      target: `Wave ${box.wave} target\nThe box Elliott wave rules give: ${usd(lo)}–${usd(hi)}. The wave count is wrong if BTC ${box.invalid.dir === 'above' ? 'rises above' : 'falls below'} ${usd(box.invalid.px)}.`,
      waves: tips,
    },
  };
}

// ---------- project ----------

// Seeded draws: the same (slug, stream, absolute second) always gives the same normal whatever the anchor, so
// re-anchoring a projection shifts its paths and never re-rolls them (gaps.md Q9). FNV-1a key, murmur3 mixing.
const seedOf = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const mix = (h) => { h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0; };
const gauss = (seed, k, u) => {
  const a = mix(mix(seed + Math.imul(k + 1, 0x9e3779b9)) ^ u), b = mix(a + 0x6a09e667);
  return Math.sqrt(-2 * Math.log((a + 0.5) / 4294967296)) * Math.cos((2 * Math.PI * (b + 0.5)) / 4294967296);
};

// Brownian noise of stream k, 0 at `at`, one value per whole second to `end` ($; sig = σ$ per √s).
export function walk(slug, k, at, end, sig) {
  const seed = seedOf(slug), w = new Float64Array(end - at + 1);
  for (let u = at + 1; u <= end; u++) w[u - at] = w[u - at - 1] + sig * gauss(seed, k, u);
  return w;
}

// Spine (specs.md §2.2), per whole second at…end: from the anchor to the midpoint of the current wave's box, then the
// next guideline boxes in turn (each midpoint taken as the next pivot), each wave lasting the mean confirmed leg D̄;
// flat after the last box, and flat at x0 without a count. Cosine easing between knots (plan §10): the slope is 0 at
// every knot, so the spine, band and paths bend there instead of kinking.
function spineOf(w, at, x0, end) {
  const knots = [[at, x0]];
  if (w) {
    const P = w.pivots.map((p) => p.px), d = Math.sign(P[1] - P[0]), legs = w.pivots.slice(1).map((p) => p.secs);
    const D = Math.min(end - at, Math.max(20, legs.reduce((s, v) => s + v, 0) / legs.length));
    for (let t = at + Math.max(10, D - (at - w.pivots.at(-1).t)), box; knots.at(-1)[0] < end && (box = targetBox(P, d)); t += D) {
      const mid = (box.target[0] + box.target[1]) / 2;
      knots.push([t, mid]); P.push(mid);
    }
  }
  const out = new Float64Array(end - at + 1);
  for (let u = at, k = 0; u <= end; u++) {
    while (k + 1 < knots.length && knots[k + 1][0] <= u) k++;
    const [ta, va] = knots[k], nx = knots[k + 1];
    out[u - at] = nx ? va + ((nx[1] - va) * (1 - Math.cos((Math.PI * (u - ta)) / (nx[0] - ta)))) / 2 : va;
  }
  return out;
}

// aids.project (plan §2.3). Before half-time it is anchored at the newest grid point (or `live`, the live dot); from
// half-time on it is the one anchored at half-time, which is what the record grades: pass the kept freezeProject()
// back as `frozen` so it never changes. Point i is at t0 + i·step, the last one at `end` (at most 150 points).
export function projectAt({ slug, start, end, step, grid, sig, now, live = null, frozen = null }) {
  const half = start + (end - start) / 2, done = now >= half;
  if (done && frozen) { const { t0, center, lo, hi, paths, close, at } = frozen; return { t0, step: frozen.step, center, lo, hi, paths, close, frozen: true, at }; }
  const g = grid.filter((p) => p.t <= (done ? half : now)), a = !done && live ? live : g.at(-1);
  if (!a || !(sig > 0) || a.t >= end) return null;
  const at = a.t, N = end - at, sp = spineOf(wavesAt(g, { start, end, sig, now: at }), at, a.px, end);
  // the wave guideline is held inside the range 8 in 10 random walks from the anchor reach (Z80·σ$·√Δt) by a smooth tanh
  // squeeze, so it never kinks: unchecked, chained Elliott boxes left that range in half of past 15m windows (P90 $215
  // away, max $2,032) and drew sharp plunges and spikes the moment BTC moved before half-time
  for (let i = 1; i <= N; i++) { const E = Z80 * sig * Math.sqrt(i); sp[i] = a.px + E * Math.tanh((sp[i] - a.px) / E); }
  // highlighted path: AR noise run from a fixed origin before the window (the same draws whatever the anchor), pinned
  // to the spine at both ends
  const seed = seedOf(slug), ar = new Float64Array(N + 1);
  for (let u = Math.min(at, start - 600), v = 0; u <= end; u++) { v = AR * v + AR_AMP * sig * gauss(seed, PATHS, u); if (u >= at) ar[u - at] = v; }
  const path = sp.map((s, i) => s + ar[i] - (ar[0] * (N - i)) / N - (ar[N] * i) / N);
  const tail = path.subarray(Math.max(0, N - 60));
  const W = Array.from({ length: PATHS }, (_, k) => walk(slug, k, at, end, sig));
  const order = W.map((_, k) => k).sort((x, y) => W[x][N] - W[y][N]);
  const keep = Array.from({ length: KEEP }, (_, j) => W[order[Math.round((0.1 + (0.8 * j) / 7) * (PATHS - 1))]]);
  const n = Math.min(150, Math.ceil(N / step) + 1), idx = Array.from({ length: n }, (_, i) => (i === n - 1 ? N : i * step));
  const band = (i) => Z80 * sig * Math.sqrt(i), mean = (i) => W.reduce((s, w) => s + w[i], 0) / PATHS;
  return {
    t0: at, step,
    center: idx.map((i) => r2(path[i])), lo: idx.map((i) => r2(sp[i] - band(i))), hi: idx.map((i) => r2(sp[i] + band(i))),
    paths: keep.map((w) => idx.map((i) => r1(Math.max(sp[i] - band(i), Math.min(sp[i] + band(i), sp[i] + w[i] - mean(i)))))),
    close: r2(tail.reduce((s, v) => s + v, 0) / tail.length), frozen: done, at,
  };
}

// What the engine keeps at half-time (plan §2.3): the projection plus its anchor price and pick (a tie goes to Up, as
// the settlement does; no pick without a price to beat).
export const freezeProject = (p, ptb) => ({ ...p, frozen: true, anchor: p.center[0], pick: ptb == null ? null : p.close >= ptb ? 'up' : 'down' });

// ---------- finish score ----------

// Four readings toward Up in [−1, 1] (plan §2.4), their mean as a 50–100 lean to one side. Untested weights; not a
// win chance. sig: σ$; walls: $ of live walls between BTC and the price to beat, null when the book is not connected;
// btc120: BTC 120 s ago; projClose: the projected close. null without BTC, a price to beat or σ$ (no made-up score).
export function finishScore({ btc, ptb, sig, tau, lockedAvg = null, walls = null, btc120 = null, projClose = null }) {
  if (!(btc > 0 && ptb > 0 && sig > 0)) return null;
  const gap = btc - ptb, side = (v) => (v >= 0 ? 'above' : 'below');
  const v1 = 2 * Phi(zScore({ S: btc, K: ptb, sigma: sig / btc, tau, lockedAvg })) - 1;
  const v2 = walls ? Math.sign(gap) * Math.min(1, walls / 2e6) : 0;
  const d2 = btc120 == null ? null : btc - btc120, v3 = d2 == null ? 0 : clamp1(d2 / (sig * Math.sqrt(120)));
  const dp = projClose == null ? null : projClose - btc, v4 = dp == null ? 0 : clamp1(dp / (sig * Math.sqrt(Math.max(1, tau))));
  const v = [v1, v2, v3, v4], S = v.reduce((s, x) => s + x, 0) / 4, arrow = (x) => (x > 0.1 ? 'up' : x < -0.1 ? 'down' : 'flat');
  const texts = [
    `${Math.round(Math.abs(gap)) ? `BTC is ${usd(gap)} ${side(gap)}` : 'BTC is at'} the price to beat. A typical move in the time left is about ${usd(sig * Math.sqrt(effSeconds(tau)))}.`,
    walls == null ? 'The order book is not connected.'
      : walls > 0 && gap ? `${big(walls)} of ${gap < 0 ? 'sell' : 'buy'} orders sit between BTC and the price to beat.` : 'No big orders sit between BTC and the price to beat.',
    d2 == null ? 'No BTC price from 2 minutes ago yet.'
      : Math.round(Math.abs(d2)) ? `BTC moved ${usd(d2)} ${d2 > 0 ? 'up' : 'down'} in the last 2 minutes.` : 'BTC is level with 2 minutes ago.',
    dp == null ? 'No projected path yet.'
      : Math.round(Math.abs(dp)) ? `The projected path ends ${usd(dp)} ${side(dp)} BTC now.` : 'The projected path ends level with BTC now.',
  ];
  const labels = ['Gap vs typical move', 'Walls in the way', 'Last 2 min', 'Projected path'];
  return { side: S >= 0 ? 'up' : 'down', score: Math.round(50 + 50 * Math.abs(S)), v, rows: labels.map((l, i) => [l, arrow(v[i]), texts[i]]) };
}

// ---------- grading (research/aid_records.mjs; plan §2.2–2.3) ----------

// Waves at checkpoint `at`: hit = a grid point in (at, end] inside the box; mirror = the same for the box reflected
// about the checkpoint price (same height and near-edge distance, other side); luck = their mean.
export function gradeWaves(target, grid, at, end) {
  const x = grid.filter((p) => p.t <= at).at(-1)?.px;
  if (x == null) return null;
  const [lo, hi] = target, after = grid.filter((p) => p.t > at && p.t <= end);
  const hit = +after.some((p) => p.px >= lo && p.px <= hi), mirror = +after.some((p) => p.px >= 2 * x - hi && p.px <= 2 * x - lo);
  return { hit, mirror, luck: (hit + mirror) / 2 };
}

// Project: the half-time pick against the result, and the market's favorite at half-time (Up mid ≥ 0.5) against it.
export function gradeProject(pick, upWon, upMid = null) {
  return { right: +(pick === (upWon ? 'up' : 'down')), market: upMid == null ? null : +((upMid >= 0.5) === !!upWon) };
}
