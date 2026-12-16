// engine/history.js: the window history, the Reading's fit, the value-snipe replay and the base rates.
import assert from 'node:assert/strict';
import { mergeHistory, asFile, fitReading, readingChance, snipesOf, snipeFigures, baseRatesOf, linesOf } from '../engine/history.js';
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

// ---------- the fit: recovers a line that matters, leaves one that does not near 0, sits on the market with no data ----------
{
  const make = (k) => Array.from({ length: 4000 }, (_, i) => {
    const m = 0.2 + 0.6 * rnd(), v1 = 2 * rnd() - 1, p = 1 / (1 + Math.exp(-(Math.log(m / (1 - m)) + k * v1)));
    const bid = Math.round(m * 100) - 1;
    return { start: 1795000000 + i * 600, upWon: rnd() < p ? 1 : 0, ptb: 1, rows: [[bid, bid + 2, 0, 0, 0, Math.round(v1 * 1000), null]] };
  });
  const f1 = fitReading(make(1)), f0 = fitReading(make(0));
  near(f1.w[0], 1, 0.2, 'gap line weight'); assert.ok(Math.abs(f1.b) < 0.15, `bias ${f1.b}`);
  assert.deepEqual([f1.w[1], f1.w[2], f1.w[3]], [0, 0, 0]); // never recorded: weight 0
  assert.ok(Math.abs(f0.w[0]) < 0.15, `no effect ${f0.w[0]}`);
  assert.equal(f1.n, 4000); assert.equal(f1.days, 29); // 4,000 windows 10 minutes apart touch 29 UTC days assert.ok(f1.gain > 0);
  assert.equal(fitReading([]), null);
  // the chance: the market moved by the weighted lines; zero weights give the market back
  near(readingChance({ w: [0, 0, 0, 0], b: 0 }, 0.58, [0.9, 0.5, -0.2, 1]), 0.58);
  near(readingChance({ w: [1, 0, 0, 0], b: 0 }, 0.5, [0.5, 0, 0, 0]), 1 / (1 + Math.exp(-0.5)));
  assert.equal(readingChance({ w: [1, 0, 0, 0], b: 0 }, null, [0.5, 0, 0, 0]), null);
  assert.deepEqual(linesOf([50, 52, 10, 0, 0, 250, 5, -400, 600]), [0.25, -0.4, 0.6, 3 / 7]);
  assert.deepEqual(linesOf([50, 52, 10, 0, 0, null, null]), [0, 0, 0, 0]);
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

console.log('history tests passed');
