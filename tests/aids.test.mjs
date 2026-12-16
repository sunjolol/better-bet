// node extension/tests/aids.test.mjs  (Node 22+). The reading aids (engine/aids.js): grid, zigzag, Elliott count,
// target boxes, the projection (band, seeding, freeze), the Finish score and the grading the records use.
import './tz-et.mjs';
import assert from 'node:assert/strict';
import { Phi, zScore, effSeconds } from '../lib/math.js';
import {
  gridOf, minutePoints, sigUsd, zigzag, countWaves, fits, steadyCount, targetBox, wavesAt, walk, projectAt, freezeProject, finishScore,
  gradeWaves, gradeProject,
} from '../engine/aids.js';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
const pts = (pairs) => pairs.map(([t, px]) => ({ t, px }));

// 5 s grid: T ≡ 4 (mod 5), newest sample in (T − 5, T], nothing across a gap
const g = gridOf(pts([[100, 1], [102, 2], [104, 3], [105, 4], [118, 5], [121, 6]]), 100, 125);
assert.deepEqual(g, pts([[104, 3], [109, 4], [119, 5], [124, 6]])); // 114: the newest sample (105) is 9 s old

// minute points: what updateSigma used, one per minute over the hour, null where the minute has no sample
const hour = Array.from({ length: 721 }, (_, i) => ({ t: 1000 + 5 * i, px: 100 + i }));
const mp = minutePoints(hour, 1000 + 3600);
assert.equal(mp.length, 61); assert.equal(mp[0], 100); assert.equal(mp[60], 820);
const holed = minutePoints(hour.filter((s) => s.t < 1600 || s.t > 1700), 4600);
assert.deepEqual([holed[10], holed[11], holed[12]], [219, null, 244]); // 1660 has nothing in the 60 s before it
assert.deepEqual(minutePoints([], 5), []);
near(sigUsd(1e-4, 50000, null, 0), 5);
const vol = { weekday: Array(24).fill(2e-5), weekend: Array(24).fill(1e-5) };
near(sigUsd(null, 50000, vol, Date.UTC(2026, 11, 14, 12) / 1000), 1); // Monday
near(sigUsd(null, 50000, vol, Date.UTC(2026, 11, 13, 12) / 1000), 0.5); // Sunday

// zigzag: a pivot needs a reversal of h from the running extreme
const zz = zigzag(pts([[0, 100], [5, 103], [10, 110], [15, 104], [20, 102], [25, 108], [30, 115], [35, 109], [40, 112]]), 5);
assert.deepEqual(zz.pivots.map((p) => [p.t, p.px, p.kind]), [[0, 100, 'low'], [10, 110, 'high'], [20, 102, 'low'], [30, 115, 'high']]);
assert.deepEqual([zz.ext.px, zz.dir], [109, -1]);
assert.deepEqual(zigzag(pts([[0, 100], [5, 104], [10, 101]]), 5).pivots, []); // under h: nothing confirmed

// labelling: each rule rejects the bigger count, which falls back to a smaller one or to nothing
const cw = (prices, x) => countWaves(prices.map((px, t) => ({ t, px })), x);
const waveOf = (c) => (c ? [null, '1', '2', '3', '4', '5', 'A', 'B', 'C'][c.piv.length] : null);
assert.equal(waveOf(cw([0, 10, 5], 20)), '3');
assert.equal(cw([0, 10, -1], 20), null); // R1: wave 2 went past the start of wave 1
assert.equal(waveOf(cw([0, 10, 5, 20], 15)), '4');
assert.equal(waveOf(cw([0, 10, 5, 9], 0)), '3'); // R2: wave 3 stopped short of wave 1's end; only [10, 5, 9] counts
assert.equal(cw([0, 10, 5, 20], 9), null); // R3 on the leg in progress: wave 4 already inside wave 1's range
assert.equal(waveOf(cw([0, 10, 5, 20, 12], 30)), '5');
assert.equal(waveOf(cw([0, 10, 5, 20, 8], 30)), '3'); // R3: wave 4 overlapped wave 1
assert.equal(waveOf(cw([0, 10, 5, 20, 12, 30], 20)), 'A');
assert.equal(waveOf(cw([0, 10, 5, 12, 11, 30], 20)), '4'); // R4: wave 3 (7) shorter than waves 1 (10) and 5 (19)
assert.equal(waveOf(cw([0, 10, 5, 20, 12, 30, 20, 25], 10)), 'C');
assert.notEqual(waveOf(cw([0, 10, 5, 20, 12, 30, 20, 31], 10)), 'C'); // B went past the end of wave 5

// target box and invalidation for each row of the table (specs.md §1.3), up impulse unless noted
const box = (P, d = 1) => { const b = targetBox(P, d); return [b.wave, b.target.map((v) => Math.round(v * 1000) / 1000), b.invalid.px, b.invalid.dir]; };
assert.deepEqual(box([0, 10]), ['2', [2.41, 6.41], 0, 'below']); // 3.82…5 widened to $4
assert.deepEqual(box([0, 10, 5]), ['3', [21.18, 31.18], 0, 'below']);
assert.deepEqual(box([0, 10, 5, 50]), ['4', [32.81, 39.38], 10, 'below']);
assert.deepEqual(box([0, 10, 5, 12]), ['4', [10, 14], 10, 'below']); // clipped at P1, then $4 tall without crossing P1
assert.deepEqual(box([16, -22, -6, -71, -44], -1), ['5', [-97.766, -82], -44, 'above']); // the mock's moment
assert.deepEqual(box([0, 10, 5, 12, 11]), ['5', [16, 20], 11, 'below']); // |W3| 7 < |W1| 10: both edges capped at 7, widened to $4
assert.deepEqual(box([0, 10, 5, 20, 12, 30]), ['A', [11.46, 18.54], 30, 'above']);
assert.deepEqual(box([0, 10, 5, 20, 12, 30, 20]), ['B', [23.59, 27.59], 30, 'above']); // spine only
assert.deepEqual(box([0, 10, 5, 20, 12, 30, 20, 25]), ['C', [8.82, 15], 25, 'above']);
assert.equal(targetBox([0, 10, 5, 20, 12, 30, 20, 25, 10], 1), null);

// wavesAt on the mock's moment: a straight-line path through its pivots, wave 5 in progress (pivot times on the grid)
const START = 1797360300, PTB = 45182.4, SIG = 1.5; // 15m turns: max($5, σ$·√60) = $11.6
const KN = [[-181, 9], [-121, -3], [-61, 12], [-1, 1.5], [39, 16], [94, -22], [139, -6], [264, -71], [319, -44], [399, -57.4], [449, -40], [899, -60]];
const at = (s) => { for (let i = 1; i < KN.length; i++) if (s <= KN[i][0]) { const [a, va] = KN[i - 1], [b, vb] = KN[i]; return PTB + va + ((vb - va) * (s - a)) / (b - a); } };
const grid = Array.from({ length: (899 + 181) / 5 + 1 }, (_, i) => ({ t: START - 181 + 5 * i, px: at(-181 + 5 * i) }));
const w = wavesAt(grid, { start: START, end: START + 900, sig: SIG, now: START + 400 });
assert.deepEqual(w.pivots.map((p) => [p.t - START, p.label, p.kind, p.move, p.secs]),
  [[39, null, 'high', null, null], [94, '1', 'low', -38, 55], [139, '2', 'high', 16, 45], [264, '3', 'low', -65, 125], [319, '4', 'high', 27, 55]]);
assert.deepEqual([w.wave, w.target, w.invalid], ['5', [45084.63, 45100.4], { px: 45138.4, dir: 'above' }]);
assert.deepEqual(w.tip.waves, {
  1: 'Wave 1\nBTC fell $38 in under a minute, the first swing of the count.',
  2: 'Wave 2\nBTC rose $16 in under a minute, a bounce that took back 42% of wave 1.',
  3: 'Wave 3\nBTC fell $65 in about 2 minutes, the longest swing so far.',
  4: "Wave 4\nBTC rose $27 in under a minute, a bounce that stayed under wave 1's low.",
  5: 'Wave 5\nIn progress: BTC is $13 below where wave 4 ended.',
});
assert.equal(w.tip.target, 'Wave 5 target\nThe box Elliott wave rules give: $45,085–$45,100. The wave count is wrong if BTC rises above $45,138.');
for (const tip of [w.tip.target, ...Object.values(w.tip.waves)]) {
  assert.match(tip, /^[^\n]+\n[^\n]+$/); // "Heading\nBody"
  assert.doesNotMatch(tip, /green|red|blue|orange|amber|lilac|purple|yellow/i);
}
// "the longest swing so far" only for the leg longer than every confirmed leg, later ones included (wave 5 here)
const KN2 = [[-181, 30], [-56, 0], [-1, 20], [59, 10], [119, 50], [179, 35], [239, 85], [299, 65]];
const lin = (K, s) => { for (let i = 1; i < K.length; i++) if (s <= K[i][0]) { const [a, va] = K[i - 1], [b, vb] = K[i]; return PTB + va + ((vb - va) * (s - a)) / (b - a); } };
const w2 = wavesAt(Array.from({ length: 97 }, (_, i) => ({ t: START - 181 + 5 * i, px: lin(KN2, -181 + 5 * i) })), { start: START, end: START + 300, sig: 1, now: START + 299 });
assert.equal(w2.wave, 'A');
assert.equal(w2.tip.waves[3], 'Wave 3\nBTC rose $40 in about 1 minute, past the end of wave 1.');
assert.equal(w2.tip.waves[5], 'Wave 5\nBTC rose $50 in about 1 minute, the longest swing so far.');
assert.equal(wavesAt(grid, { start: START, end: START + 900, sig: SIG, now: START + 50 }), null); // one pivot counted: no count yet
assert.equal(wavesAt(grid, { start: START, end: START + 900, sig: null, now: START + 400 }), null);
// the turn scales with the window: σ$ 3 makes 15m turns $23.2, so the mock's $16 bounce is no turn and its count is gone
assert.equal(wavesAt(grid, { start: START, end: START + 900, sig: 3, now: START + 400 })?.wave ?? null, null);

// projection: band, spine, points
const base = { slug: 'cpc-btc-updown-15m-test', start: START, end: START + 900, step: 6, grid, sig: SIG };
const p1 = projectAt({ ...base, now: START + 400 });
assert.equal(p1.frozen, false); assert.equal(p1.at, START + 399); assert.equal(p1.t0, START + 399);
assert.ok(p1.center.length <= 150 && [p1.lo, p1.hi, ...p1.paths].every((s) => s.length === p1.center.length));
assert.equal(p1.paths.length, 8);
assert.deepEqual([p1.lo[0], p1.hi[0], p1.center[0]], [45125, 45125, 45125]); // zero width at the anchor, pinned to BTC
const N = 900 - 399, last = p1.center.length - 1;
near(p1.hi[last] - p1.lo[last], 2 * 1.2816 * SIG * Math.sqrt(N), 0.02);
assert.ok(p1.paths.every((pp) => pp.every((v, i) => v >= p1.lo[i] - 0.05 && v <= p1.hi[i] + 0.05))); // clipped to the band
// the spine cascades 5 → A → B → C from the box midpoints, then stays flat, squeezed into the 80% random-walk range from
// the anchor (sq): the highlighted path is pinned to it at the end
const sq = (raw, dt) => { const E = 1.2816 * SIG * Math.sqrt(dt); return 45125 + E * Math.tanh((raw - 45125) / E); };
let P = w.pivots.map((p) => p.px);
for (const n of [5, 6, 7, 8]) { const b = targetBox(P, -1); P.push((b.target[0] + b.target[1]) / 2); assert.equal(P.length, n + 1); }
near(p1.center[last], sq(P.at(-1), N), 0.01);
near((p1.lo[last] + p1.hi[last]) / 2, sq(P.at(-1), N), 0.01);
// the spine never leaves the range 8 in 10 random walks from the anchor reach
assert.ok(p1.lo.every((v, i) => !i || Math.abs((v + p1.hi[i]) / 2 - 45125) <= 1.2816 * SIG * Math.sqrt(Math.min(i * 6, N)) + 0.01));
// the band is ±1.2816·σ$·√Δt around the spine at every point, not only at the end
assert.ok(p1.lo.every((v, i) => Math.abs((p1.hi[i] - v) / 2 - 1.2816 * SIG * Math.sqrt(Math.min(i * 6, N))) <= 0.01));
// no kinks at the waypoints (plan §10, cosine easing): the knots of wave 5 and A sit at anchor + 10 s and + 80 s (D̄ = 70 s,
// the last pivot 80 s before the anchor); at 1 s steps the spine's second difference there is no bigger than inside the
// legs around it (a straight-line spine has 0 inside and a spike of $4.0 and $1.2 at those two knots)
const sm = projectAt({ ...base, step: 1, now: START + 400 }), mid = sm.lo.slice(0, 149).map((v, i) => (v + sm.hi[i]) / 2);
const d2 = (i) => Math.abs(mid[i + 1] - 2 * mid[i] + mid[i - 1]);
for (const [a, k, b] of [[0, 10, 80], [10, 80, 148]]) {
  const inside = Math.max(...Array.from({ length: b - a - 1 }, (_, j) => a + 1 + j).filter((i) => Math.abs(i - k) > 1).map(d2));
  assert.ok(d2(k) <= inside + 0.02, `knot at +${k}: ${d2(k)} vs ${inside}`);
}
near(mid[10], sq(targetBox(w.pivots.map((p) => p.px), -1).target.reduce((s, x) => s + x) / 2, 10), 0.01); // and it still heads for the box midpoint
// without a count the spine is flat at BTC now
const flat = projectAt({ ...base, grid: grid.map((q) => ({ t: q.t, px: PTB })), now: START + 400 });
near(flat.center.at(-1), PTB, 0.01); near((flat.lo.at(-1) + flat.hi.at(-1)) / 2, PTB, 0.01);

// band coverage: about 8 in 10 of 2000 seeded paths end inside ±1.2816·σ$·√Δt
let inside = 0;
for (let k = 0; k < 2000; k++) { const v = walk('coverage', k, 0, 450, SIG)[450]; if (Math.abs(v) <= 1.2816 * SIG * Math.sqrt(450)) inside++; }
assert.ok(Math.abs(inside / 2000 - 0.8) < 0.035, `coverage ${inside / 2000}`);

// seeding: same inputs give the same output; a later anchor shifts each path by a constant (no re-roll); another
// window draws other paths
assert.deepEqual(projectAt({ ...base, now: START + 400 }), p1);
for (const k of [0, 7, 39]) {
  const a = walk(base.slug, k, START + 399, START + 900, SIG), b = walk(base.slug, k, START + 404, START + 900, SIG);
  for (const i of [0, 1, 100, 496]) near(a[i + 5] - b[i], a[5], 1e-9);
}
assert.notDeepEqual(projectAt({ ...base, slug: 'cpc-btc-updown-15m-other', now: START + 400 }).paths, p1.paths);

// freeze: from half-time on the projection is the one anchored at half-time, and the kept one never changes
const ph = projectAt({ ...base, now: START + 450 });
assert.deepEqual([ph.frozen, ph.at], [true, START + 449]);
assert.deepEqual(projectAt({ ...base, now: START + 700 }), ph); // recomputed after a restart: the same half-time anchor
const kept = freezeProject(ph, PTB);
assert.deepEqual([kept.anchor, kept.pick, kept.at], [ph.center[0], ph.close >= PTB ? 'up' : 'down', START + 449]);
const moved = grid.map((q) => ({ t: q.t, px: q.px + 500 }));
assert.deepEqual(projectAt({ ...base, grid: moved, now: START + 800, frozen: kept }), ph);
assert.equal(freezeProject(ph, null).pick, null); // no price to beat yet: no pick
assert.equal(projectAt({ ...base, grid: moved, now: START + 400, frozen: kept }).frozen, false); // before half-time: live
assert.equal(projectAt({ ...base, now: START + 402, live: { t: START + 402, px: 45120 } }).center[0], 45120); // the live dot

// Finish score on known readings
const fin = { btc: 45125, ptb: 45182, sig: 3.67, tau: 500, walls: 1.1e6, btc120: 45111, projClose: 45103 };
const fs = finishScore(fin);
const v1 = 2 * Phi(zScore({ S: 45125, K: 45182, sigma: 3.67 / 45125, tau: 500 })) - 1;
const v = [v1, -0.55, 14 / (3.67 * Math.sqrt(120)), -22 / (3.67 * Math.sqrt(500))];
fs.v.forEach((x, i) => near(x, v[i], 1e-9));
assert.deepEqual([fs.side, fs.score], ['down', Math.round(50 + 50 * Math.abs(v.reduce((s, x) => s + x, 0) / 4))]);
assert.deepEqual(fs.rows, [
  ['Gap vs typical move', 'down', `BTC is $57 below the price to beat. A typical move in the time left is about $${Math.round(3.67 * Math.sqrt(effSeconds(500)))}.`],
  ['Walls in the way', 'down', '$1.1M of sell orders sit between BTC and the price to beat.'],
  ['Last 2 min', 'up', 'BTC moved $14 up in the last 2 minutes.'],
  ['Projected path', 'down', 'The projected path ends $22 below BTC now.'],
]);
const up = finishScore({ ...fin, btc: 45240, walls: null, btc120: 45240, projClose: 45300 });
assert.deepEqual([up.side, up.rows[1], up.rows[2][1], up.rows[2][2], up.rows[3][1]],
  ['up', ['Walls in the way', 'flat', 'The order book is not connected.'], 'flat', 'BTC is level with 2 minutes ago.', 'up']);
assert.equal(finishScore({ ...fin, walls: 0 }).rows[1][2], 'No big orders sit between BTC and the price to beat.');
assert.equal(finishScore({ ...fin, btc: 45182, walls: 0, btc120: 45182, projClose: 45182 }).score, 50); // all level
assert.equal(finishScore({ ...fin, walls: 999600 }).rows[1][2], '$1.0M of sell orders sit between BTC and the price to beat.');
assert.equal(finishScore({ ...fin, sig: null }), null); // no σ$: no score rather than a made-up one
assert.equal(finishScore({ ...fin, btc: NaN }), null);

// grading on tiny windows: box above the checkpoint price, mirror below
const tiny = pts([[4, 100], [9, 101], [14, 108], [19, 99]]);
assert.deepEqual(gradeWaves([105, 110], tiny, 9, 20), { hit: 1, mirror: 0, luck: 0.5 }); // mirror [92, 97] not reached
assert.deepEqual(gradeWaves([105, 110], tiny, 9, 15), { hit: 1, mirror: 0, luck: 0.5 });
assert.deepEqual(gradeWaves([90, 95], pts([[4, 100], [9, 100], [14, 106], [19, 100]]), 9, 20), { hit: 0, mirror: 1, luck: 0.5 });
assert.deepEqual(gradeWaves([110, 120], tiny, 9, 20), { hit: 0, mirror: 0, luck: 0 });
assert.equal(gradeWaves([105, 110], tiny, 14, 20).hit, 0); // only points after the checkpoint count
assert.deepEqual(gradeProject('up', 1, 0.62), { right: 1, market: 1 });
assert.deepEqual(gradeProject('down', 1, 0.5), { right: 0, market: 1 }); // a 50¢ mid counts as Up favored
assert.deepEqual(gradeProject('down', 0, 0.7), { right: 1, market: 0 });
assert.deepEqual(gradeProject('up', 0), { right: 0, market: null });

// steadyCount: on seeded random walks, update by update, a count keeps its first turn and its numbers while it still
// fits; its first turn moves only when the held count, with the turns since, no longer fits. The old rule (countWaves on
// the newest turns) would have moved it at some of those updates.
{
  let seed = 7, kept = 0, moved = 0;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  for (let w = 0; w < 40; w++) {
    let px = 100;
    const g = [];
    for (let t = 0; t < 600; t += 5) g.push({ t, px: (px += (rnd() - 0.5) * 10) }); // swings of about 2 turns a minute, where the two rules part
    let prev = null;
    for (let k = 2; k <= g.length; k++) {
      const s = g.slice(0, k), c = steadyCount(s, 5, 30), z = zigzag(s, 5), pv = z.pivots.filter((p) => p.t >= 30);
      if (c) assert.ok(fits(c.piv, z.ext.px));
      if (prev && c && c.piv[0].t === prev.piv[0].t) assert.deepEqual(c.piv.slice(0, prev.piv.length).map((p) => p.t), prev.piv.map((p) => p.t));
      if (prev && c?.piv[0].t !== prev.piv[0].t) { assert.ok(!fits(pv.slice(pv.findIndex((p) => p.t === prev.piv[0].t)), z.ext.px)); moved++; }
      if (c && countWaves(pv, z.ext.px)?.piv[0].t !== c.piv[0].t) kept++;
      prev = c;
    }
  }
  assert.ok(kept > 0 && moved > 0, `kept ${kept}, moved ${moved}`);
  // the same moment gives the same count whatever came before it (a restart, research)
  const g = Array.from({ length: 120 }, (_, i) => ({ t: i * 5, px: 100 + 12 * Math.sin(i / 5) + 4 * Math.sin(i * 1.7) }));
  assert.deepEqual(steadyCount(g, 5, 0), steadyCount(g.slice(), 5, 0));
}

console.log('aids ok');
