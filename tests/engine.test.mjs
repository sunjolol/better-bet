// node extension/tests/engine.test.mjs  (Node 22+; no dependencies). E2 engine logic: position, stats, base rates,
// guardrails, state building, alerts. Synthetic bets and models only; the real-history block runs when the local
// fixture exists and asserts aggregates only.
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBets, normalizeActivities } from '../lib/journal.js';
import { parseMarket, slugOf, LEN } from '../lib/markets.js';
import { fee } from '../lib/math.js';
import { withDefaults, setValueRule } from '../lib/settings.js';
import * as S from '../engine/stats.js';
import * as P from '../engine/position.js';
import { lookup, grid } from '../engine/baserates.js';
import * as G from '../engine/guardrails.js';
import * as A from '../engine/alerts.js';
import * as ST from '../engine/state.js';

const { fmt } = globalThis;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const rates = JSON.parse(fs.readFileSync(path.join(HERE, '../data/base-rates.json'), 'utf8'));
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b} (±${tol})`);
const TH = 0.0695;
const M0 = parseMarket('cpc-btc-updown-5m-2026-12-12-2210z'); // 5:10 PM ET, the canonical window
const S0 = M0.start - 3600; // 4:10 PM ET, start of the synthetic sessions
const LIMITS = { lossLimit: 15, feeBudget: 6, stopAfterLosses: 4, revengeSecs: 90, realityCheckMins: 60 };

// ---------- builders ----------
let seq = 0;
// One market's fills. Prices are in the side's own terms; exit = sell price; won = held to the close and won/lost.
function trade({ start, side = 'up', entry = 0.5, qty = 10, at = 10, exit = null, exitAt = 100, won = null, fee: f = 0, horizon = '5m', slug }) {
  slug ??= slugOf('btc', horizon, start);
  const up = side === 'up', px = (p) => (up ? p : 1 - p), L = up ? 'LONG' : 'SHORT';
  const fills = [{ id: `f${++seq}`, slug, ts: (start + at) * 1000, intent: `ORDER_INTENT_BUY_${L}`, px: px(entry), qty, fee: f, taker: 1 }];
  if (exit != null) fills.push({ id: `f${++seq}`, slug, ts: (start + exitAt) * 1000, intent: `ORDER_INTENT_SELL_${L}`, px: px(exit), qty, fee: f, taker: 1 });
  const resolutions = won == null ? [] : [{ slug, upWon: up === won ? 1 : 0, ts: (start + LEN[horizon]) * 1000, realized: null }];
  return { fills, resolutions };
}
const betsOf = (trades, limits = LIMITS) => S.tagBets(buildBets(trades.flatMap((t) => t.fills), trades.flatMap((t) => t.resolutions)), limits);
const loss = (i, x = {}) => trade({ start: S0 + i * 300, entry: 0.5, exit: 0.4, ...x }); // sold, −$1
const win = (i, x = {}) => trade({ start: S0 + i * 300, entry: 0.5, exit: 0.6, ...x }); // sold, +$1
const book = (bid, ask, qty = 100) => ({ bids: bid == null ? [] : [{ px: bid, qty }], offers: ask == null ? [] : [{ px: ask, qty }], at: 0 });

function model({ now, bets = [], key = 'ok', limits = {}, ...over } = {}) {
  const settings = withDefaults({ limits: { ...LIMITS, ...limits }, off: { stopAfterLosses: false, revengeSecs: false } }); // every guardrail on
  return {
    now, clockOffset: 0, settings, rates, key,
    index: { btc: { samples: [], avg: {}, sigma: null, okAt: now, fails: 0 } }, books: {},
    ws: { status: 'open', lastMsgAt: now, attempts: 0 }, odds: {}, fills: [], resolutions: [], results: {},
    bets, betsVersion: 0, setupStats: S.setupStats(bets), theta: { value: TH, n: 0, source: 'default', changedFrom: null },
    fillsFeed: { okAt: now, intervalMs: 30000, fails: 0, fastUntil: 0 }, signed: { stopped: false },
    gateway: { pausedUntil: 0, hits: [], stopped: false }, lockSamples: {}, targets: {}, guard: G.initialGuard(fmt.dayKey(now)),
    ports: [{ id: 1, role: 'panel', url: M0.slug, visible: true, follow: 'btc-5m' }], audioBlocked: false, dataVersion: 0, balance: null,
    rec: { status: 'off', reason: 'off', since: 0 }, ...over,
  };
}
// Runs the rules the way the engine does: evaluate, keep the returned guard.
function run(m) {
  const r = G.evaluate(m);
  m.guard = r.guard;
  return r;
}
const act = (m, action) => {
  const r = G.applyAction(m, action);
  m.guard = r.guard;
  return r;
};
const ids = (fired) => fired.map((f) => `${f.ruleId}/${f.tier}`);

// ---------- position ----------
{
  const [b] = buildBets(trade({ start: S0, side: 'down', entry: 0.3, exit: 0.5, qty: 10 }).fills.map((f, i) => (i ? { ...f, qty: 4 } : f)), []);
  const h = P.holdings(b);
  assert.equal(h.up, 0); near(h.down, 6); near(h.cash, -1);

  assert.deepEqual(P.levelsFor({ bids: [], offers: [{ px: 0.58, qty: 5 }, { px: 0.59, qty: 20 }] }, 'down'), [{ px: 0.42, qty: 5 }, { px: 0.41, qty: 20 }]);
  assert.deepEqual(P.levelsFor(null, 'up'), []);

  const lv = [{ px: 0.41, qty: 4 }, { px: 0.4, qty: 3 }, { px: 0.38, qty: 10 }];
  let s = P.sellNow(lv, 10, TH);
  near(s.proceeds, 4 * 0.41 + 3 * 0.4 + 3 * 0.38); near(s.fee, 4 * fee(0.41, TH) + 3 * fee(0.4, TH) + 3 * fee(0.38, TH));
  near(s.avgPx, 3.98 / 10); assert.equal(s.qtyFilled, 10); assert.equal(s.partial, false);
  s = P.sellNow([{ px: 0.41, qty: 4 }], 10, TH);
  assert.equal(s.qtyFilled, 4); assert.equal(s.partial, true); near(s.proceeds, 1.64);
  assert.deepEqual(P.sellNow([], 10, TH), { proceeds: 0, fee: 0, avgPx: null, qtyFilled: 0, partial: true });

  for (const c of [0.1, 0.315, 0.9]) { const X = P.exitBreakEven(c, TH); near(X - fee(X, TH), c); }
  assert.equal(P.exitBreakEven(0, TH), 0); assert.equal(P.exitBreakEven(-0.2, TH), 0);
  assert.equal(P.exitBreakEven(1, TH), null); assert.equal(P.exitBreakEven(1.3, TH), null);

  assert.equal(P.restExit(book(0.41, 0.42), 'up'), 0.42); // 1¢ spread: at the ask
  assert.equal(P.restExit(book(0.4, 0.43), 'up'), 0.42); // 3¢ spread: one cent inside
  assert.equal(P.restExit(book(0.41, 0.42), 'down'), 0.59);
  assert.equal(P.restExit(book(0.41, null), 'up'), null);

  // the holding example: 10 Down at 30¢ with a 15¢ fee; Down bid 41¢ / ask 42¢ (Up bids 58¢, Up offers 59¢)
  const [hb] = buildBets(trade({ start: M0.start, side: 'down', entry: 0.3, fee: 0.15 }).fills, []);
  const pos = P.positionOf(hb, book(0.58, 0.59), TH, { bookLive: true, targetRule: { mode: 'price', price: 50 } });
  assert.equal(pos.side, 'down'); near(pos.qty, 10); near(pos.avgEntry, 0.3); near(pos.paid, 3.15);
  near(pos.ifWin, 6.85); near(pos.ifLose, -3.15);
  assert.equal(pos.exitBE, 0.34); // X = 33.04¢ rounded up to a whole cent (the spec example's 0.33 rounds down) near(pos.bid, 0.41); near(pos.ask, 0.42); near(pos.winOdds, 0.415);
  near(pos.target.px, 0.5); near(pos.target.net, 1.68, 0.01); near(pos.target.restNet, 1.85); near(pos.target.touch, 0.82); // bid 41¢ / target 50¢, from the bid you would sell at assert.equal(pos.target.hit, false);
  near(pos.sellNow.net, -3 + 4.1 - 10 * fee(0.41, TH) - 0.15); near(pos.sellNow.avgPx, 0.41); assert.equal(pos.tone, 'gain');
  near(pos.rest.px, 0.42); near(pos.rest.net, -3 + 4.2 - 0.15);
  near(pos.holdValue, 0.415 * 6.85 + 0.585 * -3.15); near(P.positionOf(hb, book(0.58, null), TH).holdValue, 0.42 * 6.85 + 0.58 * -3.15); // only Down's ask quoted: that price
  near(P.positionOf(hb, book(0.58, 0.59), TH, { bookLive: true, targetPx: 0.41 }).target.restNet, 0.95);
  assert.equal(P.positionOf(hb, book(0.58, 0.59), TH, { bookLive: true, targetPx: 0.41 }).target.hit, true);
  // no live book: no sell-now, no rest, zero tone
  const dead = P.positionOf(hb, book(0.58, 0.59), TH, { bookLive: false });
  assert.equal(dead.sellNow, null); assert.equal(dead.rest, null); assert.equal(dead.tone, 'zero');
  assert.equal(P.positionOf(hb, book(0.58, null), TH, { bookLive: true }).sellNow, null); // no levels on the Down side
  // 10 Up then 4 Down nets to one position of 6 Up (one net position per market); the matched 4+4 pays $4 for sure
  const [two] = buildBets([...trade({ start: S0, entry: 0.5, fee: 0.1 }).fills, ...trade({ start: S0, side: 'down', entry: 0.4, qty: 4, at: 20, fee: 0.05 }).fills], []);
  const tp = P.positionOf(two, book(0.5, 0.52), TH, { bookLive: true });
  assert.equal(tp.side, 'up'); near(tp.qty, 6); assert.equal('other' in tp, false);
  near(tp.ifLose, -6.6 + 4 - 0.15); near(tp.ifWin, -6.6 + 10 - 0.15);
  near(tp.sellNow.net, -6.6 + 4 + 6 * 0.5 - 6 * fee(0.5, TH) - 0.15);
  near(tp.target.net, -6.6 + 4 + 6 * (tp.target.px - fee(tp.target.px, TH)) - 0.15);
  // 4 Down then 4 Up: flat, no open position
  const [flat] = buildBets([...trade({ start: S0, side: 'down', entry: 0.4, qty: 4 }).fills, ...trade({ start: S0, entry: 0.55, qty: 4, at: 20 }).fills], []);
  assert.equal(P.positionOf(flat, book(0.5, 0.52), TH, { bookLive: true }), null);
  // tone dead band at ±$0.05 (Θ 0 so the bid alone sets the net)
  const [z] = buildBets(trade({ start: S0, entry: 0.5 }).fills, []);
  const toneAt = (bid) => P.positionOf(z, book(bid, 0.6), 0, { bookLive: true }).tone;
  assert.equal(toneAt(0.505), 'gain'); assert.equal(toneAt(0.5049), 'zero'); assert.equal(toneAt(0.4951), 'zero'); assert.equal(toneAt(0.495), 'loss');
  // where the target starts: 10 shares at 27¢ with the fee at Θ 0.11 (paid $2.92); every goal is met after the sale's fee
  const st = (rule, px = 0.27, th = 0.11) => { const f = 10 * fee(px, th); return P.startTarget(rule, { paid: 10 * px + f, cash: -10 * px, fees: f, qty: 10 }, th); };
  const netAt = (x, px = 0.27, th = 0.11) => -10 * px + 10 * (x - fee(x, th)) - 10 * fee(px, th);
  assert.deepEqual(st({ mode: 'multiple', multiple: 2 }), { px: 0.61, note: null }); assert.ok(netAt(0.61) >= 10 * 0.27 + 10 * fee(0.27, 0.11) && netAt(0.6) < 10 * 0.27 + 10 * fee(0.27, 0.11));
  assert.equal(st({ mode: 'multiple', multiple: 3 }).px, 0.89);
  assert.equal(st({ mode: 'profit', profit: 10 }).px, 0.42); assert.ok(netAt(0.42) >= 1 && netAt(0.41) < 1); // +10¢ a share after fees
  assert.deepEqual(st({ mode: 'price', price: 50 }), { px: 0.5, note: null }); assert.equal(st({ mode: 'none' }), null);
  const far = st({ mode: 'multiple', multiple: 2 }, 0.6); assert.equal(far.px, 0.99); assert.match(far.note, /^2× your money needs more than a share can sell for/); // 2× on 60¢ is past $1
  assert.equal(st(null).px, 0.61); // no rule: the default, 2×
  const none = P.positionOf(hb, book(0.58, 0.59), TH, { bookLive: true, targetRule: { mode: 'none' } }).target;
  assert.deepEqual([none.px, none.hit, none.net], [null, false, null]);
  assert.equal(P.positionOf(hb, book(0.58, 0.59), TH, { bookLive: true, targetPx: 0.45, targetRule: { mode: 'none' } }).target.px, 0.45); // a moved target wins
  console.log('position ok');
}

// ---------- stats ----------
{
  // sessions split after a 15:00 gap, not at it
  const a = trade({ start: S0, exit: 0.6 }); // ends at S0 + 100
  assert.equal(S.sessionsOf(betsOf([a, trade({ start: S0 + 900, at: 100, exit: 0.6, exitAt: 200 })])).length, 1);
  assert.equal(S.sessionsOf(betsOf([a, trade({ start: S0 + 900, at: 101, exit: 0.6, exitAt: 200 })])).length, 2);

  // a non-crypto open bet neither keeps a session active nor counts in a streak
  const nba = trade({ start: S0 + 1200, slug: 'nba-lal-bos-2026-12-12' });
  const nbaLoss = trade({ start: S0 + 600, slug: 'nfl-kc-buf-2026-12-12', won: false });
  let bets = betsOf([loss(0), nba, nbaLoss]);
  assert.equal(S.currentSession(bets, (S0 + 100 + 15 * 60 + 1) * 1000), null);
  assert.equal(S.lossStreak(S.currentSession(bets, (S0 + 200) * 1000).bets), 1);
  assert.equal(S.sessionsOf(bets).flatMap((s) => s.bets).some((b) => !b.market), false);

  // streak: 3 losses then a win -> 0; a 0 P&L bet neither counts nor breaks
  assert.equal(S.lossStreak(betsOf([loss(0), loss(1), loss(2)])), 3);
  assert.equal(S.lossStreak(betsOf([loss(0), loss(1), loss(2), win(3)])), 0);
  assert.equal(S.lossStreak(betsOf([loss(0), loss(1), trade({ start: S0 + 600, exit: 0.5 }), loss(3)])), 3);
  near(S.streakOf(betsOf([loss(0), loss(1)])).sum, -2);

  // trading day boundary: 5:59 AM vs 6:00 AM ET (EST: 10:59 / 11:00 UTC)
  const d559 = trade({ start: Date.UTC(2026, 11, 13, 10, 55) / 1000, at: 240, exit: 0.6, exitAt: 280 }), d600 = trade({ start: Date.UTC(2026, 11, 13, 11, 0) / 1000, at: 0, exit: 0.6, exitAt: 60 });
  bets = betsOf([d559, d600]);
  assert.equal(S.dayStats(bets, '2026-12-12').bets, 1); assert.equal(S.dayStats(bets, '2026-12-13').bets, 1);
  const ds = S.dayStats(betsOf([loss(0, { fee: 0.1 }), win(1, { fee: 0.1 }), trade({ start: S0 + 600, fee: 0.05 })]), '2026-12-12');
  near(ds.net, -1.2 + 0.8); near(ds.fees, 0.45); near(ds.stake, 15); assert.deepEqual([ds.bets, ds.wins, ds.losses, ds.open], [3, 1, 1, 1]);

  // effective Θ
  const fill = (i, th, p = 0.5) => ({ ts: (S0 + i) * 1000, px: p, qty: 10, fee: th * 10 * p * (1 - p), taker: 1 });
  const opened = (xs) => [fill(-7 * 86400, 0.0695), ...xs]; // the account's first fill, 7 days before
  assert.deepEqual(S.effectiveTheta(opened([0, 1, 2, 3].map((i) => fill(i, 0.07)))), { value: S.DEFAULT_THETA, n: 4, source: 'default', changedFrom: null });
  assert.equal(S.effectiveTheta([...Array(20)].map((_, i) => fill(i * 3600, 0.0695))).source, 'default'); // all in the new-account week
  assert.equal(S.effectiveTheta(opened([...Array(5)].map((_, i) => fill(1 + i, 0.11)))).n, 5); // 7 days to the second counts
  let th = S.effectiveTheta(opened([0.06, 0.07, 0.068, 0.072, 0.075, 0.069, 0.071].map((x, i) => fill(i, x, 0.3))));
  near(th.value, 0.07); assert.equal(th.source, 'fills'); assert.equal(th.changedFrom, null);
  assert.equal(S.effectiveTheta(opened([...Array(10)].map((_, i) => ({ ...fill(i, 0.07), taker: 0 })))).source, 'default'); // maker fills ignored
  th = S.effectiveTheta(opened([...Array(45)].map((_, i) => fill(i, 0.07)).concat([...Array(5)].map((_, i) => fill(100 + i, 0.09)))));
  near(th.value, 0.09); near(th.changedFrom, 0.07);
  assert.equal(S.effectiveTheta(opened([...Array(45)].map((_, i) => fill(i, 0.07)).concat([...Array(5)].map((_, i) => fill(100 + i, 0.08))))).changedFrom, null); // 14% apart

  // tagBets: fast at R and not at R+1 s; revenge at 1.5x and not at 1.4x
  const prev = (exitAt) => loss(0, { exitAt });
  const tags = (ts) => betsOf(ts)[0].auto;
  assert.ok(tags([prev(220), trade({ start: S0 + 300, qty: 14 })]).includes('fast')); // 90 s after
  assert.ok(!tags([prev(219), trade({ start: S0 + 300, qty: 14 })]).includes('fast')); // 91 s after
  assert.ok(tags([prev(220), trade({ start: S0 + 300, qty: 15 })]).includes('revenge'));
  assert.ok(!tags([prev(220), trade({ start: S0 + 300, qty: 14 })]).includes('revenge'));
  assert.ok(!tags([win(0, { exitAt: 220 }), trade({ start: S0 + 300, qty: 15 })]).includes('fast')); // after a win
  // the previous bet is the newest completed one that ended before t0: an overlapping open bet is skipped
  const held = trade({ start: S0 + 300, at: 5, won: false, horizon: '15m', slug: slugOf('btc', '15m', S0) }); // 15m window ends S0+900
  bets = betsOf([prev(220), held, trade({ start: S0 + 300, at: 10, qty: 15 })]);
  assert.ok(bets.find((b) => b.slug === slugOf('btc', '5m', S0 + 300)).auto.includes('revenge'));
  // afterStreak from N−1 losses in the session
  bets = betsOf([loss(0), loss(1), loss(2), trade({ start: S0 + 900 })]);
  assert.ok(bets[0].auto.includes('afterStreak')); assert.ok(!bets[1].auto.includes('afterStreak'));
  // afterLimit: only bets started while the day's completed net is at or below −L; it clears once net recovers
  const big = (i, x) => trade({ start: S0 + i * 300, qty: 100, ...x });
  bets = betsOf([big(0, { exit: 0.4 }), big(1, { at: 50, exit: 0.45 }), big(2, { exit: 0.7 }), big(3)], { ...LIMITS, lossLimit: 15 });
  const tagOf = (i) => bets.find((b) => b.slug === slugOf('btc', '5m', S0 + i * 300)).auto.includes('afterLimit');
  assert.deepEqual([0, 1, 2, 3].map(tagOf), [false, false, true, false]); // net −10 after bet 0, −15 after bet 1, then +5
  assert.ok(!betsOf([big(0, { exit: 0.4 }), big(1)], { ...LIMITS, lossLimit: null })[0].auto.includes('afterLimit'));
  // cheap, taker, late
  assert.deepEqual(betsOf([trade({ start: S0, entry: 0.35 })])[0].auto, ['cheap', 'taker']);
  assert.ok(betsOf([trade({ start: Date.UTC(2026, 11, 13, 4, 0) / 1000 })])[0].auto.includes('late')); // 11 PM ET

  // suggestLimits: losing days −10, −13.52, −20 and one winning day; fees 1, 2, 3, 4 a day
  const day = (d, target, f) => trade({ start: Date.UTC(2026, 11, d, 17, 0) / 1000, qty: 100, fee: f / 2, exit: 0.5 + (target + f) / 100 });
  const sug = S.suggestLimits(betsOf([day(9, -10, 1), day(10, -13.52, 2), day(11, -20, 3), day(12, 5, 4)]));
  assert.equal(sug.lossLimit, 15); assert.equal(sug.feeBudget, 3.5); assert.equal(sug.stopAfterLosses, 4); near(sug.basis.medianLosingDay, -13.52, 1e-6);
  assert.equal(S.suggestLimits(betsOf([day(9, -10, 1), day(10, 5, 2)])).lossLimit, null);

  // costOfTilt, gapStats, setupStats, daySeries, curve on a hand-built set
  bets = betsOf([loss(0, { exitAt: 220 }), trade({ start: S0 + 300, qty: 15, exit: 0.7 }), win(2, { exitAt: 100 }), trade({ start: S0 + 900, at: 0, entry: 0.3, won: false })]);
  const ct = S.costOfTilt(bets, 'revenge');
  assert.equal(ct.tagged.n, 1); near(ct.tagged.net, 3); assert.equal(ct.tagged.winRate, 1); assert.equal(ct.rest.n, 3); near(ct.rest.net, -1 + 1 - 3);
  assert.equal(S.costOfTilt(bets, 'revenge', (S0 + 400) * 1000).tagged.n, 0);  const gs = S.gapStats(bets);
  assert.deepEqual(gs.afterLoss.gaps, [90]); assert.equal(gs.afterLoss.median, 90);
  assert.deepEqual(gs.afterWin.gaps.sort((x, y) => x - y), [200, 210]); assert.equal(gs.afterWin.median, 205); assert.equal(gs.afterWin.n, 2);
  assert.equal(S.gapStats(betsOf([win(0), win(5)])).afterWin.n, 0); // a 16-minute gap starts a new session, not a re-entry
  assert.deepEqual(S.setupStats(bets)['btc-5m']['cheap-early'], { n: 1, net: -3 });
  assert.equal(S.setupStats(bets)['btc-5m']['coinflip-early'].n, 3);
  const series = S.daySeries([...bets, ...betsOf([day(9, -10, 1), day(10, -13.52, 2), day(11, -20, 3)])], (S0 + 3600) * 1000, 3);
  assert.deepEqual(series.map((x) => x.day), ['2026-12-10', '2026-12-11', '2026-12-12']); near(series[2].net, 0); assert.equal(series[2].bets, 4);
  // an open bet's fee is in fees, not in feesDone, so before fees − feesDone = net on the Costs by-day bars
  { const ds = S.dayStats([...betsOf([day(9, 1, 0.1)]), { ...betsOf([day(9, -1, 0.2)])[0], slug: 'open-1', status: 'open', pnl: null, gross: null }], '2026-12-09');
    near(ds.gross - ds.feesDone, ds.net); near(ds.fees - ds.feesDone, 0.2); assert.equal(ds.open, 1); }
  assert.deepEqual(S.daySeries(bets, Date.UTC(2026, 11, 14, 17) , 7).at(-1), { day: '2026-12-14', net: 0, gross: 0, fees: 0, feesDone: 0, stake: 0, bets: 0, done: 0 });
  const cv = S.curve(bets);
  assert.equal(cv.length, 4); near(cv.at(-1).net, 0); near(cv.at(-1).fees, 0); assert.ok(cv[1].auto.includes('revenge')); assert.ok(cv.every((p, i) => !i || p.t >= cv[i - 1].t));
  console.log('stats ok');
}

// ---------- base rates ----------
{
  const cell = (minLeft, askLo, n, win, evHold) => ({ minLeft, askLo, n, win, evHold, touchFloor: {} });
  const R = {
    '5m': { cells: [cell(2, 0.25, 150, 0.3, -0.02), cell(1, 0.3, 40, 0.35, -0.03), cell(2, 0.3, 90, 0.3, -0.01), cell(1, 0.45, 50, 0.5, 0)] },
    '15m': { cells: [cell(5, 0.45, 300, 0.48, -0.03), cell(6, 0.45, 120, 0.5, 0.01)] },
  };
  let h = lookup(R, 'btc', '5m', 150, 0.25);
  const wilson = (p, n, z = 1.645) => { const d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [c - w, c + w]; };
  assert.equal(h.scope, 'cell'); assert.equal(h.n, 150); near(h.lo, -0.02 + wilson(0.3, 150)[0] - 0.3); near(h.hi, -0.02 + wilson(0.3, 150)[1] - 0.3);
  // 3 losers in 293 at 95¢ (the shipped 15m cell): the normal range was all above zero, the Wilson range is not
  near(wilson(0.9898, 293)[0], 0.9747, 0.0005); assert.ok(wilson(0.9858, 141)[0] < 0.9655);
  assert.equal(lookup(R, 'btc', '5m', 150, 0.2999).scope, 'cell'); // bucket edge: 0.2999 -> 25¢
  assert.equal(lookup(R, 'btc', '5m', 150, 0.3), null); // 30¢: cells 40 and 90, n_eff 90 < 100, no 15m cells
  h = lookup(R, 'btc', '5m', 30, 0.25); // minLeft 0 -> 1: no 1-minute cell at 25¢, pool of one 150 cell
  assert.equal(h.scope, 'price'); assert.equal(h.n, 150);
  h = lookup(R, 'btc', '5m', 70, 0.47); // 45¢: 5m pool n_eff 50 -> BTC 15m pool, n_eff = the largest cell (300), not 420
  assert.equal(h.scope, 'btc15m'); assert.equal(h.n, 300); near(h.ev, (300 * -0.03 + 120 * 0.01) / 420); near(h.win, (300 * 0.48 + 120 * 0.5) / 420);
  assert.equal(lookup(R, 'eth', '5m', 150, 0.25), null);
  assert.equal(lookup(R, 'btc', '5m', 150, null), null);
  // canonical window (BTC 5m, 134 s left, ask 55¢) against the shipped table
  const c = rates['5m'].cells.find((x) => x.minLeft === 2 && x.askLo === 0.55);
  h = lookup(rates, 'btc', '5m', 134, 0.55);
  if (c.n >= 100) assert.deepEqual([h.scope, h.n, h.ev], ['cell', c.n, c.evHold]); else assert.notEqual(h.scope, 'cell');
  const gr = grid(rates, '15m');
  assert.equal(gr.rows[0], 14); assert.equal(gr.rows.at(-1), 1); assert.equal(gr.cols.length, 20); assert.equal(gr.cols[5], 0.25);
  const g1 = gr.cell(1, 0); assert.equal(g1.n, rates['15m'].cells[0].n); assert.ok(g1.lo < g1.ev && g1.ev < g1.hi); assert.ok(g1.touchFloor);
  assert.equal(grid(rates, '5m').rows.join(), '4,3,2,1');
  console.log('baserates ok');
}

// ---------- guardrails ----------
{
  const at = (s) => s * 1000;
  // a held losing bet of $x in the 4:10 PM window, evaluated 5 minutes after it ended (no cool-down)
  const heldLoss = (x, i = 0) => trade({ start: S0 + i * 300, entry: 0.5, qty: 2 * x, won: false });
  const mk = (trades, x = {}) => model({ now: at(S0 + 600), bets: betsOf(trades, { ...LIMITS, ...x.limits }), ...x });
  const top = (m, opt) => G.verdictOf(m, opt);

  // loss_limit_near at −0.8·L exactly, not a cent above
  let m = mk([heldLoss(12)]);
  let r = run(m);
  assert.deepEqual(ids(r.fired), ['loss_limit_near/warning']); assert.equal(r.fired[0].alertId, 'guard_warning');
  let v = top(m);
  assert.deepEqual([v.id, v.tier, v.text, v.figure], ['loss_limit_near', 'warning', '$3.00 left before your limit', `${fmt.MINUS}$12.00`]);
  assert.deepEqual(v.ack, { key: 'loss_limit_near:2026-12-12', label: 'Got it' });
  assert.deepEqual(r.events.map((e) => [e.kind, e.ruleId, e.severity, e.detail.key]), [['rule', 'loss_limit_near', 'warning', 'loss_limit_near:2026-12-12']]);
  // evaluating twice fires once and returns the same guard object
  const g1 = m.guard;
  r = run(m);
  assert.equal(r.fired.length, 0); assert.equal(r.events.length, 0); assert.equal(m.guard, g1);
  // ack: caution styling for the rest of the day, no button
  r = act(m, { action: 'ack', key: v.ack.key });
  assert.deepEqual(r.events.map((e) => [e.kind, e.ruleId, e.detail.key]), [['ack', 'loss_limit_near', 'loss_limit_near:2026-12-12']]);
  v = top(m);
  assert.deepEqual([v.id, v.tier, v.icon, v.ack], ['loss_limit_near', 'caution', 'caution', null]);
  assert.equal(run(mk([heldLoss(11.99)])).fired.length, 0);

  // loss_limit: Stop at −L exactly; one cent above is the warning; never demoted by evidence
  m = mk([heldLoss(15)]);
  r = run(m);
  assert.deepEqual(ids(r.fired), ['loss_limit/stop']); assert.equal(r.fired[0].alertId, 'guard_stop'); assert.equal(r.fired[0].message, `Daily limit hit · ${fmt.MINUS}$15.00`);
  v = top(m);
  assert.deepEqual([v.id, v.tier, v.icon, v.text], ['loss_limit', 'stop', 'stop', 'Daily limit hit']);
  let card = G.stopCardOf(m);
  assert.deepEqual([card.ruleId, card.primary, card.options.join(), card.unlockAt], ['loss_limit', 'doneToday', 'doneToday,break30', at(S0 + 600) + 10e3]);
  assert.equal(card.headline, 'Would you start a new bet right now if today were flat?');
  assert.deepEqual(card.lines.map((l) => [l.label, l.kind]), [['Net today', 'money'], ['Fees today', 'fee'], ['Last 1 bet', 'money']]);
  assert.deepEqual(ids(run(mk([heldLoss(14.99)])).fired), ['loss_limit_near/warning']);
  const good = (tag, n = 20, pnl = 1) => [...Array(n)].map((_, i) => ({ slug: `old${tag}${i}`, market: null, t0: at(S0) - 864e6, tLast: at(S0) - 864e6, status: 'settled', pnl, gross: pnl, fees: 0, cost: 1, auto: [tag], fills: [] }));
  m = mk([heldLoss(15)]); m.bets.push(...good('afterLimit'));
  assert.deepEqual(ids(run(m).fired), ['loss_limit/stop']);
  m = mk([heldLoss(15)]); m.bets.push(...good('afterLimit', 25, -1));
  run(m);
  assert.equal(G.stopCardOf(m).headline, `When you kept going past this limit: 25 bets, ${fmt.MINUS}$25.00 after fees.`);

  // fee_budget at B exactly (caution, no alert), not below
  const feeTrade = (f) => trade({ start: S0, entry: 0.5, qty: 100, exit: 0.5 + f / 50, fee: f }); // two fills of f, P&L 0
  m = mk([feeTrade(3)]);
  r = run(m);
  assert.deepEqual(r.fired, []); assert.deepEqual(r.events.map((e) => e.ruleId), ['fee_budget']);
  assert.deepEqual([top(m).id, top(m).tier, top(m).figure], ['fee_budget', 'caution', '$6.00']);
  assert.equal(run(mk([feeTrade(2.995)])).events.length, 0);

  // streak tiers at 2 / 3 / 4 losses with N = 4
  const streakAt = (k) => model({ now: at(S0 + (k - 1) * 300 + 130), bets: betsOf([...Array(k)].map((_, i) => loss(i))) });
  m = streakAt(1); assert.equal(run(m).events.length, 0);
  m = streakAt(2); r = run(m);
  assert.deepEqual(ids(r.fired), []); assert.deepEqual(r.events.map((e) => `${e.ruleId}/${e.severity}`), ['streak/caution']);
  // the cool-down (60 s left of 90) rides on the streak item, which outranks it
  assert.deepEqual([top(m).id, top(m).tier, top(m).text, top(m).figure], ['streak', 'caution', '2 losses in a row', `${fmt.MINUS}$2.00 · wait 1:00`]);
  m = streakAt(3); assert.deepEqual(ids(run(m).fired), ['streak/warning']);
  m = streakAt(4); r = run(m);
  assert.deepEqual(ids(r.fired), ['streak/stop']); assert.equal(r.events[0].detail.key, `streak:${slugOf('btc', '5m', S0)}:${slugOf('btc', '5m', S0)}:4`);
  card = G.stopCardOf(m);
  assert.deepEqual([card.primary, card.options.join(), card.lines[2].label], ['skipWindow', 'skipWindow,break15,break30', 'Last 4 bets']);
  near(card.lines[2].value, -4);
  m.bets.push(...good('afterStreak', 19, -1)); // + the 4th loss itself, which came after 3 in a row
  assert.equal(G.stopCardOf(m).headline, `When you kept going after a losing streak: 20 bets, ${fmt.MINUS}$20.00 after fees.`);
  m.bets.splice(-19);
  // N_eff = 3 for the rest of the trading day after a streak Stop; reset at the next trading day
  let bars = G.barsOf(m);
  assert.deepEqual(bars[2], { id: 'streak', value: 4, max: 3, frac: 1.3333, tier: 'stop', lowered: true });
  m.now = at(S0) + 86400e3; run(m);
  assert.equal(G.barsOf(m)[2].max, 4); assert.equal(m.guard.lowered, false); assert.deepEqual(m.guard.inst, {}); assert.equal(m.guard.stop, null);
  // streak Stop demoted to a warning when afterStreak evidence is n ≥ 20 and net ≥ 0
  m = streakAt(4); m.bets.push(...good('afterStreak'));
  assert.deepEqual(ids(run(m).fired), ['streak/warning']); assert.equal(m.guard.stop, null);
  // a new session resets the streak
  m = streakAt(3); m.now = at(S0 + 2 * 300 + 100) + 15 * 60e3 + 1000;
  assert.equal(run(m).events.length, 0); assert.equal(G.barsOf(m)[2].value, 0);
  // a second streak in the same session after a Stop and a skipped window gets the full ladder at the lowered N (3)
  const second = (k) => betsOf([0, 1, 2, 3].map((i) => loss(i)).concat(win(4), [...Array(k)].map((_, j) => loss(5 + j))));
  m = streakAt(4); run(m); act(m, { action: 'skipWindow', market: M0 });
  m.bets = second(2); m.now = at(S0 + 6 * 300 + 130); run(m);
  assert.deepEqual([top(m).id, top(m).tier, top(m).text], ['streak', 'warning', '2 losses in a row']);
  m.bets = second(3); m.now = at(S0 + 7 * 300 + 130); r = run(m);
  assert.deepEqual(ids(r.fired), ['streak/stop']); assert.equal(m.guard.stop.ruleId, 'streak');
  assert.equal(r.fired[0].key, `streak:${slugOf('btc', '5m', S0)}:${slugOf('btc', '5m', S0 + 1500)}:3`);

  // a limit Stop takes the card from a streak Stop; Continue then overrides both (one event each)
  const held15 = (won) => trade({ start: S0, horizon: '15m', slug: slugOf('btc', '15m', S0), qty: 22, won }); // −$11 when it loses
  const limitOverStreak = (brk) => {
    const x = model({ now: at(S0 + 3 * 300 + 130), bets: betsOf([0, 1, 2, 3].map((i) => loss(i)).concat(held15(null))) });
    run(x);
    assert.equal(x.guard.stop.ruleId, 'streak');
    if (brk) act(x, { action: 'skipWindow', market: M0 });
    x.bets = betsOf([0, 1, 2, 3].map((i) => loss(i)).concat(held15(false))); x.now += 60e3; // net −$15
    run(x);
    return x;
  };
  m = limitOverStreak(false);
  assert.deepEqual([m.guard.stop.ruleId, m.guard.stop.count], ['loss_limit', 2]);
  card = G.stopCardOf(m);
  assert.deepEqual([card.ruleId, card.options.join(), card.primary], ['loss_limit', 'doneToday,break30', 'doneToday']);
  assert.deepEqual([top(m).id, top(m).tier, top(m).count], ['loss_limit', 'stop', 2]);
  m.now += 10e3;
  r = act(m, { action: 'continue', reason: 'tilted' });
  assert.deepEqual(r.events.map((e) => [e.ruleId, e.reason]).sort(), [['loss_limit', 'tilted'], ['streak', 'tilted']]);
  assert.deepEqual([m.guard.stops.streak.reason, m.guard.stops.loss_limit.reason, m.guard.stop], ['tilted', 'tilted', null]);
  // a streak Stop that ended in a break is not overridden by a later limit Continue
  m = limitOverStreak(true);
  assert.deepEqual([m.guard.stop.ruleId, m.guard.stop.count], ['loss_limit', 1]);
  m.now += 10e3;
  assert.deepEqual(act(m, { action: 'continue', reason: 'tilted' }).events.map((e) => e.ruleId), ['loss_limit']);
  assert.equal(m.guard.stops.streak.reason, null);

  // revenge: bigger bet within R after a loss (warning), demoted to caution by evidence; fast alone is silent
  const rev = (qty) => model({ now: at(S0 + 330), bets: betsOf([loss(0, { exitAt: 250 }), trade({ start: S0 + 300, qty })]) });
  m = rev(15); r = run(m);
  assert.deepEqual(ids(r.fired), ['revenge/warning']); assert.equal(r.fired[0].pageSlug, `btc-updown-5m-${'2026-12-12-2115z'}`);
  assert.deepEqual([top(m).text, top(m).figure], ['Bigger bet 60s after a loss', `1.5× · after ${fmt.MINUS}$1.00`]);
  assert.equal(run(rev(14)).events.length, 0);
  m = rev(15); m.bets.push(...good('revenge'));
  r = run(m); assert.deepEqual(r.events.map((e) => `${e.ruleId}/${e.severity}`), ['revenge/caution']); assert.equal(r.fired.length, 0);

  // ignored Stop: a bet after firedAt logs override 'ignored', closes the card and fires past_limit
  m = mk([heldLoss(15)]); run(m);
  m.bets = betsOf([heldLoss(15), trade({ start: S0 + 600, at: 30 })]); m.now = at(S0 + 660);
  r = run(m);
  assert.deepEqual(r.events.map((e) => [e.kind, e.reason ?? e.ruleId]), [['override', 'ignored'], ['rule', 'past_limit']]);
  assert.equal(m.guard.stop, null); assert.equal(G.stopCardOf(m), null); assert.deepEqual(ids(r.fired), ['past_limit/warning']);
  assert.deepEqual([top(m).id, top(m).tier], ['past_limit', 'warning']);
  // back above the limit (a +$10 win after the Stop): the next bet fires no past_limit
  m = mk([heldLoss(15)]); run(m);
  m.bets = betsOf([heldLoss(15), trade({ start: S0 + 600, qty: 100, exit: 0.6 }), trade({ start: S0 + 900, at: 30 })]); m.now = at(S0 + 960);
  assert.ok(!run(m).events.some((e) => e.ruleId === 'past_limit'));
  // ignored streak Stop: that bet fires the streak warning
  m = streakAt(4); run(m);
  m.bets = betsOf([0, 1, 2, 3].map((i) => loss(i)).concat(trade({ start: S0 + 1200, at: 20 }))); m.now = at(S0 + 1230);
  r = run(m);
  assert.deepEqual(r.events.map((e) => e.reason ?? `${e.ruleId}/${e.severity}`), ['ignored', 'streak/warning']);

  // a streak Stop closes once its streak is over without the user betting past it: a bet placed before the Stop settles
  // as a win, or a new session starts. It never stays up reading "0 losses in a row".
  const early = (won) => betsOf([0, 1, 2, 3].map((i) => loss(i)).concat(trade({ start: S0 + 900, at: 50, won, slug: slugOf('eth', '5m', S0 + 900) }))); // overlaps the 4th loss
  m = model({ now: at(S0 + 1030), bets: early(null) }); r = run(m);
  assert.deepEqual(ids(r.fired), ['streak/stop']);
  m.bets = early(true); m.now = at(S0 + 1210); r = run(m);
  assert.equal(m.guard.stop, null); assert.equal(G.stopCardOf(m), null); assert.deepEqual(r.events, []);
  assert.notEqual(top(m).id, 'streak'); assert.equal(m.guard.lowered, true); // N stays lowered for the day
  m = streakAt(4); run(m); m.now += 15 * 60e3 + 1000; run(m);
  assert.equal(m.guard.stop, null); assert.equal(G.stopCardOf(m), null);

  // hidden: logged, no state change
  m = mk([heldLoss(15)]); run(m);
  const before = m.guard;
  r = G.applyAction(m, { action: 'hidden' });
  assert.equal(r.guard, before); assert.deepEqual(r.events.map((e) => [e.kind, e.reason, e.ruleId]), [['override', 'hidden', 'loss_limit']]);

  // continue: errors before unlockAt and with a bad reason; then an override caution until the condition clears
  r = G.applyAction(m, { action: 'continue', reason: 'bounce' });
  assert.ok(r.error); assert.equal(r.guard, before);
  m.now += 10e3; m.index.btc.okAt = m.now;
  for (const bad of ['', 'x', 'two words', 'a'.repeat(25), 'semi;colon']) assert.ok(G.applyAction(m, { action: 'continue', reason: bad }).error, bad);
  r = act(m, { action: 'continue', reason: "don't" });
  assert.deepEqual(r.events.map((e) => [e.kind, e.reason, e.severity]), [['override', "don't", 'override']]); assert.equal(m.guard.stop, null);
  assert.deepEqual([top(m).id, top(m).tier, top(m).text], ['override', 'caution', "Override · don't"]);
  assert.equal(run(m).fired.length, 0); // the Stop does not fire again that day

  // skipWindow: end of the window containing firedAt, or the next one when < 120 s remain
  const stopAt = (sec) => { const x = model({ now: at(sec), bets: betsOf([heldLoss(15)]) }); run(x); return x; };
  m = stopAt(S0 + 630); r = act(m, { action: 'skipWindow', market: M0 });
  assert.deepEqual([m.guard.brk.kind, m.guard.brk.until, r.events[0].kind, r.events[0].detail.until], ['window', at(S0 + 900), 'break', at(S0 + 900)]);
  assert.equal(G.stopCardOf(m), null);
  m = stopAt(S0 + 800); act(m, { action: 'skipWindow', market: M0 });
  assert.equal(m.guard.brk.until, at(S0 + 1200));
  assert.ok(G.applyAction(stopAt(S0 + 630), { action: 'skipWindow' }).error);
  // timed breaks; doneToday until max(next 6:00 AM ET, now + 8 h)
  m = stopAt(S0 + 630); act(m, { action: 'break', minutes: 30 });
  assert.deepEqual([m.guard.brk.kind, m.guard.brk.until], ['timed', at(S0 + 630) + 30 * 60e3]);
  assert.ok(G.applyAction(stopAt(S0 + 630), { action: 'break', minutes: 20 }).error);
  m = stopAt(S0 + 630); act(m, { action: 'doneToday' });
  assert.equal(m.guard.brk.until, Date.UTC(2026, 11, 13, 11, 0)); // 4:20 PM ET -> next 6:00 AM
  const late = model({ now: Date.UTC(2026, 11, 13, 6, 0) }); // 1:00 AM ET
  act(late, { action: 'doneToday' });
  assert.equal(late.guard.brk.until, Date.UTC(2026, 11, 13, 14, 0));
  // break verdict, endBreak -> override 'break_end'
  m = stopAt(S0 + 630); act(m, { action: 'break', minutes: 15 });
  v = top(m);
  assert.deepEqual([v.id, v.tier, v.icon, v.text, v.figure], ['break', 'break', 'break', 'On a break', '15:00 left']);
  r = act(m, { action: 'endBreak' });
  assert.deepEqual(r.events.map((e) => [e.kind, e.reason, e.ruleId]), [['override', 'break_end', 'loss_limit']]); assert.equal(m.guard.brk, null);
  // a break that ran out clears itself
  m = stopAt(S0 + 630); act(m, { action: 'break', minutes: 15 }); m.now += 15 * 60e3; run(m);
  assert.equal(m.guard.brk, null);

  // break violation: a bet placed inside an active break (and its tape flag)
  m = model({ now: at(S0 + 100), bets: betsOf([win(0, { at: 10, exitAt: 50 })]) });
  act(m, { action: 'break', minutes: 15 });
  m.bets = betsOf([win(0, { at: 10, exitAt: 50 }), trade({ start: S0 + 300, at: 20 })]); m.now = at(S0 + 330);
  r = run(m);
  assert.deepEqual(ids(r.fired), ['break_violation/warning']);
  assert.deepEqual(ST.buildPanelState(m, m.ports[0]).tape.find((t) => t.status === 'open').flags, ['break']);

  // reality check at 60 min, again at 90 min
  const session = (mins) => {
    const ts = [...Array(12)].map((_, i) => trade({ start: S0 + i * 600, exit: 0.51 })).filter((t) => t.fills[0].ts <= at(S0 + 10) + mins * 60e3);
    return model({ now: at(S0 + 10) + mins * 60e3, bets: betsOf(ts) });
  };
  assert.equal(run(session(59)).events.length, 0);
  m = session(60); r = run(m);
  assert.deepEqual(ids(r.fired), ['reality_check/caution']); assert.equal(r.fired[0].alertId, 'reality_check'); assert.equal(r.fired[0].title, 'Session check');
  v = top(m); assert.deepEqual([v.text, v.ack.label], ['1 hr 0 min session', 'Got it']);
  act(m, { action: 'ack', key: v.ack.key });
  assert.equal(top(m).id, 'calm'); // acked reality checks clear
  const m89 = session(89); m89.guard = m.guard; assert.equal(run(m89).fired.length, 0);
  const m90 = session(90); m90.guard = m89.guard; assert.deepEqual(ids(run(m90).fired), ['reality_check/caution']);

  // fee-rate notice (info + OK, clears on ack); no_limit (info + Set); clock; paused; nokey; badkey
  m = model({ now: at(S0), theta: { value: 0.09, n: 50, source: 'fills', changedFrom: 0.0695 } });
  run(m); v = top(m);
  assert.deepEqual([v.id, v.tier, v.figure, v.ack.label], ['fee_rate', 'info', '0.0695 → 0.0900', 'OK']);
  act(m, { action: 'ack', key: v.ack.key }); assert.equal(top(m).id, 'calm');
  m = model({ now: at(S0), limits: { lossLimit: null } });
  assert.deepEqual([top(m).id, top(m).tier, top(m).figure, top(m).action.kind], ['no_limit', 'info', '', 'setLimits']);
  m.suggestedLoss = 15; assert.equal(top(m).figure, 'suggested $15');
  assert.deepEqual(G.barsOf(m)[0], { id: 'loss', value: 0, max: null, frac: 0, tier: 'calm', lowered: false });
  assert.equal(top(model({ now: at(S0), clockOffset: 2600 })).text, 'Computer clock is off by 3s');
  assert.equal(top(model({ now: at(S0), clockOffset: 1900 })).id, 'calm');
  assert.deepEqual([top(model({ now: at(S0), key: 'limited' })).id, top(model({ now: at(S0), key: 'limited' })).action.kind], ['paused', 'resume']);
  assert.equal(top(model({ now: at(S0), gateway: { pausedUntil: 0, hits: [], stopped: true } })).text, 'Index paused (rate limited)');
  m = model({ now: at(M0.start + 100), key: 'none', ws: { status: 'off', lastMsgAt: 0 }, odds: { [M0.slug]: { upAsk: 0.55, downAsk: 0.46, at: at(M0.start + 100) - 64000 } } });
  assert.deepEqual([top(m).id, top(m).figure], ['nokey', '1m old']);
  assert.equal(G.barsOf(m), null); assert.equal(G.cooldownOf(m), null);
  assert.equal(top(model({ now: at(S0), key: 'bad' })).text, 'API key rejected');
  assert.equal(top(model({ now: at(S0), key: 'bad', clockOffset: -4200 })).text, 'Computer clock is off by 4s');
  m = model({ now: at(S0), key: 'none', bets: betsOf([heldLoss(15, -2)]) }); // rules that need fills are off without a key
  assert.equal(run(m).events.length, 0);

  // cool-down: R after a loss, not after R, not while holding
  const cd = (sec, extra = []) => model({ now: at(sec), bets: betsOf([loss(0), ...extra]) });
  assert.deepEqual(G.cooldownOf(cd(S0 + 160)), { until: at(S0 + 190), after: -1, typicalSecs: null, lengthSecs: 90 });
  assert.equal(G.cooldownOf({ ...cd(S0 + 160), reentrySecs: 66 }).typicalSecs, 66);
  assert.equal(G.cooldownOf(cd(S0 + 190)).until, at(S0 + 190));
  assert.equal(G.cooldownOf(cd(S0 + 191)), null);
  assert.equal(G.cooldownOf(cd(S0 + 160, [trade({ start: S0 + 150, slug: slugOf('btc', '15m', S0), horizon: '15m', at: 0 })])), null);
  v = top(cd(S0 + 160));
  assert.deepEqual([v.id, v.tier, v.icon, v.text, v.figure], ['cooldown', 'info', 'break', 'Cool-down after losing $1.00', 'wait 0:30']);

  // stale uses the book only while holding
  const staleBook = { status: 'stale', ageMs: 12000 }, liveF = { status: 'live', ageMs: 400 };
  m = model({ now: at(S0) });
  assert.deepEqual([top(m, { holding: true, feeds: { brti: liveF, book: staleBook, fills: liveF } }).figure], ['Share prices 12s old']);
  assert.equal(top(m, { holding: false, feeds: { brti: liveF, book: staleBook, fills: liveF } }).id, 'calm');
  assert.equal(top(m, { holding: false, feeds: { brti: { status: 'down', ageMs: 20000 }, book: liveF, fills: liveF } }).figure, 'BTC price offline');

  // priority: stop > break > warning > stale > caution > info > calm, with the stale note when outranked
  const staleF = { brti: { status: 'stale', ageMs: 9000 }, book: liveF, fills: liveF };
  m = mk([heldLoss(15)]); run(m);
  v = top(m, { feeds: staleF }); assert.deepEqual([v.tier, v.staleNote], ['stop', 'BTC price 9s old']);
  act(m, { action: 'break', minutes: 15 }); assert.equal(top(m, { feeds: staleF }).tier, 'break');
  m = mk([heldLoss(12)]); run(m);
  v = top(m, { feeds: staleF }); assert.deepEqual([v.tier, v.staleNote], ['warning', 'BTC price 9s old']);
  m = mk([feeTrade(3)]); run(m);
  v = top(m, { feeds: staleF }); assert.deepEqual([v.tier, v.staleNote], ['stale', null]);
  assert.equal(top(m).tier, 'caution');
  m = model({ now: at(S0 + 160), bets: betsOf([loss(0, { fee: 3 })]) }); run(m); // fee budget (caution) + cool-down (info)
  assert.equal(top(m).id, 'fee_budget');
  assert.equal(top(cd(S0 + 160)).tier, 'info');
  v = top(model({ now: at(S0 + 400), bets: betsOf([win(0)]) }));
  assert.deepEqual([v.id, v.tier, v.icon, v.text, v.figure], ['calm', 'calm', 'dot', 'Session 6 min · 1 bet', '']);
  assert.equal(top(model({ now: at(S0 + 3000), bets: betsOf([win(0), win(1)]) })).text, '2 bets today');
  assert.equal(top(model({ now: at(S0) })).text, 'No bets today');
  // count: two revenge bets at once -> ×2
  m = model({ now: at(S0 + 330), bets: betsOf([loss(0, { exitAt: 250 }), trade({ start: S0 + 300, qty: 15 }), trade({ start: S0 + 300, at: 20, qty: 15, horizon: '15m', slug: slugOf('btc', '15m', S0) })]) });
  run(m); assert.equal(top(m).count, 2);

  // bars: loss tiers at 80% and 100%, fees amber from 80%
  bars = G.barsOf(mk([heldLoss(12)]));
  assert.deepEqual(bars[0], { id: 'loss', value: 12, max: 15, frac: 0.8, tier: 'warning', lowered: false });
  assert.equal(G.barsOf(mk([heldLoss(15)]))[0].tier, 'stop'); assert.equal(G.barsOf(mk([heldLoss(11)]))[0].tier, 'calm');
  assert.deepEqual(G.barsOf(mk([feeTrade(2.4)]))[1], { id: 'fees', value: 4.8, max: 6, frac: 0.8, tier: 'warning', lowered: false });
  assert.equal(G.barsOf(mk([feeTrade(4)]))[1].tier, 'warning');
  assert.equal(G.barsOf(streakAt(2))[2].tier, 'warning'); assert.equal(G.barsOf(streakAt(1))[2].tier, 'calm');

  // every limit has an on/off switch that applies at once: off keeps the value, and nothing it drives fires or shows
  const offM = (mm, ...fs) => { mm.settings = withDefaults({ ...mm.settings, off: { ...mm.settings.off, ...Object.fromEntries(fs.map((f) => [f, true])) } }); return mm; };
  const quiet = (rr, ruleIds) => assert.ok(!rr.events.some((e) => ruleIds.includes(e.ruleId)) && !rr.fired.some((x) => ruleIds.includes(x.ruleId)));
  m = offM(mk([heldLoss(15)]), 'lossLimit'); r = run(m); // daily loss limit off: no Stop, no near warning, no "no limit" nudge
  quiet(r, ['loss_limit', 'loss_limit_near', 'no_limit']); assert.equal(G.stopCardOf(m), null); assert.equal(top(m).id, 'calm');
  assert.deepEqual([G.barsOf(m)[0].max, G.barsOf(m)[0].off], [null, true]); assert.equal(m.settings.limits.lossLimit, 15);
  m = mk([heldLoss(15)]); run(m); assert.equal(G.stopCardOf(m).ruleId, 'loss_limit'); // a Stop already showing closes when switched off
  offM(m, 'lossLimit'); assert.equal(G.stopCardOf(m), null); assert.notEqual(top(m).tier, 'stop');
  r = run(m); assert.equal(m.guard.stop, null); assert.equal(r.events.length, 0); // closed without an override
  m.settings = withDefaults({ ...m.settings, off: { ...m.settings.off, lossLimit: false } }); assert.deepEqual(ids(run(m).fired), ['loss_limit/stop']); // on again, still past it: the Stop is back
  quiet(run(offM(mk([feeTrade(3)]), 'feeBudget')), ['fee_budget']); // fee budget off
  assert.deepEqual(ids(run(mk([feeTrade(3)])).fired), []); assert.equal(top(mk([feeTrade(3)])).id, 'fee_budget'); // (on: shown, caution has no tone)
  m = offM(streakAt(4), 'stopAfterLosses'); r = run(m); // losses in a row off: no ladder, no Stop
  quiet(r, ['streak']); assert.equal(G.stopCardOf(m), null); assert.deepEqual([G.barsOf(m)[2].max, G.barsOf(m)[2].tier, G.barsOf(m)[2].off], [null, 'calm', true]);
  assert.deepEqual(ids(run(streakAt(4)).fired), ['streak/stop']);
  m = offM(cd(S0 + 160), 'revengeSecs'); // re-entry window off: no cool-down anywhere
  assert.equal(G.cooldownOf(m), null); assert.equal(top(m).id, 'calm'); assert.equal(ST.buildPanelState(m, m.ports[0]).cooldown, null);
  assert.equal(ST.buildDashState(m).cooldown, null);
  m = offM(model({ now: at(S0 + 330), bets: betsOf([loss(0, { exitAt: 250 }), trade({ start: S0 + 300, qty: 15 })]) }), 'revengeSecs');
  quiet(run(m), ['revenge']); assert.ok(m.bets.some((b) => b.auto.includes('revenge'))); // tilt tags still use the stored 90 s
  quiet(run(offM(session(60), 'realityCheckMins')), ['reality_check']); // reality check off
  console.log('guardrails ok');
}

// ---------- state ----------
{
  const nowSec = (m) => m.now / 1000;
  const { start, end } = M0;
  // phases and clocks
  const ph = (s, res = null) => ST.phaseOf(M0, s, res);
  assert.deepEqual([ph(start - 1), ph(start), ph(end - 61), ph(end - 60), ph(end - 1), ph(end), ph(end, {})], ['pre', 'live', 'live', 'final', 'final', 'settling', 'settled']);
  assert.deepEqual(ST.clockOf(M0, 'live', end - 133.4), { secsToStart: null, secsLeft: 134, nextSecsLeft: null });
  assert.deepEqual(ST.clockOf(M0, 'pre', start - 46.2), { secsToStart: 47, secsLeft: null, nextSecsLeft: null });
  assert.deepEqual(ST.clockOf(M0, 'settled', end + 48), { secsToStart: null, secsLeft: null, nextSecsLeft: 252 });

  // markets: market mode from the URL, follow mode rolls at the boundary
  let mf = ST.marketFor({ url: 'https://polymarket.us/event/btc-updown-5m-2026-12-12-2210z?x=1' }, start + 1000);
  assert.equal(mf.mode, 'market');
  assert.deepEqual(mf.market, { slug: M0.slug, pageSlug: M0.pageSlug, asset: 'btc', horizon: '5m', start, end, label: 'BTC 5m',
    url: 'https://polymarket.us/event/btc-updown-5m-2026-12-12-2210z', nextUrl: 'https://polymarket.us/event/btc-updown-5m-2026-12-12-2215z' });
  mf = ST.marketFor({ url: 'https://polymarket.us/hub/crypto-commodities?tab=5m', follow: 'eth-15m' }, end);
  assert.deepEqual([mf.mode, mf.market.slug], ['follow', 'cpceth-eth-updown-15m-2026-12-12-2215z']);
  assert.equal(ST.marketFor({ url: '', follow: 'nope' }, start).market.slug, M0.slug);

  // watch set: the panel's window, its next window inside 90 s, open crypto bets
  let m = model({ now: (end - 91) * 1000 });
  assert.deepEqual(ST.watchOf(m), { slugs: [M0.slug], assets: ['btc'] });
  m.now = (end - 90) * 1000;
  assert.deepEqual(ST.watchOf(m).slugs, [M0.slug, slugOf('btc', '5m', end)]);
  m.bets = betsOf([trade({ start: M0.start, slug: 'cpceth-eth-updown-5m-2026-12-12-2210z' })]);
  assert.deepEqual(ST.watchOf(m).assets, ['btc', 'eth']);

  // lock-in: 40 printed seconds averaging ptb + 22 and px at ptb − 30
  const ptb = 47976.47;
  m = model({ now: (end - 20) * 1000 });
  m.index.btc = { samples: [{ t: end - 21, px: ptb - 30 }], avg: { [start - 1]: ptb }, sigma: 1e-4, okAt: m.now, fails: 0 };
  m.lockSamples[M0.slug] = [...Array(60)].map((_, i) => (i < 40 ? ptb + 22 + (i % 2 ? 3 : -3) : null));
  const li = ST.lockInOf(m, M0, nowSec(m));
  assert.deepEqual([li.elapsed, li.n, li.leader], [40, 40, 'up']);
  near(li.lockedGap, 22, 1e-6); near(li.flipGap, -44, 1e-6); near(li.prints[0], 19, 1e-6); near(li.prints[1], 25, 1e-6); assert.equal(li.prints[40], null);
  near(li.runAvg[1], 22, 1e-6); near(li.runAvg[39], 22, 1e-6); assert.equal(li.runAvg[40], null);
  assert.ok(['locked', 'leaning', 'coinflip'].includes(li.state)); assert.equal(li.favored, 'up');
  // 51 s in with 7 prints missed: the missed seconds still count, so the flip needs −51·31/9, not −44·31/16
  m.now = (end - 9) * 1000; m.index.btc.samples = [{ t: end - 10, px: ptb - 30 }];
  m.lockSamples[M0.slug] = [...Array(60)].map((_, i) => (i < 51 && i % 7 !== 3 ? ptb + 31 : null));
  const lm = ST.lockInOf(m, M0, nowSec(m));
  assert.deepEqual([lm.elapsed, lm.n, lm.leader], [51, 44, 'up']); near(lm.lockedGap, 31, 1e-6); near(lm.flipGap, -175.67, 0.01);
  m.now = (end - 20) * 1000; m.index.btc.samples = [{ t: end - 21, px: ptb - 30 }];
  m.lockSamples[M0.slug] = [...Array(60)].map((_, i) => (i < 40 ? ptb + 22 + (i % 2 ? 3 : -3) : null));
  m.index.btc.sigma = null; assert.deepEqual([ST.lockInOf(m, M0, nowSec(m)).state, ST.lockInOf(m, M0, nowSec(m)).favored], [null, null]);
  m.lockSamples[M0.slug] = []; assert.deepEqual([ST.lockInOf(m, M0, nowSec(m)).n, ST.lockInOf(m, M0, nowSec(m)).flipGap], [0, 0]);
  assert.equal(ST.lockInOf(m, M0, end - 61), null);

  // chart: step, windowing (a 5 s gap gives null), the y-range
  const samples = [];
  for (let t = start - 200; t <= start + 100; t++) if (t < start + 40 || t > start + 47) samples.push({ t, px: ptb + (t - start) / 10 });
  const ch = ST.chartOf(samples, M0, 'live', ptb, start + 100.5, [], false);
  assert.deepEqual([ch.t0, ch.t1, ch.step, ch.px.length], [start, end, 2, 51]);
  // seconds 40–47 are missing: the points at 40 and 42 s still find second 39 within 5 s, 44 and 46 s do not
  near(ch.px[0], ptb); near(ch.px[20], ptb + 3.9, 1e-6); near(ch.px[21], ptb + 3.9, 1e-6); assert.equal(ch.px[22], null); assert.equal(ch.px[23], null); near(ch.px[24], ptb + 4.8, 1e-6);
  assert.equal(ch.px.filter((x) => x == null).length, 2);
  // BTC: one range shared with the aids (plan §3.1): px ∪ the Waves box ∪ the Project cone ∪ the price to beat, padded 15%
  // of the span, rounded out to $5 from the price to beat. px is ptb … ptb + 10 here, and the floor is ± ptb·0.00015 ($7.20):
  // top 10, bottom −7.20, pad 2.58 -> −10 … +15
  near(ch.yMin - ptb, -10, 1e-6); near(ch.yMax - ptb, 15, 1e-6);
  // the box and the cone at the close widen it (top 40, bottom −40, pad 12 -> −55 … +55); the past-chart lines never do,
  // and chartOf gets no toggles, so turning an aid off cannot rescale the chart
  const aidsAt = (line) => ({ waves: { target: [ptb - 40, ptb - 31] }, project: { center: [ptb + 10, ptb + 10], lo: [ptb + 10, ptb - 20], hi: [ptb + 10, ptb + 40], paths: [[ptb + 10, ptb + line]] } });
  const ca = ST.chartOf(samples, M0, 'live', ptb, start + 100.5, [], false, [], aidsAt(500));
  near(ca.yMin - ptb, -55, 1e-6); near(ca.yMax - ptb, 55, 1e-6);
  assert.deepEqual([ST.chartOf(samples, M0, 'live', ptb, start + 100.5, [], false, [], aidsAt(5)).yMin, ST.chartOf(samples, M0, 'live', ptb, start + 100.5, [], false, [], aidsAt(5)).yMax], [ca.yMin, ca.yMax]);
  // the box counts only while its near edge is within the range BTC reaches 8 times in 10 before the close (plan §10):
  // σ$ $4 and 24 s left reach 1.2816·4·√30 = $28.08 from BTC (the line ends at ptb + 10). A final-minute box $259–$396
  // above, or a wave 3 box $140 past BTC with 3:20 left, no longer squashes the line
  const box = (lo, hi, t = end - 24, sig = 4) => { const c = ST.chartOf(samples, M0, 'final', ptb, t, [], false, [], { waves: { target: [ptb + lo, ptb + hi] }, project: null }, sig); return [c.yMin - ptb, c.yMax - ptb]; };
  assert.deepEqual(box(259, 396), [-10, 15]); // left out: the range is the line's own
  assert.deepEqual(box(60, 70), [-10, 15]); // near edge $50 away: out (3 typical moves, the old rule, let it in)
  assert.deepEqual(box(30, 40), [-15, 50]); // near edge $20 away: top 40, bottom −7.20, pad 7.08
  assert.deepEqual([box(38, 45)[1], box(39, 45)[1]], [55, 15]); // near edge $28 counts, $29 does not
  // chart.box says which (the panel's steady scale lets a box's room go once it stops counting); no box: false
  const counted = (lo, hi) => ST.chartOf(samples, M0, 'final', ptb, end - 24, [], false, [], { waves: { target: [ptb + lo, ptb + hi] }, project: null }, 4).box;
  assert.deepEqual([counted(38, 45), counted(39, 45), ST.chartOf(samples, M0, 'live', ptb, start + 100.5).box], [true, false, false]);
  assert.deepEqual([box(-25, -18), box(-25, -18.5)], [[-35, 20], [-10, 15]]); // below BTC: the near edge is the top
  assert.deepEqual(box(0, 300), [-55, 350]); // BTC inside the box: always counts
  assert.deepEqual(box(259, 396, start + 100.5, 10), [-10, 15]); // 200 s left at σ$ $10 reach $181: $249 away is out
  assert.deepEqual(box(259, 396, start + 100.5, 20), [-70, 460]); // at σ$ $20 they reach $362: it counts
  assert.deepEqual(box(259, 396, end - 24, null), [-70, 460]); // no σ$ yet: no limit
  // no price to beat yet: the same rule around the mean of the line, so every point is inside and the ends are $5 steps from it
  const cn = ST.chartOf(samples, M0, 'live', null, start + 100.5), vn = cn.px.filter((x) => x != null), mn = vn.reduce((s, x) => s + x, 0) / vn.length;
  assert.ok(cn.yMin <= Math.min(...vn) && cn.yMax >= Math.max(...vn));
  near(((cn.yMax - mn) / 5) % 1, 0, 1e-6); near(((mn - cn.yMin) / 5) % 1, 0, 1e-6);
  // ETH keeps the symmetric range around the price to beat (or the line's mean) and ignores aids
  const E0 = parseMarket('cpceth-eth-updown-5m-2026-12-12-2210z'), ce = ST.chartOf(samples, E0, 'live', ptb, start + 100.5, [], false, [], aidsAt(500));
  near(ce.yMax - ptb, ptb - ce.yMin); near(ce.yMax - ptb, Math.max(1.25 * 10, ptb * 0.00015));
  const cen = ST.chartOf(samples, E0, 'live', null, start + 100.5);
  near((cen.yMax + cen.yMin) / 2, mn, 1e-6);
  const cp = ST.chartOf(samples, M0, 'pre', ptb, start - 30);
  assert.deepEqual([cp.t0, cp.t1, cp.step, cp.px.length], [start - 150, start, 1, 121]);
  assert.equal(ST.chartOf(samples, M0, 'settled', ptb, end + 30).px.length, 150);
  // the Up chance track lines up with px the same way (newest within 5 s, else null)
  const cu = ST.chartOf(samples, M0, 'live', ptb, start + 100.5, [], false, [{ t: start, up: 0.6 }, { t: start + 3, up: 0.7 }]);
  assert.deepEqual(cu.up.slice(0, 6), [0.6, 0.6, 0.7, 0.7, null, null]);
  assert.equal(cu.up.length, cu.px.length); assert.ok(ch.up.every((x) => x == null));

  // projected price to beat until avg[start−1] arrives
  m = model({ now: (start + 100) * 1000 });
  m.index.btc = { samples, avg: {}, sigma: 1e-4, okAt: m.now, fails: 0 };
  let st = ST.buildPanelState(m, m.ports[0]);
  assert.equal(st.index.projected, true); near(st.index.ptb, ptb - 3.05, 1e-6); assert.equal(st.chart.projected, true); // mean of start−60 … start−1
  m.index.btc.avg[start - 1] = ptb;
  st = ST.buildPanelState(m, m.ports[0]);
  assert.deepEqual([st.index.projected, st.index.ptb, st.index.leader, st.index.basis], [false, ptb, 'up', 'spot']); near(st.index.gap, 10); assert.ok(st.index.z > 0);
  // avgGap: the 60 s average (seconds 41–100) minus the line, as the page shows it. Seconds 41–43 hold second 39's
  // sample (≤ 4 s old), 44–47 have none, 48–100 their own: 56 seconds covered
  near(st.index.avgGap, (3 * 3.9 + (48 + 100) * 53 / 2 / 10) / 56, 1e-6);
  m.index.btc.samples = samples.filter((x) => x.t < start + 53);
  assert.equal(ST.buildPanelState(m, m.ports[0]).index.avgGap, null); // 12 seconds covered (41–43, 48–56), under 50
  // 5 s backfill samples then 1 s live samples weigh by the seconds they stand for: 29 s at +0, 31 s at +60
  m.index.btc.samples = [...[40, 45, 50, 55, 60, 65].map((s) => ({ t: start + s, px: ptb })), ...[...Array(31)].map((_, i) => ({ t: start + 70 + i, px: ptb + 60 }))];
  near(ST.buildPanelState(m, m.ports[0]).index.avgGap, 31, 1e-6);
  // final minute: the spot is $10 above the line but 40 s averaged $30 below, so the hero names the side on pace to win
  m.now = (end - 20) * 1000; m.index.btc.samples = [...samples, { t: end - 21, px: ptb + 10 }];
  m.lockSamples[M0.slug] = [...Array(60)].map((_, i) => (i < 40 ? ptb - 30 : null));
  st = ST.buildPanelState(m, m.ports[0]);
  assert.deepEqual([st.phase, st.index.leader, st.index.basis], ['final', 'down', 'close']); near(st.index.gap, (40 * -30 + 20 * 10) / 60, 1e-6);

  // aids (plan §3.1): BTC from the start on, read from the engine's per-slug cache, with the shipped record for the window's
  // length; the chart's range takes in the box. Null before the start and on ETH.
  {
    const am = model({ now: (start + 100) * 1000 });
    am.index.btc = { samples, avg: { [start - 1]: ptb }, sigma: 1e-4, okAt: am.now, fails: 0 };
    const wv = { pivots: [], wave: '3', target: [ptb + 60, ptb + 70], invalid: { px: ptb - 5, dir: 'below' }, tip: { target: 'x', waves: {} } };
    const rw = { n: 3527, hit: 0.5923, luck: 0.5929, from: '2026-10-13', to: '2026-12-12' }, rp = { n: 5637, right: 0.6984, market: 0.7458, from: '2026-10-13', to: '2026-12-12' };
    am.aids = { [M0.slug]: { t: start + 100, waves: wv, project: null } };
    am.aidRecords = { waves: { '5m': rw }, project: { '15m': rp } };
    const as = ST.buildPanelState(am, am.ports[0]);
    assert.deepEqual(as.aids, { waves: wv, project: null, record: { waves: rw, project: null } });
    assert.ok(as.chart.yMax >= ptb + 70);
    // σ$ reaches chartOf (1e-4 × BTC ≈ $4.8): a box $249 past BTC with 24 s left (reach $34) stays out of the range
    am.now = (end - 24) * 1000; am.aids[M0.slug].waves = { ...wv, target: [ptb + 259, ptb + 396] };
    assert.ok(ST.buildPanelState(am, am.ports[0]).chart.yMax < ptb + 259);
    am.now = (start + 100) * 1000; am.aids[M0.slug].waves = wv;
    delete am.aids; assert.deepEqual(ST.buildPanelState(am, am.ports[0]).aids, { waves: null, project: null, record: { waves: rw, project: null } });
    am.now = (start - 30) * 1000; assert.equal(ST.buildPanelState(am, am.ports[0]).aids, null);
    am.now = (start + 100) * 1000; am.index.eth = am.index.btc;
    assert.equal(ST.buildPanelState(am, { ...am.ports[0], url: 'cpceth-eth-updown-5m-2026-12-12-2210z' }).aids, null);
    // BTC 1h has no shipped record, so no aids (plan §0: every aid shows its record)
    assert.equal(ST.buildPanelState(am, { ...am.ports[0], url: 'https://polymarket.us/event/btc-updown-1h-2026-12-12-2200z' }).aids, null);
    // a deck port counts toward the watch set and live mode like a panel, but only on a window's page: elsewhere it shows
    // nothing and never follows a series
    am.ports = [{ id: 2, role: 'deck', url: M0.slug, visible: true, follow: 'btc-5m', open: false }];
    assert.deepEqual(ST.watchOf(am).slugs, [M0.slug]); assert.equal(ST.feedsOf(am).brti.status, 'live');
    am.ports[0].url = 'https://polymarket.us/portfolio';
    assert.deepEqual([ST.watchOf(am).slugs, ST.feedsOf(am).brti.status], [[], 'off']);
  }
  // the Finish score's live record: graded rows with a result, per window length; a score of 50 leans nowhere
  {
    const g = (horizon, side, score, marketUp, upWon) => ({ slug: `s${++seq}`, horizon, at: 0, finish: { side, score, marketUp, live: true, v: 2 }, upWon });
    const fr = ST.finishRecord([g('15m', 'up', 70, 0.6, 1), g('15m', 'down', 64, 0.7, 1), g('15m', 'up', 58, 0.6, 0), g('15m', 'up', 50, 0.9, 1), g('15m', 'up', 80, 0.5, null), g('5m', 'down', 61, 0.5, 0)]);
    assert.deepEqual(fr, { '5m': { n: 1, right: 1, market: 0 }, '15m': { n: 3, right: 0.3333, market: 0.6667 } });
    assert.equal(ST.finishRecord([{ ...g('5m', 'up', 70, 0.5, 1), finish: { side: 'up', score: 70, marketUp: 0.5, live: true } }])['5m'].n, 0); // the old needle's grades
    assert.deepEqual(ST.finishRecord([]), { '5m': { n: 0, right: null, market: null }, '15m': { n: 0, right: null, market: null } });
  }

  // feeds thresholds
  const T = (start + 100) * 1000, F = (over) => ST.feedsOf(model({ now: T, ...over }));
  const idx = (age) => ({ btc: { samples: [], avg: {}, sigma: null, okAt: T - age, fails: 0 } });
  assert.deepEqual([5000, 5001, 15000, 15001].map((a) => F({ index: idx(a) }).brti.status), ['live', 'stale', 'stale', 'down']);
  const hidden = [{ ...model({ now: T }).ports[0], visible: false }]; // 5 s polling: thresholds 10 s / 20 s
  assert.deepEqual([10000, 10001, 20000, 20001].map((a) => F({ index: idx(a), ports: hidden }).brti.status), ['live', 'stale', 'stale', 'down']);
  assert.deepEqual(ST.feedsOf(model({ now: (end + 5) * 1000, ws: { status: 'open', lastMsgAt: 0 } })).book, { status: 'off', ageMs: null }); // ended window
  assert.equal(ST.feedsOf(model({ now: (start - 1) * 1000 })).book.status, 'off'); // not trading yet: trading opens at the start
  assert.equal(ST.feedsOf(model({ now: start * 1000 })).book.status, 'live');
  const bk = (age) => ({ [M0.slug]: { ...book(0.54, 0.55), at: T - age } });
  assert.deepEqual([10000, 10001, 30000, 30001].map((a) => F({ books: bk(a) }).book.status), ['live', 'stale', 'stale', 'down']);
  assert.equal(F({ books: bk(0), ws: { status: 'connecting', lastMsgAt: 0 } }).book.status, 'down');
  // the book ages per slug: recorded BTC books keep the socket busy while an ETH panel's market is silent
  const eth = parseMarket('cpceth-eth-updown-5m-2026-12-12-2210z'), ethPort = [{ id: 1, role: 'panel', url: eth.slug, visible: true, follow: 'eth-5m' }];
  const fresh = { status: 'open', lastMsgAt: T, attempts: 0 }, btcBook = { [M0.slug]: { ...book(0.54, 0.55), at: T } };
  assert.equal(ST.feedsOf(model({ now: T, ports: ethPort, ws: fresh, books: { ...btcBook, [eth.slug]: { ...book(0.5, 0.51), at: (start + 60) * 1000 } } }), eth).book.status, 'down');
  assert.deepEqual(ST.feedsOf(model({ now: (start + 5) * 1000, ports: ethPort, ws: { ...fresh, lastMsgAt: (start + 5) * 1000 - 2000 } }), eth).book, { status: 'live', ageMs: 2000 }); // no ETH row yet
  assert.equal(ST.feedsOf(model({ now: (start + 11) * 1000, ports: ethPort, ws: { ...fresh, lastMsgAt: (start + 11) * 1000 } }), eth).book.status, 'down');
  const ff = (age) => ({ okAt: T - age, intervalMs: 30000, fails: 0 });
  assert.deepEqual([65000, 65001].map((a) => F({ fillsFeed: ff(a) }).fills.status), ['live', 'stale']);
  assert.equal(F({ fillsFeed: { ...ff(0), fails: 5 } }).fills.status, 'down');
  assert.equal(F({ key: 'none' }).fills.status, 'off');
  const odds = (age) => ({ [M0.slug]: { upAsk: 0.55, downAsk: 0.46, at: T - age } });
  assert.deepEqual([180000, 180001].map((a) => F({ key: 'none', odds: odds(a) }).book), [{ status: 'delayed', ageMs: 180000 }, { status: 'stale', ageMs: 180001 }]);
  assert.deepEqual(F({ ports: [] }), { brti: { status: 'off', ageMs: null }, book: { status: 'off', ageMs: null }, fills: { status: 'live', ageMs: 0 } });

  // sides: from a book, with 0 offers, with 0 bids, and from the 1-minute odds
  m = model({ now: (start + 166) * 1000 });
  m.books[M0.slug] = { bids: [{ px: 0.54, qty: 50 }], offers: [{ px: 0.55, qty: 50 }], at: m.now - 400 };
  let sd = ST.sidesOf(m, M0, 'live');
  assert.deepEqual([sd.up.ask, sd.up.bid, sd.down.ask, sd.down.bid, sd.up.source, sd.up.ageMs], [0.55, 0.54, 0.46, 0.45, 'ws', 400]);
  near(sd.up.fee, fee(0.55, TH)); near(sd.up.allIn, 0.55 + fee(0.55, TH)); near(sd.up.feeShare, TH * 0.45);
  assert.equal(sd.up.hist.scope, lookup(rates, 'btc', '5m', 134, 0.55).scope);
  m.books[M0.slug].offers = [];
  sd = ST.sidesOf(m, M0, 'live');
  assert.deepEqual([sd.up.ask, sd.up.fee, sd.up.allIn, sd.up.feeShare, sd.up.hist, sd.down.bid, sd.down.ask], [null, null, null, null, null, null, 0.46]);
  m.books[M0.slug] = { bids: [], offers: [{ px: 0.55, qty: 5 }], at: m.now };
  sd = ST.sidesOf(m, M0, 'live');
  assert.deepEqual([sd.down.ask, sd.down.fee, sd.up.bid, sd.down.bid], [null, null, null, 0.45]);
  m = model({ now: (start + 166) * 1000, key: 'none', ws: { status: 'off', lastMsgAt: 0 }, odds: { [M0.slug]: { upAsk: 0.55, downAsk: 0.46, at: (start + 166) * 1000 - 64000 } } });
  sd = ST.sidesOf(m, M0, 'live');
  assert.deepEqual([sd.up.ask, sd.up.bid, sd.down.ask, sd.down.bid, sd.up.source, sd.up.ageMs, sd.up.you], [0.55, 0.54, 0.46, 0.45, 'history', 64000, null]);
  assert.equal(ST.sidesOf(m, M0, 'settling'), null);
  assert.equal(ST.sidesOf(model({ now: m.now }), M0, 'live'), null);
  // you: your record for this setup, only from n 20
  m = model({ now: (start + 166) * 1000 });
  m.books[M0.slug] = { ...book(0.54, 0.55), at: m.now };
  m.setupStats = { 'btc-5m': { 'coinflip-middle': { n: 19, net: 4 } } };
  assert.deepEqual(ST.sidesOf(m, M0, 'live').up.you, { n: 19, net: 4, key: 'coinflip-middle' });
  m.setupStats = {};
  assert.deepEqual(ST.sidesOf(m, M0, 'live').up.you, { n: 0, net: 0, key: 'coinflip-middle' });

  // tape: non-crypto skipped, open first, tapeTotal counts the rest
  const many = [...Array(14)].map((_, i) => win(i));
  m = model({ now: (S0 + 14 * 300) * 1000, bets: betsOf([...many, trade({ start: S0 + 14 * 300 - 100, slug: 'nba-lal-bos-2026-12-12' }), trade({ start: S0 + 14 * 300, at: 0 })]) });
  st = ST.buildPanelState(m, m.ports[0]);
  assert.equal(st.tape.length, 12); assert.equal(st.tapeTotal, 15); assert.equal(st.tape[0].status, 'open');
  assert.ok(st.tape.every((t) => t.asset === 'btc')); assert.deepEqual(Object.keys(st.tape[1]), ['slug', 't0', 'asset', 'horizon', 'side', 'entry', 'exit', 'status', 'net', 'sellNow', 'fees', 'flags']);
  near(st.tape[1].exit, 0.6);
  const unres = model({ now: (S0 + 2400) * 1000, bets: betsOf([trade({ start: S0 })]) });
  assert.equal(ST.buildPanelState(unres, unres.ports[0]).tape[0].status, 'unresolved');

  // Results Log: the window happening now first (live), then finished windows; win / loss after fees, open (no result yet), none
  {
    const W = M0.start, past = [trade({ start: W - 300, won: true }), trade({ start: W - 900, won: false }), trade({ start: W - 1200, exit: 0.01 }), trade({ start: W - 1500 })];
    const lm = model({ now: (W + 100) * 1000, bets: betsOf(past) });
    let lg = ST.logOf(lm, M0, W + 100);
    assert.equal(lg.length, 10); assert.equal(lg[0].start, W); assert.deepEqual([lg[0].live, lg[1].live, lg[0].r], [true, false, 'none']); // no bet yet: hollow
    assert.deepEqual(lg.slice(1, 7).map((x) => x.r), ['win', 'none', 'loss', 'loss', 'open', 'none']); // a sale near $0 is a loss
    assert.equal(lg[2].net, null);
    // a bet held in this window: what selling now nets after fees (the holding card's figure), every tick
    const lh = model({ now: (W + 100) * 1000, bets: betsOf([...past, trade({ start: W, entry: 0.5, qty: 10, at: 20 })]) });
    lh.books[M0.slug] = { ...book(0.6, 0.62), at: lh.now };
    lg = ST.logOf(lh, M0, W + 100);
    const pc = ST.buildPanelState(lh, lh.ports[0]).position.sellNow.net;
    assert.deepEqual([lg[0].r, lg[0].held], ['win', true]); near(lg[0].net, pc);
    lh.books[M0.slug] = { ...book(0.4, 0.42), at: lh.now }; lg = ST.logOf(lh, M0, W + 100);
    assert.equal(lg[0].r, 'loss'); assert.ok(lg[0].net < 0);
    lh.ws.lastMsgAt = 0; lh.ws.status = 'off'; assert.deepEqual([ST.logOf(lh, M0, W + 100)[0].r, ST.logOf(lh, M0, W + 100)[0].net], ['open', null]); // no price: filled, never hollow
    // sold in this window: the realised net after fees; after the window it is a normal finished box
    const ls = model({ now: (W + 200) * 1000, bets: betsOf([trade({ start: W, entry: 0.53, qty: 8, at: 60, exit: 0.82, exitAt: 120, fee: 0.045 })]) });
    lg = ST.logOf(ls, M0, W + 200); assert.deepEqual([lg[0].r, lg[0].held, lg[0].live], ['win', false, true]); near(lg[0].net, 2.23);
    lg = ST.logOf(ls, M0, W + 310); assert.deepEqual([lg[0].start, lg[0].r, lg[1].r, lg[1].live], [W + 300, 'none', 'win', false]);
  }
  // one side of the book quoted: the chance comes from the price that exists (Up ask 1¢ -> 1%, as Polymarket shows)
  {
    const lp = fixtureModel('lopsided'), st = ST.buildPanelState(lp, lp.ports[0]);
    assert.deepEqual([st.sides.up.ask, st.sides.up.bid, st.sides.down.ask, st.sides.down.bid], [0.01, null, null, 0.99]);
    assert.equal(ST.upChanceOf(ST.sidesOf(lp, st.market, 'pre')?.up), 0.01); // the engine's per-second Up chance for the chart hover
    assert.deepEqual([st.log[0].r, st.log[0].live], ['win', true]); near(st.log[0].net, 2.23);
    const hb = trade({ start: M0.start, side: 'down', entry: 0.9, qty: 5, at: 30 }), mh = model({ now: (M0.start + 150) * 1000, bets: betsOf([hb]) });
    assert.equal(P.positionOf(mh.bets[0], { bids: [], offers: [{ px: 0.01, qty: 500 }], at: 0 }, TH, { bookLive: true }).winOdds, 0.99); // holding Down, only its bid quoted
  }
  // every fixture name: a synthetic model built to that state gives the same deep key set as dev/fixtures.json
  const fixturesPath = path.join(HERE, '../dev/fixtures.json');
  const states = fixtureStates();
  if (!fs.existsSync(fixturesPath)) console.log('  (skip: dev/fixtures.json not written yet)');
  else {
    const fx = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));
    const shape = (a, b, p) => {
      if (Array.isArray(a) && Array.isArray(b)) { if (a.length && b.length) shape(a[0], b[0], `${p}[0]`); return; }
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return;
      assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `keys of ${p}`);
      for (const k of Object.keys(a)) shape(a[k], b[k], `${p}.${k}`);
    };
    const NULLABLE = ['index', 'chart', 'aids', 'lockIn', 'sides', 'value', 'position', 'result', 'cooldown', 'bars', 'stop', 'brk', 'session'];
    for (const [name, s] of Object.entries(states)) {
      const f = fx[name];
      assert.ok(f, `fixture ${name}`);
      shape(s, f, name);
      for (const k of NULLABLE) assert.equal(s[k] === null, f[k] === null, `${name}.${k} null-ness`);
      assert.deepEqual([s.mode, s.phase, s.key, s.verdict.id, s.verdict.tier], [f.mode, f.phase, f.key, f.verdict.id, f.verdict.tier], name);
    }
    assert.deepEqual(Object.keys(states).sort(), Object.keys(fx).sort());
  }
  // the dashboard state has exactly the G4 keys
  const dashPath = path.join(HERE, '../dev/dashboard-fixture.json');
  const ds = ST.buildDashState(fixtureModel('holding'));
  assert.deepEqual(Object.keys(ds), ['v', 'now', 'key', 'feeds', 'verdict', 'bars', 'stop', 'brk', 'cooldown', 'today', 'session', 'theta', 'open', 'panelVisible', 'balance', 'gatewayPaused', 'clockOffsetMs', 'audioBlocked', 'dataVersion', 'rec', 'whales', 'learned']);
  assert.equal(ds.open.length, 1); assert.equal(ds.open[0].status, 'open'); assert.equal(ds.panelVisible, true);
  if (fs.existsSync(dashPath)) assert.deepEqual(Object.keys(ds).sort(), Object.keys(JSON.parse(fs.readFileSync(dashPath, 'utf8')).state).sort());
  console.log('state ok');
}

// Synthetic models for the 17 panel fixtures (spec G4), around the canonical BTC 5m 5:10 PM window.
function fixtureModel(name) {
  const { start, end, slug } = M0, ptb = 47976.47;
  const now = { pre: start - 47, final: end - 41, finalHolding: end - 41, settling: end + 3, settled: end + 48, cooldown: end + 48, lopsided: start + 150 }[name] ?? start + 166;
  const history = [loss(7), win(8), loss(9, { at: 30 }), win(10), loss(11)]; // today, earlier in this session
  const held = trade({ start, side: 'down', entry: 0.3, fee: 0.15, at: 60, won: name === 'cooldown' ? false : name === 'settled' ? true : null });
  const holding = ['holding', 'finalHolding', 'settling', 'stopHolding', 'settled', 'cooldown'].includes(name);
  const lost = (qty) => trade({ start: S0 + 1800, qty, won: false }); // a held loss just before the session's history
  const trades = { noKey: [], caution: [win(8), loss(9), loss(10)], warning: [lost(22.6), ...history], stop: [lost(28.4), ...history], stopHolding: [lost(28.4), ...history, held], cooldown: [loss(9), win(10), win(11), held],
    lopsided: [...history, trade({ start, side: 'down', entry: 0.53, qty: 8, at: 60, exit: 0.82, exitAt: 120, fee: 0.045 })] }[name]
    ?? [...history, ...(holding ? [held] : [])];
  const m = model({ now: now * 1000, bets: betsOf(trades), key: name === 'noKey' ? 'none' : name === 'limited' ? 'limited' : 'ok' });
  m.ports[0].url = name === 'follow' ? 'https://polymarket.us/hub/crypto-commodities?tab=5m' : `https://polymarket.us/event/${M0.pageSlug}`;
  const samples = [];
  for (let t = start - 400; t <= Math.min(now, end + 60); t++) samples.push({ t, px: ptb + 20 * Math.sin(t / 30) + (t > start ? 25 : 0) });
  m.index.btc = { samples, avg: now >= start ? { [start - 1]: ptb } : {}, sigma: 1e-4, okAt: m.now - (name === 'stale' ? 9000 : 600), fails: 0 };
  m.books[slug] = { bids: [{ px: 0.54, qty: 80 }, { px: 0.53, qty: 40 }], offers: [{ px: 0.55, qty: 60 }], at: m.now - 400 };
  if (name === 'lopsided') m.books[slug] = { bids: [], offers: [{ px: 0.01, qty: 500 }], at: m.now - 400 }; // Up at 1¢, nobody bids Up
  m.ws.lastMsgAt = m.now - 400;
  if (name === 'noKey') { m.ws = { status: 'off', lastMsgAt: 0 }; m.odds[slug] = { upAsk: 0.55, downAsk: 0.46, at: m.now - 64000 }; }
  if (name === 'limited') { m.signed.stopped = true; m.odds[slug] = { upAsk: 0.55, downAsk: 0.46, at: m.now - 20000 }; }
  if (name.startsWith('final')) m.lockSamples[slug] = [...Array(60)].map((_, i) => (i < 19 ? ptb + 10 : null));
  if (name === 'settled' || name === 'cooldown') m.results[slug] = { upWon: name === 'settled' ? 0 : 1, closeAvg: ptb + (name === 'settled' ? -18.4 : 12), ptb, official: true };
  m.setupStats = S.setupStats(m.bets);
  if (name === 'value') m.settings = withDefaults({ ...m.settings, value: { '5m': { on: true, minMins: 1, maxGap: 150, minOdds: 55 } } }); // Up 55%: a hit
  run(m);
  if (name === 'brk') act(m, { action: 'break', minutes: 15, market: M0 });
  return m;
}
function fixtureStates() {
  const names = ['noKey', 'limited', 'follow', 'pre', 'flat', 'holding', 'final', 'finalHolding', 'settling', 'settled', 'cooldown', 'stale', 'caution', 'warning', 'stop', 'stopHolding', 'brk', 'lopsided', 'value'];
  return Object.fromEntries(names.map((n) => { const m = fixtureModel(n); return [n, ST.buildPanelState(m, m.ports[0])]; }));
}

// ---------- alerts ----------
{
  const io = () => {
    const log = { play: [], notify: [], flash: [] };
    return { log, play: (id, gain) => log.play.push([id, gain]), notify: (n) => log.notify.push(n), flash: (id, tier) => log.flash.push([id, tier]), anyPanelVisible: false };
  };
  const { start, end, slug } = M0;
  // target_hit: once per slug and target value
  const m = model({ now: (start + 100) * 1000, bets: betsOf([trade({ start, side: 'down', entry: 0.3, fee: 0.15 })]) });
  m.settings = withDefaults({ ...m.settings, target: { mode: 'price', price: 50 } }); // targets start at 50 cents here
  m.books[slug] = { ...book(0.4, 0.42), at: m.now }; // Down bid 58¢ ≥ the default 50¢ target
  let f = A.detect(m);
  assert.deepEqual(f.map((x) => x.alertId), ['target_hit']); assert.equal(f[0].title, 'BTC 5m · target 50¢'); assert.match(f[0].message, /^Bid 58¢ · sell now \+\$/);
  assert.equal(A.detect(m).length, 0);
  m.targets[slug] = 0.55; assert.deepEqual(A.detect(m).map((x) => x.alertId), ['target_hit']);
  // final_minute only while holding, once
  m.now = (end - 50) * 1000; m.ws.lastMsgAt = m.books[slug].at = m.now; assert.deepEqual(A.detect(m).map((x) => x.alertId), ['final_minute']); assert.equal(A.detect(m).length, 0);
  const flat = model({ now: (end - 50) * 1000, bets: betsOf([win(0)]) });
  assert.equal(A.detect(flat).length, 0);
  // settled: one neutral alert for a win or a loss, only for a market seen held
  for (const won of [true, false]) {
    const x = model({ now: (start + 100) * 1000, bets: betsOf([trade({ start })]) });
    A.detect(x);
    x.bets = betsOf([trade({ start, won })]); x.now = (end + 10) * 1000;
    f = A.detect(x);
    assert.deepEqual(f.map((y) => [y.alertId, y.title]), [['settled', 'BTC 5m 5:10 PM ET']]); assert.match(f[0].message, won ? /^Up won · you \+\$/ : /^Down won · you −\$/);
  }
  assert.equal(A.ALERTS.settled.notes.length, 1);
  // stale: holding and the book stale, once per episode
  const s = model({ now: (start + 100) * 1000, bets: betsOf([trade({ start })]), books: { [slug]: { ...book(0.54, 0.55), at: (start + 100) * 1000 - 12000 } } });
  s.targets[slug] = 0.9;
  f = A.detect(s); assert.deepEqual(f.map((x) => [x.alertId, x.message]), [['stale', 'Share prices 12s old while you hold a bet']]);
  assert.equal(A.detect(s).length, 0);
  s.books[slug].at = s.now; A.detect(s); s.books[slug].at = s.now - 40000;
  assert.deepEqual(A.detect(s).map((x) => x.message), ['Share prices offline while you hold a bet']);
  // a hidden panel in its last 90 s also watches the next window, whose pre-open book can sit quiet: the held window's own
  // live book still fires the target, and the next window's quiet book is not "stale while you hold"
  const nx = model({ now: (end - 50) * 1000, bets: betsOf([trade({ start, side: 'down', entry: 0.3, fee: 0.15 })]) });
  nx.ports[0].visible = false; nx.settings = withDefaults({ ...nx.settings, target: { mode: 'price', price: 50 } });
  nx.books[slug] = { ...book(0.4, 0.42), at: nx.now };
  nx.books[slugOf('btc', '5m', end)] = { ...book(0.5, 0.51), at: nx.now - 40000 };
  assert.equal(ST.feedsOf(nx).book.status, 'live'); // the next window has not started, so its quiet book is not counted
  assert.deepEqual(A.detect(nx).map((x) => x.alertId), ['target_hit', 'final_minute']);

  // tones: guard gain never below the 0.3 volume floor
  const quiet = withDefaults({ volume: 0 });
  near(A.toneGain('guard_stop', quiet), 0.36 * 0.3); near(A.toneGain('guard_warning', quiet), 0.28 * 0.3); assert.equal(A.toneGain('target_hit', quiet), 0);
  near(A.toneGain('settled', withDefaults({ volume: 0.5 })), 0.12);
  // dispatch: visible-panel rule, toggles, sticky Stop, one warning notification per rule per session
  const fire = (alertId, ruleId = alertId, tier = 'warning') => ({ alertId, ruleId, tier, key: `${ruleId}:k`, title: 'T', message: 'M', pageSlug: 'p' });
  const d = model({ now: (S0 + 200) * 1000, bets: betsOf([loss(0)]) });
  let x = io(); x.anyPanelVisible = true;
  A.dispatch(['final_minute', 'settled', 'stale', 'target_hit', 'guard_warning', 'guard_stop', 'reality_check'].map((id) => fire(id)), { ...d, settings: withDefaults({ alerts: { final_minute: true, settled: true } }) }, x);
  assert.deepEqual(x.log.play.map((p) => p[0]), ['target_hit', 'guard_warning', 'guard_stop', 'reality_check']);
  assert.deepEqual(x.log.notify.map((n) => [n.id, n.sticky]), [['guard_stop:k', true]]); // a visible panel: only the Stop notifies
  assert.equal(x.log.flash.length, 7);
  x = io();
  A.dispatch([fire('final_minute'), fire('settled'), fire('target_hit')], d, x); // final_minute and settled are off by default
  assert.deepEqual(x.log.play.map((p) => p[0]), ['target_hit']); assert.equal(x.log.notify.length, 1);
  A.dispatch([fire('guard_stop')], { ...d, settings: withDefaults({ alerts: { guard_stop: false }, notifications: false }) }, x);
  assert.equal(x.log.play.at(-1)[0], 'guard_stop'); assert.equal(x.log.notify.at(-1).sticky, true);
  x = io();
  A.dispatch([fire('guard_warning', 'revenge'), fire('guard_warning', 'revenge'), fire('guard_warning', 'streak')], d, x);
  assert.equal(x.log.play.length, 3); assert.deepEqual(x.log.notify.map((n) => n.id), ['revenge:k', 'streak:k']);
  x = io(); A.dispatch([fire('guard_warning', 'past_limit')], { ...d, settings: withDefaults({ notifications: false }) }, x);
  assert.equal(x.log.notify.length, 0); assert.equal(x.log.play.length, 1);
  // test(): plays and notifies whatever the visibility
  x = io(); x.anyPanelVisible = true; A.test('settled', d, x);
  assert.deepEqual([x.log.play[0][0], x.log.notify[0].title], ['settled', 'BTC 5m 5:10 PM ET']);
  // playTone schedules every note on the given context
  const calls = [];
  const param = () => ({ setValueAtTime: (...a) => calls.push(['set', ...a]), linearRampToValueAtTime: (...a) => calls.push(['lin', ...a]), exponentialRampToValueAtTime: (...a) => calls.push(['exp', ...a]) });
  const ctx = { currentTime: 1, destination: {}, createOscillator: () => ({ frequency: {}, connect: (n) => n, start: (t) => calls.push(['start', t]), stop: () => {} }), createGain: () => ({ gain: param(), connect: (n) => n }) };
  A.playTone(ctx, 'guard_stop', 0.1);
  assert.equal(calls.filter((c) => c[0] === 'start').length, 6);
  near(calls.filter((c) => c[0] === 'start')[3][1], 1.01 + 1.08);
  assert.ok(calls.filter((c) => c[0] === 'exp').every((c) => c[1] === 0.0001));
  console.log('alerts ok');
}

// ---------- value snipe ----------
{
  const { start, end, slug } = M0, ptb = 50000;
  // a live 5m window, `secs` left: BTC `gap` from the start price, the Up book bid/ask; 5m rule 2 min · $100 · 67%
  const at = (secs, { bid = 0.66, ask = 0.68, gap = 40, value = {}, bets = [] } = {}) => {
    const m = model({ now: (end - secs) * 1000, bets: betsOf(bets) });
    m.settings = withDefaults({ ...m.settings, value: { '5m': { on: true, minMins: 2, maxGap: 100, minOdds: 67 }, ...value } });
    m.index.btc = { samples: [{ t: end - secs, px: ptb + gap }], avg: { [start - 1]: ptb }, sigma: 1e-4, okAt: m.now, fails: 0 };
    m.books[slug] = { bids: [{ px: bid, qty: 10 }], offers: [{ px: ask, qty: 10 }], at: m.now };
    m.ws.lastMsgAt = m.now;
    run(m);
    return m;
  };
  const V = (m) => ST.valueFor(m, M0);
  // the indicators judge the underdog, or the side held in this window until it is sold out
  const lit = (bets) => { const m = at(200, { bets }); m.lightUp = { ichimoku: [1, 1, 1] }; const L = V(m).lights; return [L.side, L.mine, L.lights[0].lit]; };
  assert.deepEqual(lit([]), ['down', false, false]); // Up is the favourite: judged for Down, and an Up trend does not back it
  assert.deepEqual(lit([trade({ start, at: 10 })]), ['up', true, true]); // holding Up
  assert.deepEqual(lit([trade({ start, at: 10, exit: 0.7, exitAt: 50 })]), ['down', false, false]); // sold out: the underdog again
  let v = V(at(200));
  assert.deepEqual([v.side, v.odds, v.minOdds, v.heat, v.secsLeft, v.minSecs, v.timeOk, v.gap, v.maxGap, v.rangeOk, v.hit, v.quiet], ['up', 0.67, 0.67, 1, 200, 120, true, 40, 100, true, true, null]);
  v = V(at(200, { bid: 0.30, ask: 0.32, gap: -60 })); assert.deepEqual([v.side, v.odds, v.hit], ['down', 0.69, true]); // Down the favourite
  v = V(at(200, { bid: 0.58, ask: 0.60 })); assert.deepEqual([v.odds, v.hit], [0.59, false]); near(v.heat, 0.09 / 0.17);
  v = V(at(200, { bid: 0.49, ask: 0.50 })); assert.equal(v.heat, 0); // a coin flip is cold
  v = V(at(120)); assert.deepEqual([v.timeOk, v.hit], [false, false]); // "more than": exactly 2:00 left fails
  v = V(at(200, { gap: -101 })); assert.deepEqual([v.rangeOk, v.hit], [false, false]);
  v = V(at(200, { gap: 100 })); assert.equal(v.rangeOk, true);
  assert.equal(V(at(50)), null); // final minute
  assert.equal(V(at(200, { value: { '5m': { on: false } } })), null); // switched off for 5m
  assert.equal(ST.valueFor(at(200), parseMarket(slugOf('eth', '5m', start))), null); // BTC only
  const cool = { bets: [trade({ start, entry: 0.5, exit: 0.4, at: 10, exitAt: 80 })] }; // a loss 20 s ago: the cool-down
  assert.equal(V(at(200, cool)).quiet, 'cool-down');
  assert.equal(V(at(200, { ...cool, value: { quiet: false } })).quiet, null);
  // the panel state carries it; off by default for 5m
  assert.equal(ST.buildPanelState(at(200), { role: 'panel', url: M0.slug }).value.hit, true);
  const d = at(200); d.settings = withDefaults({}); assert.equal(ST.buildPanelState(d, { role: 'panel', url: M0.slug }).value, null);

  // alert: on entry, again after dropping out and coming back, at most once a minute per window; never while muted
  const m = at(200);
  let f = A.detect(m).filter((x) => x.alertId === 'value_buy');
  assert.deepEqual(f.map((x) => [x.title, x.message, x.pageSlug]), [['BTC 5m · value buy', 'Up 67% · 3:20 left · BTC $40 above the price to beat', M0.pageSlug]]);
  assert.equal(A.detect(m).filter((x) => x.alertId === 'value_buy').length, 0);
  m.books[slug] = { bids: [{ px: 0.30, qty: 10 }], offers: [{ px: 0.32, qty: 10 }], at: m.now };
  assert.equal(A.detect(m).filter((x) => x.alertId === 'value_buy').length, 0); // Down the favourite inside the minute: quiet
  {
    // 1-minute rule here, so the window stays inside it for the whole run
    const r = at(250, { value: { '5m': { on: true, minMins: 1, maxGap: 100, minOdds: 67 } } });
    const step = (dt, bid = 0.66, ask = 0.68) => {
      r.now += dt * 1000;
      r.books[slug] = { bids: [{ px: bid, qty: 10 }], offers: [{ px: ask, qty: 10 }], at: r.now };
      r.ws.lastMsgAt = r.index.btc.okAt = r.now; r.index.btc.samples = [{ t: Math.floor(r.now / 1000), px: ptb + 40 }];
      return A.detect(r).filter((x) => x.alertId === 'value_buy').length;
    };
    assert.deepEqual([step(0), step(1), step(1, 0.58, 0.60), step(1), step(58), step(61)], [1, 0, 0, 0, 1, 0]);
    // fires · holds: quiet · drops out · back within the minute: waits · minute up, still in: fires · stays in: quiet
    assert.deepEqual([step(1, 0.58, 0.60), step(1)], [0, 1]); // out and back over a minute after the last chime: at once
  }
  assert.equal(A.detect(at(200, cool)).filter((x) => x.alertId === 'value_buy').length, 0);
  const none = at(200); none.ports = []; assert.equal(A.detect(none).filter((x) => x.alertId === 'value_buy').length, 0);
  const lim = at(200); lim.signed.stopped = true; lim.odds[slug] = { upAsk: 0.68, downAsk: 0.34, at: lim.now - 1000 }; // public odds only
  assert.equal(V(lim).hit, true); assert.equal(A.detect(lim).filter((x) => x.alertId === 'value_buy').length, 0);
  // dispatch: plays with the panel in view; its switch silences it
  const io = () => { const log = { play: [], notify: [] }; return { log, play: (id) => log.play.push(id), notify: (n) => log.notify.push(n), flash: () => {}, anyPanelVisible: true }; };
  let x = io(); A.dispatch(f, m, x); assert.deepEqual([x.log.play, x.log.notify.length], [['value_buy'], 0]);
  x = io(); A.dispatch(f, { ...m, settings: withDefaults({ alerts: { value_buy: false } }) }, x); assert.equal(x.log.play.length, 0);

  // whale signal: once per window, side and agreement while it can still be copied as tested (90 s from the whale's
  // bet); never for two kinds pointing opposite ways, nor while a cool-down shows unless asked
  {
    const sig = (mm, o = {}) => ({ side: 'up', at: mm.now / 1000 - 20, ask: 0.63, what: 'A top bettor bought $340 of Up at 61¢.', short: 'A top bettor bought $340 of Up at 61¢', also: null, rec: { two: false }, ...o });
    const WH = (mm, s, other = null) => { if (s) mm.whale = { [slug]: { sig: s, other } }; return A.detect(mm).filter((y) => y.alertId === 'whale_signal'); };
    const w = at(200);
    assert.deepEqual(WH(w, sig(w)).map((y) => [y.title, y.message, y.pageSlug]), [['BTC 5m · whale signal', 'Buy Up now at 63¢ and hold it until the window ends. A top bettor bought $340 of Up at 61¢.', M0.pageSlug]]);
    assert.equal(WH(w).length, 0);
    assert.deepEqual(WH(w, sig(w, { also: '5 wallets bet on Up too.', rec: { two: true } })).map((y) => [y.title, y.message]),
      [['BTC 5m · two whale signals agree', 'Buy Up now at 63¢ and hold it until the window ends. A top bettor bought $340 of Up at 61¢. 5 wallets bet on Up too.']]);
    const late = at(200); assert.equal(WH(late, sig(late, { at: late.now / 1000 - 91 })).length, 0);
    const mix = at(200); assert.equal(WH(mix, sig(mix), sig(mix, { side: 'down' })).length, 0);
    const q = at(200, cool); assert.equal(WH(q, sig(q)).length, 0);
    const loud = at(200, cool); loud.settings = withDefaults({ ...loud.settings, whales: { quiet: false } }); assert.equal(WH(loud, sig(loud)).length, 1);
    x = io(); A.dispatch(WH(at(200), sig(w)), m, x); assert.deepEqual(x.log.play, ['whale_signal']);
    x = io(); A.dispatch(WH(at(200), sig(w)), { ...m, settings: withDefaults({ alerts: { whale_signal: false } }) }, x); assert.equal(x.log.play.length, 0);
    assert.deepEqual(withDefaults({ whales: { fade: false } }).whales, { top: true, favorite: true, agree: true, fade: false, quiet: true });
  }

  // settings: defaults, partial merge, validation
  assert.deepEqual(withDefaults({}).value, { '5m': { on: false, minMins: 3, maxGap: 100, minOdds: 67 }, '15m': { on: true, minMins: 9, maxGap: 150, minOdds: 67 }, quiet: true });
  assert.deepEqual(withDefaults({ value: { '15m': { minOdds: 70 } } }).value['15m'], { on: true, minMins: 9, maxGap: 150, minOdds: 70 });
  assert.equal(setValueRule({}, '15m', 'minOdds', '70').value['15m'].minOdds, 70);
  assert.equal(setValueRule({}, '15m', 'minMins', 9.4).value['15m'].minMins, 9);
  assert.equal(setValueRule({}, '5m', 'on', true).value['5m'].on, true);
  for (const [hz, k, val] of [['15m', 'minMins', 15], ['5m', 'minMins', 5], ['15m', 'maxGap', ''], ['15m', 'minOdds', 50], ['15m', 'minOdds', 'x']]) {
    assert.throws(() => setValueRule({}, hz, k, val), /^Error: Enter a whole number from/, `${hz} ${k} ${val}`);
  }
  console.log('value ok');
}

// ---------- real account history (local only; aggregates, never copied) ----------
{
  const file = path.resolve(HERE, '../../data/activities-fixture.json');
  // expected values live next to the real history, outside the extension (no personal data in this folder)
  const expectFile = path.resolve(HERE, '../../data/real-history-expect.json');
  if (fs.existsSync(file) && fs.existsSync(expectFile)) {
    const X = JSON.parse(fs.readFileSync(expectFile, 'utf8'));
    const { fills, resolutions } = normalizeActivities(JSON.parse(fs.readFileSync(file, 'utf8')));
    const bets = S.tagBets(buildBets(fills, resolutions), LIMITS);
    const ct = (t) => S.costOfTilt(bets, t).tagged;
    assert.equal(ct('afterStreak').n, X.afterStreak.n); near(ct('afterStreak').net, X.afterStreak.net, 0.005);
    const ce = S.setupStats(bets)['btc-5m']['cheap-early'];
    assert.equal(ce.n, X.cheapEarlyBtc5m.n); near(ce.net, X.cheapEarlyBtc5m.net, 0.005);
    const sug = S.suggestLimits(bets);
    assert.equal(sug.lossLimit, X.lossLimit); near(sug.basis.medianLosingDay, X.medianLosingDay, 0.005);
    near(S.effectiveTheta(fills).value, X.theta, 0.002); // every real fill is in the new-account week, so the default
    const gs = S.gapStats(bets);
    console.log(`real history: afterLimit ${ct('afterLimit').n} bets ${ct('afterLimit').net.toFixed(2)}, fast ${ct('fast').n} bets ${ct('fast').net.toFixed(2)}, re-entry median ${gs.afterLoss.median?.toFixed(0)}s after a loss vs ${gs.afterWin.median?.toFixed(0)}s after a win`);
  }
}
console.log('engine ok');
