// node extension/tests/aids.test.mjs  (Node 22+). The reading aids (engine/aids.js): grid, zigzag, Elliott count,
// target boxes, Project (the cone and the past-chart lines), the Finish score and the grading the records use.
import './tz-et.mjs';
import assert from 'node:assert/strict';
import { Phi, zScore, effSeconds, sigmaFrom } from '../lib/math.js';
import {
  gridOf, minutePoints, sigUsd, zigzag, countWaves, fits, steadyCount, targetBox, wavesAt, projectAt, pastLibrary, matches, pastCount,
  finishScore, gradeWaves,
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

// Project's cone: centered on BTC at the anchor, ±1.21·σ$·√Δt in 15m (σ$ the hour's alone: this grid has no 15 min before
// the match minute), with no lines without a library
const base = { start: START, end: START + 900, step: 6, grid, sig: SIG };
const p1 = projectAt({ ...base, now: START + 400 }), N = 900 - 399;
assert.equal(p1.t0, START + 399);
assert.ok(p1.center.length <= 150 && [p1.lo, p1.hi].every((s) => s.length === p1.center.length));
assert.ok(p1.center.every((v) => v === 45125)); // BTC at the anchor, all the way
assert.deepEqual([p1.lo[0], p1.hi[0], p1.paths], [45125, 45125, []]); // zero width at the anchor; no library, no lines
assert.ok(p1.hi.every((v, i) => Math.abs(v - 45125 - 1.21 * SIG * Math.sqrt(Math.min(i * 6, N))) <= 0.01));
assert.ok(p1.lo.every((v, i) => Math.abs(45125 - v - (p1.hi[i] - 45125)) <= 0.011));
near(projectAt({ ...base, end: START + 300, step: 2, now: START + 100 }).hi.at(-1) - at(99), 1.11 * SIG * Math.sqrt(201), 0.01); // 5m: its own multiple
assert.equal(projectAt({ ...base, now: START + 402, live: { t: START + 402, px: 45120 } }).center[0], 45120); // the live dot
assert.equal(projectAt({ ...base, sig: null, now: START + 400 }), null);
// the blend: with the 15 min before the match minute in the grid, its swing counts half (σ$² averaged with the hour's).
// BTC steps $30 every 30 s there, far wilder than the hour's σ$
const zig = Array.from({ length: 400 }, (_, i) => ({ t: START - 1496 + 5 * i, px: 45000 + (Math.floor(i / 6) % 2) * 30 }));
const zpx = new Map(zig.map((q) => [q.t, q.px])), M0 = START + 484; // the newest whole minute (≡ 4 mod 60) of the grid
const s15 = sigmaFrom(Array.from({ length: 31 }, (_, j) => zpx.get(M0 - 900 + 30 * j)), 30) * zig.at(-1).px;
assert.ok(s15 > 2 * SIG);
near(projectAt({ ...base, grid: zig, now: START + 499 }).hi.at(-1) - zig.at(-1).px, 1.21 * Math.sqrt((SIG ** 2 + s15 ** 2) / 2) * Math.sqrt(401), 0.01);

// past charts: a seeded 3-day walk as the library (5 s points, ending a day before START)
let sd = 11;
const rn = () => ((sd = (sd * 48271) % 2147483647) / 2147483647 - 0.5);
const LT0 = START - 4 * 86400 - 1, G = new Float32Array(3 * 17280);
for (let k = 0, v = 45000; k < G.length; k++) G[k] = v += 3 * rn();
const lib = pastLibrary(LT0, G), cs = lib.at.length >> 1, is = lib.at[cs];
assert.ok(lib.at.every((i, c) => !c || i - lib.at[c - 1] >= 12) && lib.sg.every((v) => v > 0)); // minutes apart, each with its σ$
// matches: the moment whose half-window before it is the query leads; one per 15 min episode; all finished before M
const q = Array.from({ length: 15 }, (_, j) => (G[is - 6 * (j + 1)] - G[is]) / (lib.sg[cs] * Math.sqrt(450)));
const late = LT0 + 5 * (is + 196) + 3000, ms = matches(lib, q, late, 30, 900);
assert.equal(ms.length, 7); assert.equal(ms[0], cs);
assert.ok(ms.every((c, k) => ms.every((d, j) => j === k || Math.abs(lib.at[c] - lib.at[d]) >= 180)), 'one per episode');
assert.ok(ms.every((c) => LT0 + 5 * (lib.at[c] + 196) <= late), 'no look-ahead');
assert.ok(matches(lib, q, LT0 + 5 * (is + 195), 30, 900).every((c) => lib.at[c] < is), 'the moment itself has not finished yet');
// a chart repeating that moment's moves ×2 (σ$ ×2): its first line carries on as the library did, scaled ×2, from the anchor;
// 10 s later, inside the same minute, the same past chart carries on from 2 points further
const qg = Array.from({ length: 202 }, (_, k) => { const t = START + 364 - 960 + 5 * k; return { t, px: 45125 + 2 * (G[is + (t - START - 364) / 5] - G[is]) }; });
const pq = projectAt({ ...base, grid: qg, sig: 2 * lib.sg[cs], now: START + 400, lib });
const gAt = (k) => 45125 + 2 * (G[is + k] - G[is]);
assert.equal(pq.paths.length, 7); assert.equal(pq.paths[0].length, pq.center.length);
for (const k of [0, 5, 10, 50, 80]) near(pq.paths[0][k], gAt(7 + (k * 6) / 5), 0.06);
near(pq.paths[0].at(-1), gAt(107) + 2 * 0.2 * (G[is + 108] - G[is + 107]), 0.06); // the close, 501 s on: between two 5 s points
const pq2 = projectAt({ ...base, grid: qg, sig: 2 * lib.sg[cs], now: START + 410, lib });
for (const k of [0, 5, 10]) near(pq2.paths[0][k], gAt(9 + (k * 6) / 5), 0.06);
assert.ok(pq.paths.every((l) => Math.abs(l[0] - pq.center[0]) <= 0.05)); // every line starts at the anchor (lines keep 1 decimal)
// settle: each line's average over the final 60 s, from its points at end − 60 on (step 6: 444 to 498 s and the close at 500)
const tailJ = pq.center.flatMap((_, j) => (j === pq.center.length - 1 || j * 6 >= 440 ? [j] : []));
assert.equal(pq.settle.length, 7); assert.equal(tailJ.length, 11);
near(pq.settle[0], tailJ.reduce((s, j) => s + pq.paths[0][j], 0) / tailJ.length, 0.06);
// pastCount: lines that settle at or above the price to beat; in the final minute the printed part counts at lockedAvg
assert.deepEqual(pastCount({ t0: 0, end: 600, paths: [[1], [1], [1]], settle: [5, 3, 4] }, 4), { up: 2, n: 3 });
assert.deepEqual(pastCount({ t0: 570, end: 600, paths: [[1], [1]], settle: [7, 5] }, 4, 2), { up: 1, n: 2 }); // (30·2 + 30·7)/60 = 4.5, (30·2 + 30·5)/60 = 3.5
assert.deepEqual(pastCount({ t0: 570, end: 600, paths: [[1]], settle: [5] }, 4), { up: 1, n: 1 }); // no locked average yet: the line alone
assert.deepEqual([pastCount({ paths: [] }, 4), pastCount(null, 4), pastCount({ paths: [[1, 5]], settle: [5] }, null)], [null, null, null]);

// The Reading's lines on known readings
// a site's bets: each side [dollars, bets, accounts, top bettors]
const side = ([usd, n, accounts, top] = [0, 0, 0, 0]) => ({ usd, n, accounts, top });
const bet = (up, down, dogUp, dogDown, lateUp, lateDown) => ({ n: side(up).n + side(down).n, net: side(up).usd - side(down).usd, up: side(up), down: side(down), dog: { up: side(dogUp), down: side(dogDown) }, late: { up: side(lateUp), down: side(lateDown) }, cols: [0, 0, 0] });
const fin = { btc: 45125, ptb: 45182, sig: 3.67, tau: 500, bets: { T: 200, span: 'so far in this window', intl: bet([1273, 3, 3, 1], [2513, 3, 2, 0], [100, 1, 1, 1]), us: null }, flow: { buy: 1.3e6, sell: 0.9e6, secs: 119 }, past: { up: 2, n: 8 } };
const fs = finishScore(fin);
const v1 = 2 * Phi(zScore({ S: 45125, K: 45182, sigma: 3.67 / 45125, tau: 500 })) - 1;
const v = [v1, -1, 0.4 / 2.2, -0.5];
fs.v.forEach((x, i) => near(x, v[i], 1e-9));
assert.deepEqual(fs.rows, [
  ['Gap vs typical move', 'down', `BTC is $57 below the price to beat. A typical move in the time left is about $${Math.round(3.67 * Math.sqrt(effSeconds(500)))}.`, null],
  ['Whales', 'down', 'polymarket.com, so far in this window\nUp: $1,273 (3 accounts, 1 top bettor)\nDown: $2,513 (2 accounts, 0 top bettors)\nUnderdog Up: $100 (1 account, 1 top bettor)\nTop bettors, second half: none\n\nUp and Down count bets of $200 or more. Underdog bets are $100 or more at 25¢ or less. Top bettors have made 25% or more on $5,000 or more staked.', 'Down $1,240'],
  ['Buyers vs sellers', 'up', '59% of the $2.2M of BTC traded in the last 2 minutes was bought at the asking price, so buyers are pushing.', null],
  ['Past charts', 'down', '6 of 8 similar past charts finished Down.', null],
]);
const up = finishScore({ ...fin, btc: 45240, bets: null, flow: null, past: { up: 7, n: 8 } });
assert.deepEqual([up.rows[1], up.rows[2][1], up.rows[2][2], up.rows[3][1]],
  [['Whales', 'flat', 'The whale feed is not connected.', null], 'flat', 'The trade feed is not connected.', 'up']);
assert.deepEqual(finishScore({ ...fin, bets: { T: 500, intl: bet(), us: null } }).rows[1].slice(1), ['flat', 'polymarket.com, so far\nUp: none\nDown: none\nUnderdog: none\nTop bettors, second half: none\n\nUp and Down count bets of $500 or more. Underdog bets are $100 or more at 25¢ or less. Top bettors have made 25% or more on $5,000 or more staked.', null]);
// both sites, Polymarket US (no wallets, so bets counted) since its deck opened; the net is the two sites together
assert.deepEqual(finishScore({ ...fin, bets: { T: 200, span: 'in the last 3 minutes', usSpan: 'since the deck opened', intl: bet([250, 1, 1, 0]), us: bet(undefined, [400, 2, 0, 0], undefined, [150, 1, 0, 0]) } }).rows[1].slice(1),
  ['down', 'polymarket.com, in the last 3 minutes\nUp: $250 (1 account, 0 top bettors)\nDown: none\nUnderdog: none\nTop bettors, second half: none\n\nPolymarket US, since the deck opened\nUp: none\nDown: $400 (2 bets)\nUnderdog Down: $150 (1 bet)\n\nUp and Down count bets of $200 or more. Underdog bets are $100 or more at 25¢ or less. Top bettors have made 25% or more on $5,000 or more staked.', 'Down $150']);
// the top bettors' second-half bets get their own lines, per side
assert.match(finishScore({ ...fin, bets: { T: 200, intl: bet(undefined, undefined, undefined, undefined, [340, 1, 1, 1], [120, 2, 1, 1]), us: null } }).rows[1][2],
  /\nTop bettors, second half, Up: \$340 \(1 account\)\nTop bettors, second half, Down: \$120 \(1 account\)\n\n/);
// the needle counting bigger bets than the tip lists says so
assert.match(finishScore({ ...fin, bets: { T: 200, moveT: 1000, intl: bet(), us: null } }).rows[1][2], /\nThe needle counts Up and Down bets of \$1,000 or more, the size that helped it call past windows, and all underdog bets\.$/);
assert.equal(finishScore({ ...fin, bets: { T: 200, span: 'so far in this window', intl: null, us: bet() } }).rows[1][2], 'polymarket.com: not connected\n\nPolymarket US, so far in this window\nUp: none\nDown: none\nUnderdog: none\n\nUp and Down count bets of $200 or more. Underdog bets are $100 or more at 25¢ or less. Top bettors have made 25% or more on $5,000 or more staked.');
assert.deepEqual(finishScore({ ...fin, past: { up: 4, n: 8 } }).rows[3], ['Past charts', 'flat', 'Similar past charts split 4 and 4.', null]);
assert.deepEqual(finishScore({ ...fin, past: { up: 5, n: 8 } }).rows[3], ['Past charts', 'up', '5 of 8 similar past charts finished Up.', null]);
assert.deepEqual(finishScore({ ...fin, past: null }).rows[3], ['Past charts', 'flat', 'No past charts yet.', null]);
// buyers vs sellers: sellers ahead over a short span; a long span in minutes; a 55/45 split or closer is even; level under a minute
const row3 = (flow) => { const f = finishScore({ ...fin, flow }); return [...f.rows[2].slice(1, 3), f.v[2]]; };
assert.deepEqual(row3({ buy: 2e5, sell: 6e5, secs: 62 }), ['down', '75% of the $800K of BTC traded in the last 60 seconds was sold at the bid, so sellers are pushing.', -0.5]);
assert.deepEqual(row3({ buy: 1.05e6, sell: 0.95e6, secs: 120 }).slice(0, 2), ['flat', 'Buying and selling are about even: $2.0M of BTC traded in the last 2 minutes.']);
assert.deepEqual(row3({ buy: 9e5, sell: 1e5, secs: 55 }), ['flat', 'Counting buyers and sellers: it needs a minute of trades after the deck opens.', 0]);
assert.equal(row3({ buy: 5.3e6, sell: 4.1e6, secs: 478 })[1], '56% of the $9.4M of BTC traded in the last 8 minutes was bought at the asking price, so buyers are pushing.');
assert.deepEqual(row3({ buy: 0, sell: 0, secs: 120 }), ['flat', 'No BTC traded in the last 2 minutes.', 0]);
assert.equal(finishScore({ ...fin, sig: null }), null); // no σ$: no score rather than a made-up one
assert.equal(finishScore({ ...fin, btc: NaN }), null);

// grading on tiny windows: box above the checkpoint price, mirror below
const tiny = pts([[4, 100], [9, 101], [14, 108], [19, 99]]);
assert.deepEqual(gradeWaves([105, 110], tiny, 9, 20), { hit: 1, mirror: 0, luck: 0.5 }); // mirror [92, 97] not reached
assert.deepEqual(gradeWaves([105, 110], tiny, 9, 15), { hit: 1, mirror: 0, luck: 0.5 });
assert.deepEqual(gradeWaves([90, 95], pts([[4, 100], [9, 100], [14, 106], [19, 100]]), 9, 20), { hit: 0, mirror: 1, luck: 0.5 });
assert.deepEqual(gradeWaves([110, 120], tiny, 9, 20), { hit: 0, mirror: 0, luck: 0 });
assert.equal(gradeWaves([105, 110], tiny, 14, 20).hit, 0); // only points after the checkpoint count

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
