// engine/history.js: the window history, the Reading's fit, the value-snipe replay and the base rates.
import assert from 'node:assert/strict';
import { mergeHistory, asFile, fitReading, featuresOf, needleOf, worthOf, linePushes, lineLearned, recordAt, joinBets, betInputs, ratingModel, ratingOf, judgeOf, addRecords, snipesOf, snipeFigures, baseRatesOf, aidRecordsOf, coneWidthOf, conesOf, zKey, hourSigma, hoursOf, volByHourOf } from '../engine/history.js';
import { halfTimeOf, gradeHalf, gridOf, LINES } from '../engine/aids.js';
import { LIGHTS, lightCode, litIn } from '../lib/lights.js';
import { fee } from '../lib/math.js';

const near = (a, b, tol = 1e-9, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// ---------- lights code ----------
{
  const up = Object.fromEntries(LIGHTS.map((L) => [L.id, L.parts.map(() => 0)]));
  up.ichimoku = [1, 1, 1]; up.obv = [-1, -1, -1]; up.roc = [1, -1, 1]; up.macd = [1, null, 1];
  const c = lightCode(up);
  assert.equal(c, (1 << 0) | (1 << 11));
  assert.equal(lightCode(null), 0);
  // ichimoku (need 1) is lit for Up; obv (need 1) for Down; pull3 (need −1, pullback) is lit for Down when it points Up
  assert.ok(litIn(c, 0, 1) && !litIn(c, 0, -1) && litIn(c, 1, -1) && !litIn(c, 1, 1) && !litIn(c, 2, 1) && !litIn(c, 2, -1));
  const pull = LIGHTS.findIndex((L) => L.id === 'pull3');
  assert.ok(litIn(1 << pull, pull, -1) && !litIn(1 << pull, pull, 1));
}

// ---------- the needle: the charts' own chance; the worth: the market moved by what the lines have earned ----------
{
  const lg = (p) => Math.log(p / (1 - p)), sg = (x) => 1 / (1 + Math.exp(-x));
  // the gap line's chance decides; the market (random) says nothing; big bets (field 9) add k2 per unit
  const make = (k2) => Array.from({ length: 4000 }, (_, i) => {
    const m = 0.2 + 0.6 * rnd(), v1 = 1.8 * rnd() - 0.9, b = 2 * rnd() - 1, bid = Math.round(m * 100) - 1;
    const p = sg(lg((v1 + 1) / 2) + k2 * b);
    return { start: 1795000000 + i * 600, upWon: rnd() < p ? 1 : 0, ptb: 1, rows: [[bid, bid + 2, 0, 0, 0, Math.round(v1 * 1000), null, null, null, Math.round(b * 1000)]] };
  });
  const f = fitReading(make(1)), f0 = fitReading(make(0));
  near(f.w[0], 1, 0.2, 'gap weight'); near(f.w[1], 1, 0.25, 'big bets weight'); assert.ok(Math.abs(f.b) < 0.15, `bias ${f.b}`);
  assert.deepEqual(f.cols, ['gap', 'intl', 'intlDog', 'intlSkill', 'us', 'usDog', 'flow', 'past']);
  assert.deepEqual([f.w[2], f.w[3], f.w[4], f.w[5], f.w[6], f.w[7]], [0, 0, 0, 0, 0, 0]); // never recorded: weight 0
  assert.ok(Math.abs(f0.w[1]) < 0.15, `no effect ${f0.w[1]}`);
  assert.equal(f.n, 4000); assert.equal(f.days, 29); // 4,000 windows 10 minutes apart touch 29 UTC days
  assert.ok(f.shrink.gap >= 0 && f.shrink.intl >= 0 && Object.keys(f.shrink).length === 5);
  // the record: three buckets by how far the needle and the market were apart, every row counted once
  assert.deepEqual(f.record.map((r) => r.lo), [0, 0.05, 0.1]); assert.equal(f.record.reduce((n, r) => n + r.n, 0), 4000);
  const far = f.record[2]; assert.ok(far.n > 1000 && far.won > far.market + 0.05, 'where they disagree widely, the needle is closer to the result');
  assert.equal(fitReading([]), null);
  // a line seen on only 2 days, splitting those windows perfectly (buyers vs sellers, field 8, from a live session): not
  // judged yet, so weight 0, never a runaway one; the worth stays near the market (the 2026-12-16 "worth 100¢" bug)
  const base = make(1), few = base.slice(0, 40).map((w, i) => ({ ...w, start: 1797000000 + (i % 2) * 86400 + i * 900, rows: w.rows.map((r) => [...r.slice(0, 8), w.upWon ? 400 : -400]) }));
  const g = fitReading([...base.slice(40), ...few]);
  assert.equal(g.w[6], 0); assert.equal(g.shrink.flow, null); assert.equal(lineLearned(g, 2), false);
  near(worthOf(g, 0.5, featuresOf([0, 0, 0, 0, 0, 0, null, null, 900])), 0.5, 0.05);
  assert.equal(needleOf({ ...g, v: 1 }, [2, 0, 0, 0, 0, 0, 0, 0]), sg(2), 'a fit from before the fix is not used');
  // rows -> inputs: the gap line as log-odds (clamped), bets × 1/1000, flow, past charts as −1..1; never recorded = 0
  const x = featuresOf([50, 52, 10, 0, 0, 500, 5, 999, -400, 1200, -300, 50, 700, 100]);
  near(x[0], lg(0.75)); assert.deepEqual(x.slice(1), [1.2, -0.3, 0.05, 0.7, 0.1, -0.4, 3 / 7]);
  assert.deepEqual(featuresOf([50, 52, 10, 0, 0, null, null]), [0, 0, 0, 0, 0, 0, 0, 0]);
  near(featuresOf([0, 0, 0, 0, 0, 1000])[0], lg(0.9995)); // clamped to the stored resolution
  // the needle, its pushes, the worth; before the first fit (or an old-format fit) the gap line alone
  near(needleOf(f, x), sg(f.b + f.w.reduce((t, w, j) => t + w * x[j], 0)));
  const ps = linePushes(f, x); near(ps[0], f.w[0] * x[0]); near(ps[1], f.w[1] * 1.2 + f.w[2] * -0.3 + f.w[3] * 0.05 + f.w[4] * 0.7 + f.w[5] * 0.1);
  near(needleOf(null, x), 0.75); near(needleOf({ w: [1, 0, 0, 0], b: 0 }, x), 0.75); assert.deepEqual(linePushes(null, x).slice(1), [0, 0, 0]);
  assert.deepEqual([0, 1, 2, 3].map((l) => lineLearned(f, l)), [true, true, false, false]);
  assert.deepEqual([0, 1, 2, 3].map((l) => lineLearned(null, l)), [true, false, false, false]);
  near(worthOf(null, 0.58, x), 0.58); assert.equal(worthOf(f, null, x), null);
  near(worthOf({ ...f, worth: { a: [0, 0, 0, 0], b: 0 } }, 0.58, x), 0.58); // nothing earned: the market's odds
  near(worthOf({ ...f, worth: { a: [1, 0, 0, 0], b: 0 } }, 0.5, x), sg(ps[0]));
  assert.equal(recordAt(f, 0.7, 0.62), f.record[1]); assert.equal(recordAt(f, 0.5, 0.52), f.record[0]); assert.equal(recordAt(null, 0.5, 0.6), null);
}

// ---------- whales and the wallet records ----------
{
  // pieces of one order (a wallet, a side, a second) join at their average price; others stay apart
  const j = joinBets([{ t: 5, up: 1, q: 0.4, usd: 40, wallet: 'a' }, { t: 5, up: 1, q: 0.5, usd: 50, wallet: 'a' }, { t: 5, up: -1, q: 0.6, usd: 60, wallet: 'a' }, { t: 6, up: 1, q: 0.5, usd: 70, wallet: 'a' }, { t: 5, up: 1, q: 0.3, usd: 30 }, { t: 5, up: 1, q: 0.3, usd: 30 }]);
  assert.equal(j.length, 5); near(j[0].usd, 90); near(j[0].q, 90 / 200);
  // sizes of $200 or more count for Up and Down; underdog bets are $100 or more at 25¢ or less, whatever T is
  // the top bettors' input: their bets from the window's middle on (here 100), any size
  const bs = [{ t: 50, up: 1, q: 0.3, usd: 300, wallet: 'a' }, { t: 120, up: -1, q: 0.8, usd: 500, wallet: 'b' }, { t: 130, up: 1, q: 0.6, usd: 100, wallet: 'c' },
    { t: 150, up: 1, q: 0.25, usd: 100, wallet: 'a' }, { t: 60, up: -1, q: 0.2, usd: 150, wallet: 'd' }, { t: 70, up: -1, q: 0.2, usd: 99, wallet: 'e' }, { t: 80, up: 1, q: 0.26, usd: 400, wallet: 'f' }];
  const r = betInputs(bs, 200, (w) => ({ a: { r: 2, top: true }, b: { r: -1, top: false } })[w] ?? null, 100);
  assert.deepEqual([r.n, r.net, r.top], [3, 200, 100]);
  assert.deepEqual([r.up, r.down], [{ usd: 700, n: 2, accounts: 2, top: 1 }, { usd: 500, n: 1, accounts: 1, top: 0 }]);
  assert.deepEqual(r.dog, { up: { usd: 100, n: 1, accounts: 1, top: 1 }, down: { usd: 150, n: 1, accounts: 1, top: 0 } });
  assert.deepEqual(r.late, { up: { usd: 100, n: 1, accounts: 1, top: 1 }, down: { usd: 0, n: 0, accounts: 0, top: 0 } });
  near(r.cols[0], Math.log1p(1)); near(r.cols[1], -Math.log1p(0.5)); near(r.cols[2], Math.log1p(100 / 50));
  // Polymarket US: no wallets, so no accounts or top bettors
  assert.deepEqual(betInputs([{ up: 1, q: 0.1, usd: 250 }], 200).dog.up, { usd: 250, n: 1, accounts: 0, top: 0 });
  // top bettor: 25% or more made on $5,000 or more staked
  const Mt = { tau: 0.066, k: 40 }, rec = (S, P) => ({ n: 30, e: 1, v: 6, S, P });
  assert.deepEqual([judgeOf(rec(5000, 1250), Mt).top, judgeOf(rec(5000, 1249), Mt).top, judgeOf(rec(4999, 4000), Mt).top, judgeOf(undefined, Mt)], [true, false, false, { r: 0, top: false }]);
  assert.deepEqual(betInputs([], 200).cols, [0, 0, 0]);
  // records: one per wallet and side per window; won − price paid, and the luck spread q(1 − q)
  const recs = addRecords(new Map(), [{ up: 1, q: 0.4, usd: 40, wallet: 'a' }, { up: 1, q: 0.5, usd: 50, wallet: 'a' }, { up: -1, q: 0.3, usd: 30, wallet: 'b' }, { up: 1, q: 0.5, usd: 99 }], 1);
  const qa = 90 / 200; near(recs.get('a').e, 1 - qa); near(recs.get('a').v, qa * (1 - qa)); near(recs.get('b').e, -0.3); assert.equal(recs.size, 2);
  // and in dollars: a staked $90 for 200 shares that won ($110 profit); b lost its $30
  assert.deepEqual(['a', 'b'].map((w) => [recs.get(w).S, Math.round(recs.get(w).P)]), [[90, 110], [30, -30]]);
  // the rating model: no spread of skill beyond luck -> every rating 0; real spread -> shrunk ratings in its units
  const luckOnly = Array.from({ length: 400 }, (_, i) => { let e = 0; for (let k = 0; k < 20; k++) e += (rnd() < 0.5) - 0.5; return { n: 20, e, v: 5 }; });
  const M0 = ratingModel(luckOnly); assert.ok(M0.tau < 0.06, `luck alone ${M0.tau}`); // vs 0.11, the luck spread of 20 even bets
  assert.ok(luckOnly.every((r) => Math.abs(ratingOf(r, M0) * M0.tau) < 0.05), 'lucky streaks are pulled near 0');
  const skilled = Array.from({ length: 400 }, (_, i) => { const s = i % 2 ? 0.15 : -0.15; let e = 0; for (let k = 0; k < 40; k++) e += (rnd() < 0.5 + s) - 0.5; return { n: 40, e, v: 10 }; });
  const M = ratingModel(skilled); near(M.tau, 0.15, 0.03, 'skill spread');
  assert.ok(ratingOf({ n: 40, e: 6, v: 10 }, M) > 0.5 && ratingOf({ n: 2, e: 0.3, v: 0.5 }, M) < ratingOf({ n: 40, e: 6, v: 10 }, M)); // fewer bets, pulled harder to 0
  assert.equal(ratingOf(undefined, M), 0); assert.equal(ratingOf({ n: 40, e: 6, v: 10 }, { k: null, tau: 0 }), 0);
  assert.deepEqual(ratingModel([{ n: 3, e: 1, v: 0.7 }]), { k: null, tau: 0, wallets: 1 });
}

// ---------- the value snipe over the history ----------
{
  const row = (bid, ask, gap, stale = 0, lights = 0) => [bid, ask, gap, stale, lights, 0, null];
  const rows = Array(14).fill(null);
  rows[0] = row(50, 52, 20); // 14 min left, favorite 51%: below the odds line
  rows[1] = row(69, 71, 400); // 13 left, 70%, but BTC $400 away
  rows[2] = row(69, 71, 20, 1); // a frozen print: never an entry
  rows[3] = row(69, 71, -20, 0, 1 << 10); // 11 left, Up 70%, BTC $20 below: the snipe; ichimoku lit for Down
  rows[4] = row(80, 82, 5);
  const w = { start: 1795000200, upWon: 0, ptb: 90000, rows };
  const R = { minMins: 9, maxGap: 150, minOdds: 67 };
  const [s] = snipesOf([w], R, 0.11);
  assert.equal(s.sideUp, -1); assert.equal(s.lights, 1 << 10);
  near(s.net, 100 - 31 - 100 * fee(0.31, 0.11)); // Down's ask is 100 − Up's bid; Down won
  assert.equal(snipesOf([w], { ...R, minMins: 11 }, 0.11).length, 0); // 11 left is not more than 11
  assert.equal(snipesOf([{ ...w, upWon: null }], R, 0.11).length, 0); // no result yet
  const lost = snipesOf([{ ...w, upWon: 1 }], R, 0.11)[0];
  near(lost.net, -31 - 100 * fee(0.31, 0.11));
  const F = snipeFigures([w, { ...w, start: w.start + 900, upWon: 1 }], R, 0.11);
  assert.equal(F.all.n, 2); near(F.all.mean, (s.net + lost.net) / 2);
  assert.equal(F.lights.ichimoku.n, 2); assert.equal(F.lights.obv.n, 0); assert.equal(F.lights.obv.mean, null);
  near(F.all.half, (1.645 * Math.abs(s.net - lost.net) / Math.SQRT2) / Math.SQRT2, 1e-9, 'range'); // sd of two values over √2
}

// ---------- base rates: each row, each side, bought at the ask and held, and how high the side's bid went later ----------
{
  const w = { start: 1795000200, upWon: 1, ptb: 1, rows: [[30, 32, 0, 0, 0, 0, null], [44, 46, 0, 0, 0, 0, null], null, ...Array(11).fill(null)] };
  const R = baseRatesOf({ '15m': { windows: [w], live: 0, from: 'a', to: 'b' }, '5m': { windows: [] } }, 0.11);
  assert.equal(R['15m'].windows, 1); assert.equal(R['5m'].cells.length, 0);
  const up14 = R['15m'].cells.find((c) => c.minLeft === 14 && c.askLo === 0.3);
  assert.deepEqual([up14.n, up14.win], [1, 1]); near(up14.evHold, Math.round((1 - 0.32 - fee(0.32, 0.11)) * 1e4) / 1e4);
  assert.equal(up14.touchFloor['0.40'], 1); assert.equal(up14.touchFloor['0.45'], 0); // Up's bid later reached 44¢, not 45¢
  const dn14 = R['15m'].cells.find((c) => c.minLeft === 14 && c.askLo === 0.7); // Down's ask: 100 − 30
  assert.deepEqual([dn14.n, dn14.win], [1, 0]);
}

// ---------- merge: a watched window replaces the bundled one, one with no result waits ----------
{
  const file = { generated: 'x', '15m': { L: 900, n: 2, from: 'f', to: 't', w: [[100, 1, 5, [[1, 2, 0, 0, 0, 0, null]]], [1000, 0, 6, [null]]] }, '5m': { L: 300, n: 0, w: [] } };
  const live = [{ hz: '15m', start: 1000, upWon: 1, ptb: 6, rows: [[3, 4, 0, 0, 0, 0, null, 10, 20]] }, { hz: '15m', start: 2000, upWon: null, ptb: 7, rows: [[3, 4]] }, { hz: '5m', start: 50, upWon: 0, ptb: 1, rows: [null] }];
  const H = mergeHistory(file, live);
  assert.deepEqual(H['15m'].windows.map((w) => [w.start, w.upWon]), [[100, 1], [1000, 1]]);
  assert.equal(H['15m'].live, 1); assert.equal(H['5m'].windows.length, 0); // a window with no rows adds nothing
  const A = asFile(file, live);
  assert.deepEqual(A['15m'].w[1], [1000, 1, 6, [[3, 4, 0, 0, 0, 0, null, 10, 20]]]); assert.equal(A['15m'].n, 2); assert.equal(A.generated, 'x');
}


// ---------- the aids' records: the shipped ones pooled with graded watched windows ----------
{
  const file = { waves: { '15m': { n: 10, hit: 0.5, luck: 0.4, from: '2026-10-13', to: '2026-12-12' } },
    project: { '15m': { n: 10, inside: 0.8, picks: 10, right: 0.7, side: 0.6, from: '2026-10-13', to: '2026-12-12' } } };
  const day = Date.UTC(2026, 11, 20) / 1000, up = Math.ceil(LINES / 2), down = Math.floor(LINES / 2);
  const live = [
    { hz: '15m', start: day, upWon: 1, aid: { wave: [1, 0.5], inside: 0.9, z: [50, 150], lines: up, above: 1 } }, // majority right, side right
    { hz: '15m', start: day + 900, upWon: 0, aid: { wave: null, inside: 0.6, z: [90], lines: up, above: 0 } }, // majority wrong, side right
    { hz: '15m', start: day + 1800, upWon: null, aid: { wave: [1, 1], inside: 1, z: [10], lines: down, above: 1 } }, // no result: left out
    { hz: '5m', start: day, upWon: 1, aid: { wave: [0, 0], inside: 0.5, z: [], lines: null, above: 1 } },
  ];
  const R = aidRecordsOf(file, live);
  assert.deepEqual(R.waves['15m'], { n: 11, hit: Math.round(6 / 11 * 1e4) / 1e4, luck: Math.round((4 + 0.5) / 11 * 1e4) / 1e4, from: '2026-10-13', to: '2026-12-20' });
  assert.deepEqual(R.project['15m'], { n: 12, inside: Math.round((8 + 0.9 + 0.6) / 12 * 1e4) / 1e4, picks: 12, right: Math.round(8 / 12 * 1e4) / 1e4,
    side: Math.round(8 / 12 * 1e4) / 1e4, from: '2026-10-13', to: '2026-12-20' });
  // no shipped 5m record: the watched window alone; a wave with no box adds nothing, picks need the past-chart lines
  assert.deepEqual(R.waves['5m'], { n: 1, hit: 0, luck: 0, from: '2026-12-20', to: '2026-12-20' });
  assert.deepEqual(R.project['5m'], { n: 1, inside: 0.5, picks: 0, right: null, side: null, from: '2026-12-20', to: '2026-12-20' });
  assert.deepEqual(aidRecordsOf(null, []), { waves: { '15m': null, '5m': null }, project: { '15m': null, '5m': null } });
}

// ---------- the cone's width: the multiple holding 80% of every point so far ----------
{
  assert.equal(zKey(1.2), 120); assert.equal(zKey(1.2001), 121); assert.equal(zKey(0), 0);
  const counts = Array(401).fill(0); counts[100] = 80; counts[200] = 20; // 80% at or under 1.00
  assert.equal(coneWidthOf(counts), 1);
  assert.equal(coneWidthOf(counts, Array(100).fill(300)), 3); // 100 more points at 3.00: 80% now needs 3.00 (160 of 200)
  assert.equal(coneWidthOf(counts, Array(1000).fill(999)), 4); // far points land in the last slot
  assert.equal(coneWidthOf(null, []), null);
  const file = { cone: { '15m': { counts }, '5m': { counts } } };
  assert.deepEqual(conesOf(file, [{ hz: '5m', upWon: 1, aid: { z: Array(100).fill(300) } }, { hz: '5m', upWon: null, aid: { z: Array(900).fill(300) } }]), { '15m': 1, '5m': 3 });
}

// ---------- typical move by hour: each hour's σ from its minute returns, then the median per hour of the day ----------
{
  const h0 = Date.UTC(2026, 11, 14, 0) / 1000, T0 = h0 - 3600 + 4; // Monday 00:00 UTC, the grid from an hour before
  const G = new Float32Array(3 * 720 + 1).fill(NaN);
  for (let i = 0; i < G.length; i++) G[i] = 100 * Math.exp(0.001 * Math.sin(i)); // a wiggle, so σ > 0
  const r = [];
  for (let k = 0; k < 60; k++) { const t = h0 - 56 + 60 * k; r.push(Math.log(G[(t + 60 - T0) / 5] / G[(t - T0) / 5])); }
  const m = r.reduce((a, b) => a + b, 0) / 60, want = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / 60 / 60);
  near(hourSigma(T0, G, h0), want, 1e-12, 'hour sigma');
  const H = new Float32Array(G); for (let k = 0; k < 16; k++) H[(h0 + 4 + 60 * k - T0) / 5] = NaN; // 16 minutes gone: under 45 returns
  assert.equal(hourSigma(T0, H, h0), null);
  const hs = hoursOf(T0, G);
  assert.ok(hs.has(h0) && hs.has(h0 + 3600) && !hs.has(h0 - 3600)); // the first hour lacks the minute before it
  const fall = { weekday: Array(24).fill(1), weekend: Array(24).fill(2) };
  const v = volByHourOf(new Map([[h0, 3e-5], [h0 + 86400, 5e-5], [h0 + 2 * 86400, 4e-5], [h0 + 5 * 86400, 9e-5]]), fall);
  assert.equal(v.weekday[0], 4e-5); // Mon, Tue, Wed at 00:00: the median
  assert.equal(v.weekend[0], 9e-5); // Saturday
  assert.equal(v.weekday[1], 1); assert.equal(v.weekend[5], 2); // no hour seen: the shipped figure
  assert.equal(volByHourOf(new Map([[h0, 2e-5], [h0 + 86400, 4e-5]])).weekday[0], 3e-5); // an even count: the middle two
}

// ---------- the half-time reading and its grade ----------
{
  const start = 1797000000 - (1797000000 % 900), end = start + 900, half = start + 450, s = [];
  for (let t = half - 1200; t <= end + 5; t++) s.push({ t, px: 90000 + (t > half ? 30 : 0) + 3 * Math.sin(t / 40) });
  const grid = gridOf(s, half - 960, end), sig = 1;
  const h = halfTimeOf({ start, end, ptb: 89990, grid, sig, width: 1.2 });
  assert.equal(h.half, half); assert.equal(h.end, end); assert.ok(h.t0 <= half && h.t0 > half - 5);
  assert.equal(h.width, 1.2); assert.ok(h.sb > 0); assert.equal(h.above, 1); assert.equal(h.lines, null); // no library: no lines
  const g = gradeHalf(h, gridOf(s, h.t0, end));
  assert.equal(g.z.length, grid.filter((p) => p.t > h.t0 && p.t <= end).length);
  assert.equal(g.inside, g.z.filter((z) => z <= 1.2).length / g.z.length);
  near(g.z[0], Math.abs(grid.find((p) => p.t > h.t0).px - h.px) / (h.sb * Math.sqrt(5)), 1e-9, 'first z');
  assert.equal(halfTimeOf({ start, end, ptb: 1, grid: grid.filter((p) => p.t < half - 10), sig, width: 1.2 }), null); // no price at half-time
}

console.log('history tests passed');

