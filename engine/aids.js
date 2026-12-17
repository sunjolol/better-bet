// Reading aids for BTC windows: Waves, Project and the Finish score, plus the grading the shipped records come from
// (docs/v2-build-plan.md §2.1–2.4). Pure: the offscreen engine and research/aid_records.mjs import the same code, so the
// record shown is the record of this algorithm. Nothing here predicts: no aid has a tested edge, each ships its record.
import { Phi, effSeconds, zScore, sigmaFrom } from '../lib/math.js';

const GRID = 5, LEAD = 180, COUNT_FROM = 60;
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

// Project (plan §10, Project cone): a cone sized to this chart's own swings, and what the past charts most like this one did next.
// Tested on 5,597 past 15m windows (research/x_project.mjs): no line drawn from a chart's shape called the direction
// better than a coin flip, so the cone is centered on BTC now; its width is the part this chart's recent swings get right.
// CONE, by window length: the multiple of σ$·√Δt (σ$ blended from the last 15 minutes and the trailing hour) holding 80%
// of the 5 s points of second halves in the first half of Oct 13 – Dec 12 (the second half: 1.17 in 15m, 1.07 in 5m).
// Only a fallback: the engine passes `width`, learned from every window so far (engine/history.js coneWidthOf).
const CONE = { 900: 1.21, 300: 1.11 }, SPAN = 15, AHEAD = 196, APART = 180; // AHEAD: 5 s points kept after a library moment (16 min + slack)
export const LINES = 7; // past-chart lines: an odd count, so their majority never ties (the user's pick, 2026-12-16)

// The past BTC moments Project matches against, built once: G, the 5 s grid (G[i] at T0 + 5i, NaN where missing), and
// each minute's point whose 15 minutes before and AHEAD points after are complete, with its trailing-hour σ$ (sg).
export function pastLibrary(T0, G) {
  const at = [], sg = [];
  next: for (let i = 720; i + AHEAD < G.length; i += 12) {
    for (let k = i - 180; k <= i + AHEAD; k++) if (!(G[k] === G[k])) continue next;
    const s = sigmaFrom(Array.from({ length: 61 }, (_, k) => G[i - 720 + 12 * k] || null));
    if (s) { at.push(i); sg.push(s * G[i]); }
  }
  return { T0, G, at: Int32Array.from(at), sg: Float64Array.from(sg) };
}

// The LINES library moments most like q (BTC over the half-window before M, SPAN points sp seconds apart, relative to
// BTC at M, in units of σ$·√(L/2)), one per episode (APART grid points between them), all finished before M.
export function matches(lib, q, M, sp, L) {
  const { T0, G, at, sg } = lib, d = sp / 5, norm = Math.sqrt(L / 2), top = [];
  for (let c = 0; c < at.length && T0 + 5 * (at[c] + AHEAD) <= M; c++) {
    const i = at[c], worst = top.length < 64 ? Infinity : top[63][0];
    let e = 0;
    for (let j = 1; j <= SPAN && e < worst; j++) { const v = (G[i - j * d] - G[i]) / (sg[c] * norm) - q[j - 1]; e += v * v; }
    if (e >= worst) continue;
    top.splice(top.findIndex((x) => x[0] > e) >>> 0, 0, [e, c]); // >>> 0: -1 (none larger) becomes the end
    if (top.length > 64) top.pop();
  }
  const out = [];
  for (const [, c] of top) if (out.length < LINES && out.every((o) => Math.abs(at[o] - at[c]) >= APART)) out.push(c);
  return out;
}

// aids.project: the cone and the past-chart lines from the anchor (`live`, the live dot, else the newest grid point) to
// `end`. Point k is at t0 + k·step, the last one at `end` (at most 150 points). grid: gridOf points covering at least the
// 15 minutes before `now`; sig: σ$ over the trailing hour; lib: pastLibrary() or null (no lines). The lines are matched at
// the newest whole minute of the grid (≡ 4 mod 60, the library's spacing) and carried on from there to the anchor, so
// they change once a minute, not on every price.
export function projectAt({ start, end, step, grid, sig, now, live = null, lib = null, width = null }) {
  const L = end - start, g = grid.filter((p) => p.t <= now), a = live ?? g.at(-1);
  if (!a || !(sig > 0) || a.t >= end) return null;
  const px = new Map(g.map((p) => [p.t, p.px])), last = g.at(-1)?.t, M = last == null ? null : last - ((((last - 4) % 60) + 60) % 60);
  const s15 = M == null ? null : sigmaFrom(Array.from({ length: 31 }, (_, j) => px.get(M - 900 + 30 * j) ?? null), 30);
  const sb = s15 ? Math.sqrt((sig * sig + (s15 * a.px) ** 2) / 2) : sig, N = end - a.t;
  const n = Math.min(150, Math.ceil(N / step) + 1), idx = Array.from({ length: n }, (_, k) => (k === n - 1 ? N : k * step));
  let paths = [];
  const sp = L / 30, q = Array.from({ length: SPAN }, (_, j) => (px.get(M - (j + 1) * sp) - px.get(M)) / (sig * Math.sqrt(L / 2)));
  if (lib && M != null && q.every((v) => v === v)) {
    const { G, at, sg } = lib, o = (a.t - M) / 5;
    const Gi = (x) => { const f = Math.floor(x); return G[f] + (G[f + 1] - G[f]) * (x - f); };
    paths = matches(lib, q, M, sp, L).map((c) => idx.map((k) => r1(a.px + (sig / sg[c]) * (Gi(at[c] + o + k / 5) - Gi(at[c] + o)))));
  }
  const W = width ?? CONE[L] ?? 1.2816, band = (k) => W * sb * Math.sqrt(k);
  // settle: each line's average over the window's final 60 s (its points from end − 60 on; in the final minute, all of
  // them), as Polymarket settles on the 60 s average and not on the last price
  const tail = idx.flatMap((k, j) => (k >= N - 60 ? [j] : [])), settle = paths.map((l) => r1(tail.reduce((s, j) => s + l[j], 0) / tail.length));
  return { t0: a.t, end, step, sb, width: W, center: idx.map(() => r2(a.px)), lo: idx.map((k) => r2(a.px - band(k))), hi: idx.map((k) => r2(a.px + band(k))), paths, settle };
}

// How many of the past-chart lines settle at or above the price to beat: { up, n }, or null without lines or a price to
// beat. A line settles on its final-60 s average (projectAt settle); in the final minute the seconds already printed count
// at lockedAvg, the rest at the line's average, as the settlement does.
export function pastCount(p, ptb, lockedAvg = null) {
  if (!p?.paths?.length || ptb == null) return null;
  const left = Math.min(60, p.end - p.t0), done = 60 - left;
  const fin = (i) => (done > 0 && lockedAvg != null ? (done * lockedAvg + left * p.settle[i]) / 60 : p.settle[i]);
  return { up: p.paths.filter((_, i) => fin(i) >= ptb).length, n: p.paths.length };
}

// ---------- finish score ----------

// FLOW_MIN: the shortest look-back for buyers vs sellers. Polymarket settles on BTC's average over the final 60 s, so in the
// last minute the trades that count are the ones inside that average. It is also the least it reads after the feeds open.
export const FLOW_MIN = 60;

// The four lines under the Reading: each one's reading toward Up in [−1, 1] (v, for its arrow until the needle's fit
// gives one) and its row [label, arrow, text, figure]. sig: σ$; bets: { intl, us, T, moveT, span, usSpan } (history.js
// betInputs of polymarket.com's and Polymarket US's bets of T dollars or more, the inputs from those of moveT or more;
// null when that feed is not connected; span, usSpan: the time each covers, as words), or null; flow: book.js flowOf (BTC bought from the asks and sold into the bids on Coinbase and
// Kraken, as far back as the window has left), null when those feeds are down; past: pastCount() of the Project lines.
// null without BTC, a price to beat or σ$.
export function finishScore({ btc, ptb, sig, tau, lockedAvg = null, bets = null, flow = null, past = null }) {
  if (!(btc > 0 && ptb > 0 && sig > 0)) return null;
  const gap = btc - ptb, side = (v) => (v >= 0 ? 'above' : 'below');
  const v1 = 2 * Phi(zScore({ S: btc, K: ptb, sigma: sig / btc, tau, lockedAvg })) - 1;
  const src = [bets?.intl, bets?.us].filter(Boolean), net = src.reduce((t, b) => t + b.net, 0), v2 = Math.sign(net);
  // buyers vs sellers: the bought share of the dollars traded, as −1 (all sold) to 1 (all bought), unscaled; level until it
  // has FLOW_MIN of trades. The text names the span it actually counted.
  const tot = flow ? flow.buy + flow.sell : 0, v3 = flow?.secs >= FLOW_MIN && tot > 0 ? clamp1((flow.buy - flow.sell) / tot) : 0;
  const span = !flow ? '' : flow.secs >= 90 ? `the last ${Math.round(flow.secs / 60)} minutes` : `the last ${Math.round(flow.secs / 5) * 5} seconds`;
  const v4 = past ? (2 * past.up - past.n) / past.n : 0, lead = past && (past.up * 2 >= past.n ? ['Up', past.up] : ['Down', past.n - past.up]);
  const v = [v1, v2, v3, v4], arrow = (x) => (x > 0.1 ? 'up' : x < -0.1 ? 'down' : 'flat');
  // one block per site, a line per side (the user's layout, 2026-12-16): dollars, then accounts and top bettors where
  // the site names its wallets (polymarket.com), else the number of bets (Polymarket US is anonymous)
  const betText = () => {
    const { intl, us, T, moveT = T, span = 'so far', usSpan = span } = bets, s1 = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const late = (k, s) => `Top bettors, second half, ${k}: ${usd(s.usd)} (${s1(s.accounts, 'account')})`;
    const line = (name, s, w) => `${name}: ${usd(s.usd)} (${w ? `${s1(s.accounts, 'account')}, ${s1(s.top, 'top bettor')}` : s1(s.n, 'bet')})`;
    const block = (b, site, when, w) => [`${site}, ${when}`,
      b.up.n ? line('Up', b.up, w) : 'Up: none', b.down.n ? line('Down', b.down, w) : 'Down: none',
      ...(b.dog.up.n || b.dog.down.n ? [b.dog.up.n && line('Underdog Up', b.dog.up, w), b.dog.down.n && line('Underdog Down', b.dog.down, w)] : ['Underdog: none']),
      // the top bettors' second-half bets: the bets whose copies paid (TOP_STAKE); only polymarket.com names its wallets
      ...(!w ? [] : b.late.up.n || b.late.down.n ? [b.late.up.n && late('Up', b.late.up), b.late.down.n && late('Down', b.late.down)] : ['Top bettors, second half: none'])];
    // a blank line between the sites and before the definitions, so each block reads at a glance
    return [intl ? block(intl, 'polymarket.com', span, true).filter(Boolean).join('\n') : 'polymarket.com: not connected', us && block(us, 'Polymarket US', usSpan, false).filter(Boolean).join('\n'),
      `Up and Down count bets of ${usd(T)} or more. Underdog bets are ${usd(DOG_USD)} or more at ${Math.round(DOG_Q * 100)}¢ or less. Top bettors have made ${Math.round(TOP_RETURN * 100)}% or more on ${usd(TOP_STAKE)} or more staked.`
      + (moveT > T ? `\nThe needle counts Up and Down bets of ${usd(moveT)} or more, the size that helped it call past windows, and all underdog bets.` : '')].filter(Boolean).join('\n\n');
  };
  const texts = [
    `${Math.round(Math.abs(gap)) ? `BTC is ${usd(gap)} ${side(gap)}` : 'BTC is at'} the price to beat. A typical move in the time left is about ${usd(sig * Math.sqrt(effSeconds(tau)))}.`,
    !src.length ? 'The whale feed is not connected.' : betText(),
    !flow ? 'The trade feed is not connected.' : flow.secs < FLOW_MIN ? 'Counting buyers and sellers: it needs a minute of trades after the deck opens.'
      : !tot ? `No BTC traded in ${span}.` : Math.abs(v3) <= 0.1 ? `Buying and selling are about even: ${big(tot)} of BTC traded in ${span}.`
        : `${Math.round((50 * (tot + Math.abs(flow.buy - flow.sell))) / tot)}% of the ${big(tot)} of BTC traded in ${span} was ${v3 > 0 ? 'bought at the asking price, so buyers are pushing' : 'sold at the bid, so sellers are pushing'}.`,
    !past ? 'No past charts yet.'
      : past.up * 2 === past.n ? `Similar past charts split ${past.up} and ${past.n - past.up}.` : `${lead[1]} of ${past.n} similar past charts finished ${lead[0]}.`,
  ];
  const figures = [null, src.length && net ? `${net > 0 ? 'Up' : 'Down'} ${usd(net)}` : null, null, null];
  return { v, rows: LINE_LABELS.map((l, i) => [l, arrow(v[i]), texts[i], figures[i]]) };
}
export const LINE_LABELS = ['Gap vs typical move', 'Whales', 'Buyers vs sellers', 'Past charts'];
// The user's floor for a big bet, which the Whales tip lists from, and their definition of an underdog bet: $100 or
// more on a side priced 25¢ or less (2026-12-16). The size whose Up and Down bets move the needle is measured apart.
export const BIG_USD = 200, DOG_USD = 100, DOG_Q = 0.25;
// The smallest polymarket.com bet BetterBet keeps (engine/intl.js): every one builds the wallet records.
export const FEED_USD = 50;
// A top bettor: a polymarket.com wallet that has made 25% or more on $5,000 or more staked. research/whale_copy.mjs
// (2026-12-16): copying such wallets' bets in the second half of a window made 2.4¢ a share after the fee on 15m windows
// (514 trades) and 8.2¢ on 5m windows that played no part in choosing it; a 10% bar made less, so a stronger record
// copies better. The user judges wallets by dollar profit, not win rate.
export const TOP_STAKE = 5000, TOP_RETURN = 0.25;

// ---------- grading (research/aid_records.mjs; plan §2.2) ----------

// Waves at checkpoint `at`: hit = a grid point in (at, end] inside the box; mirror = the same for the box reflected
// about the checkpoint price (same height and near-edge distance, other side); luck = their mean.
export function gradeWaves(target, grid, at, end) {
  const x = grid.filter((p) => p.t <= at).at(-1)?.px;
  if (x == null) return null;
  const [lo, hi] = target, after = grid.filter((p) => p.t > at && p.t <= end);
  const hit = +after.some((p) => p.px >= lo && p.px <= hi), mirror = +after.some((p) => p.px >= 2 * x - hi && p.px <= 2 * x - lo);
  return { hit, mirror, luck: (hit + mirror) / 2 };
}

// ---------- the aids' records ----------
// Graded the same way on the bundled history (research/aid_records.mjs) and on every window the engine watches
// (engine/main.js aidHalves), then pooled in engine/history.js.

// The reading at half-time (start + L/2) that the records grade: Waves' box, Project's cone and its past charts, on the
// 5 s grid with the cone's points 5 s apart. grid: gridOf points from 16 minutes before half-time on (Project's
// look-back); null without a grid price in the 5 s up to half-time.
export function halfTimeOf({ start, end, ptb, grid, sig, lib = null, width = null }) {
  const half = start + (end - start) / 2, a = grid.filter((p) => p.t <= half).at(-1);
  if (!a || a.t < half - 5) return null;
  const w = wavesAt(grid, { start, end, sig, now: half }), p = projectAt({ start, end, step: 5, grid, sig, now: half, lib, width });
  const c = pastCount(p, ptb);
  return { half, end, t0: a.t, px: a.px, box: w?.target ?? null, sb: p?.sb ?? null, width: p?.width ?? null, lines: c?.n === LINES ? c.up : null, above: +(a.px >= ptb) };
}

// Grades a half-time reading after the close. grid: gridOf points from h.t0 to the close. wave: [hit, luck] (gradeWaves)
// or null without a box; z: each later 5 s point's distance from BTC at half-time in cone units (σ$·√Δt), which size the
// cone; inside: the share of them within the width the cone was drawn at.
export function gradeHalf(h, grid) {
  const g = h.box ? gradeWaves(h.box, grid, h.half, h.end) : null, z = [];
  if (h.sb > 0) for (const p of grid) if (p.t > h.t0 && p.t <= h.end) z.push(Math.abs(p.px - h.px) / (h.sb * Math.sqrt(p.t - h.t0)));
  return { wave: g && [g.hit, g.luck], z, inside: z.length ? z.filter((v) => v <= h.width).length / z.length : null };
}
