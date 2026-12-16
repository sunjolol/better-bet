// node extension/dev/make-dashboard-fixture.mjs  → writes dev/dashboard-fixture.json for dashboard.html?dev.
// Every trade is made up (seeded random walk of a cheap-side, mostly-taker habit); no account data goes in here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../ui/format.js';
import { buildBets } from '../lib/journal.js';
import { slugOf, LEN } from '../lib/markets.js';
import * as S from '../engine/stats.js';

const { fmt } = globalThis;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TH = 0.0695, NOW = Date.UTC(2026, 10, 19, 21, 26); // Thu Nov 19, 4:26 PM ET
const LIMITS = { lossLimit: 15, feeBudget: 6, stopAfterLosses: 4, revengeSecs: 90, realityCheckMins: 60 };
let seed = Number(process.env.SEED) || 63; // seed 63: costs a little before fees, a lot after
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const r2 = (x) => Math.round(x * 100) / 100;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const id = () => `SYN${Math.floor(rnd() * 36 ** 8).toString(36).toUpperCase().padStart(8, '0')}`;

const fills = [], resolutions = [];
// One bet. side 'Up'|'Down'; p = price paid for that side; exit = {px, at} when sold before the close.
function bet({ slug, t0, side, p, qty, exit, upWon, maker = false, end }) {
  // a taker order often fills against 2–4 resting orders
  const n = qty > 8 ? 1 + Math.floor(rnd() * 4) : 1, cut = Array.from({ length: n }, () => 0.5 + rnd());
  const parts = cut.map((c) => r2((qty * c) / cut.reduce((a, b) => a + b, 0)));
  parts[n - 1] = r2(qty - parts.slice(0, -1).reduce((a, b) => a + b, 0));
  parts.forEach((q, i) => {
    const px = clamp(r2(p + (i > 1 ? 0.01 : 0)), 0.01, 0.99); // deeper fills sweep the next level up
    fills.push({ id: id(), slug, ts: t0, intent: side === 'Up' ? 'ORDER_INTENT_BUY_LONG' : 'ORDER_INTENT_BUY_SHORT', px: side === 'Up' ? px : r2(1 - px), qty: q, fee: maker ? 0 : r2(TH * px * (1 - px) * q), taker: maker ? 0 : 1 });
  });
  if (exit) fills.push({ id: id(), slug, ts: exit.at, intent: side === 'Up' ? 'ORDER_INTENT_SELL_LONG' : 'ORDER_INTENT_SELL_SHORT', px: side === 'Up' ? exit.px : r2(1 - exit.px), qty, fee: r2(TH * exit.px * (1 - exit.px) * qty), taker: 1 });
  else if (upWon != null) resolutions.push({ slug, upWon, ts: end * 1000 + 16000 + Math.floor(rnd() * 3000), realized: null });
}

// ---------- past days (Nov 13–18): sessions of a cheap-side, sell-the-swing habit ----------
const SESSIONS = [ // [day, startHourUTC, minutes]
  [13, 14.2, 150], [13, 20.5, 110], [14, 15.0, 170], [14, 1.5 + 24, 90], [15, 16.3, 130], [16, 14.0, 95], [16, 21.0, 160],
  [17, 4.4 + 24, 70], [17, 19.2, 150], [18, 14.6, 120], [18, 20.1, 180],
];
let lastLoss = false, lastCost = 3, nBet = 0;
for (const [d, h, mins] of SESSIONS) {
  let t = Date.UTC(2026, 10, d) / 1000 + Math.round(h * 3600);
  const stop = t + mins * 60;
  while (t < stop) {
    const hz = rnd() < 0.78 ? '5m' : '15m', asset = rnd() < 0.015 ? 'eth' : 'btc', L = LEN[hz];
    let start = Math.floor(t / L) * L;
    if (t - start > 0.45 * L) { start += L; t = start + 5 + Math.floor(rnd() * 0.25 * L); }
    else if (rnd() < 0.12) t = start + Math.floor((0.7 + rnd() * 0.2) * L); // now and then a late entry
    const style = rnd(), side = rnd() < 0.5 ? 'Up' : 'Down';
    const p = r2(style < 0.6 ? 0.2 + rnd() * 0.15 : style < 0.85 ? 0.4 + rnd() * 0.2 : 0.65 + rnd() * 0.2);
    const stake = (2 + rnd() * 4) * (lastLoss && rnd() < 0.3 ? 2 : 1);
    const qty = r2(stake / p), won = rnd() < p - 0.01, end = start + L;
    const sell = rnd() < (p < 0.36 ? 0.5 : 0.25);
    const exit = sell ? { px: clamp(r2(p + (won ? 0.08 : -0.06) + (rnd() - 0.5) * 0.2), 0.02, 0.97), at: (t + 20 + Math.floor(rnd() * (end - t - 30))) * 1000 } : null;
    bet({ slug: slugOf(asset, hz, start), t0: t * 1000 + Math.floor(rnd() * 1000), side, p, qty, exit, upWon: (side === 'Up') === won ? 1 : 0, maker: rnd() < 0.004 || ++nBet % 50 === 0, end }); // a few resting (maker) fills, fee 0
    const pnl = exit ? qty * (exit.px - p) : (won ? qty : 0) - qty * p;
    lastLoss = pnl < 0; lastCost = qty * p;
    const doneAt = exit ? exit.at / 1000 : end;
    t = Math.round(doneAt + (lastLoss ? 25 + rnd() * 110 : 90 + rnd() * 240)); // back in sooner after a loss
  }
}
// a few non-crypto bets (no market parsed; two futures still open)
const OTHER = [
  ['aec-nba-den-lal-2026-11-14', 14, 23.1, 'Up', 0.44, 9, 1], ['aec-nfl-kc-buf-2026-11-16', 16, 17.4, 'Down', 0.38, 10, 1],
  ['aec-nba-bos-mia-2026-11-15', 15, 23.6, 'Up', 0.57, 7, 0], ['tec-nba-champ-2027-okc', 14, 16.2, 'Up', 0.21, 12, null],
  ['tec-mlb-ws-2027-lad', 17, 18.0, 'Down', 0.71, 4, null],
];
for (const [slug, d, h, side, p, qty, upWon] of OTHER) bet({ slug, t0: Date.UTC(2026, 10, d) + h * 3600e3, side, p, qty, upWon, end: Date.UTC(2026, 10, d + 1) / 1000 });

// ---------- today (Nov 19): W L L W L L L, a revenge re-entry, ending ~90% into the $15 limit ----------
const T = (hh, mm, ss) => Date.UTC(2026, 10, 19, hh, mm, ss);
const W5 = (hh, mm) => Date.UTC(2026, 10, 19, hh, mm) / 1000;
const TODAY = [
  { hz: '5m', start: W5(20, 5), t0: T(20, 4, 10), side: 'Up', p: 0.28, qty: 12, exit: { px: 0.45, at: T(20, 7, 30) } },
  { hz: '5m', start: W5(20, 10), t0: T(20, 12, 5), side: 'Down', p: 0.33, qty: 14, upWon: 1 },
  { hz: '5m', start: W5(20, 15), t0: T(20, 15, 50), side: 'Up', p: 0.3, qty: 24, exit: { px: 0.22, at: T(20, 18, 10) } },
  { hz: '15m', start: W5(20, 30), t0: T(20, 30, 30), side: 'Down', p: 0.4, qty: 8, upWon: 0 },
  { hz: '5m', start: W5(20, 50), t0: T(20, 51, 0), side: 'Up', p: 0.26, qty: 20, upWon: 0 },
  { hz: '5m', start: W5(20, 55), t0: T(20, 56, 20), side: 'Down', p: 0.31, qty: 15, exit: { px: 0.18, at: T(20, 58, 40) } },
  { hz: '5m', start: W5(21, 10), t0: T(21, 11, 15), side: 'Up', p: 0.27, qty: 15, upWon: 0 },
];
for (const b of TODAY) bet({ ...b, slug: slugOf('btc', b.hz, b.start), end: b.start + LEN[b.hz] });
// ?dev=stop: one more losing bet takes today past the limit, so the Stop card, the KPIs and the bars agree
const n0 = fills.length, r0 = resolutions.length, STOP_AT = W5(21, 20);
bet({ hz: '5m', start: STOP_AT, t0: T(21, 21, 30), side: 'Down', p: 0.3, qty: 8, upWon: 1, slug: slugOf('btc', '5m', STOP_AT), end: STOP_AT + LEN['5m'] });

// Polymarket's realized figure = P&L before fees of every settled market (lib.test checkAgainstPolymarket)
const gross = new Map(buildBets(fills, resolutions).map((b) => [b.slug, b.gross]));
for (const r of resolutions) r.realized = r.upWon == null ? null : Math.round(gross.get(r.slug) * 1e4) / 1e4;
const stopFills = fills.splice(n0), stopRes = resolutions.splice(r0);
const res = resolutions.filter((r) => r.upWon != null);

// ---------- DashState consistent with the trades ----------
// The guardrail figures the engine would show for a set of bets (guardrails.js barsOf and stopCardOf).
const L = LIMITS.lossLimit, B = LIMITS.feeBudget, N = LIMITS.stopAfterLosses;
const bar = (bid, value, max, tier) => ({ id: bid, value: r2(value), max, frac: Math.round((value / max) * 1e4) / 1e4, tier, lowered: false });
const tierOf = (f) => (f >= 1 ? 'stop' : f >= 0.8 ? 'warning' : 'calm');
function guardOf(bets) {
  const day = S.dayStats(bets, fmt.dayKey(NOW)), sess = S.currentSession(bets, NOW), st = S.streakOf(sess?.bets ?? []), after = S.costOfTilt(bets, 'afterLimit').tagged;
  return {
    day, st,
    headline: after.n >= 20 && after.net < 0 ? `When you kept going past this limit: ${after.n} bets, ${fmt.money(after.net)} after fees.` : 'Would you start a new bet right now if today were flat?',
    bars: [bar('loss', -day.net, L, tierOf(-day.net / L)), bar('fees', day.fees, B, day.fees / B >= 0.8 ? 'warning' : 'calm'), bar('streak', st.n, N, st.n >= N ? 'stop' : st.n >= 1 && st.n >= N - 2 ? 'warning' : 'calm')],
    today: { net: r2(day.net), gross: r2(day.gross), fees: r2(day.fees), stake: r2(day.stake), bets: day.bets, wins: day.wins, losses: day.losses },
    session: { startedAt: sess.startedAt, mins: Math.round((NOW - sess.startedAt) / 60e3), bets: sess.bets.length, net: r2(sess.bets.reduce((s, b) => s + (b.pnl ?? 0), 0)) },
  };
}
const bets = S.tagBets(buildBets(fills, res), LIMITS), g = guardOf(bets), day = g.day, sess = S.currentSession(bets, NOW), streak = g.st.n;
const state = {
  v: 1, now: NOW, key: 'ok',
  feeds: { brti: { status: 'live', ageMs: 600 }, book: { status: 'live', ageMs: 400 }, fills: { status: 'live', ageMs: 3000 } },
  verdict: { id: 'loss_limit_near', tier: 'warning', icon: 'warning', text: `${fmt.money(L + day.net, { sign: false })} left before your limit`, figure: fmt.money(day.net), count: 1, ack: { key: 'loss_limit_near:d', label: 'Got it' }, action: null, staleNote: null },
  bars: g.bars, stop: null, brk: null, cooldown: null, today: g.today, session: g.session,
  theta: { value: TH, n: 50, source: 'fills' }, open: [], panelVisible: true, balance: 100, gatewayPaused: false, clockOffsetMs: 0, audioBlocked: false, dataVersion: 1,
  rec: { status: 'live', reason: null, since: NOW - 3 * 3600e3, exportedThrough: null, exportBy: NOW - 12.5 * 864e5 + 14 * 864e5 },
};
const gs = guardOf(S.tagBets(buildBets([...fills, ...stopFills], [...res, ...stopRes]), LIMITS)), net = fmt.money(gs.day.net);
// What the Recorder card reads from IndexedDB (first row, gaps, meta 'rec', storage use): about 8 hours a day for
// 12½ days, recording again for the last 3 hours, never exported, so the 48-hour deletion caution shows.
const recFirst = NOW - 12.5 * 864e5;
const recStore = {
  firstAt: recFirst,
  gaps: [...Array(12)].map((_, k) => { const to = NOW - 3 * 3600e3 - k * 864e5; return { from: to - 16 * 3600e3, to, reason: 'engine' }; }).reverse(),
  meta: { lastAt: NOW, exportedThrough: null, stats: { since: NOW - 3 * 3600e3, wireBytes: 1.6e9, busyMs: 21e3, dupTrades: 0, staleSubMsgs: 3, ext: 'permessage-deflate', err: null } },
  usage: 497e6,
};
const recOff = { state: { rec: { status: 'off', reason: null, since: NOW - 864e5 } }, settings: { record: false } };
const variants = {
  // ?dev=off: fee budget, losses in a row and the re-entry window switched off in Settings (the engine nulls them)
  off: { settings: { off: { feeBudget: true, stopAfterLosses: true, revengeSecs: true } },
    state: { bars: state.bars.map((b) => (b.id === 'loss' ? b : { ...b, max: null, frac: 0, tier: 'calm', off: true })) } },
  stop: {
    state: {
      verdict: { id: 'loss_limit', tier: 'stop', icon: 'stop', text: 'Daily limit hit', figure: net, count: 1, ack: null, action: null, staleNote: null },
      bars: gs.bars, today: gs.today, session: gs.session, panelVisible: false,
      stop: { ruleId: 'loss_limit', headline: gs.headline, lines: [{ label: 'Net today', value: r2(gs.day.net), kind: 'money' }, { label: 'Fees today', value: r2(gs.day.fees), kind: 'fee' }, { label: `Last ${gs.st.n} bets`, value: r2(gs.st.sum), kind: 'money' }], unlockAt: NOW + 7000, options: ['doneToday', 'break30'], primary: 'doneToday' },
    },
    fills: stopFills, resolutions: stopRes,
    events: [{ id: 99, ts: stopRes[0].ts, kind: 'rule', ruleId: 'loss_limit', severity: 'stop', detail: { key: 'loss_limit:d', text: 'Daily limit hit', figure: net, net: r2(gs.day.net), fees: r2(gs.day.fees), streak: gs.st.n } }],
  },
  nokey: {
    state: {
      key: 'none', bars: null, verdict: { id: 'nokey', tier: 'info', icon: 'info', text: 'Public data', figure: 'odds 1m old', count: 1, ack: null, action: null, staleNote: null },
      feeds: { brti: { status: 'off', ageMs: null }, book: { status: 'delayed', ageMs: 64000 }, fills: { status: 'off', ageMs: null } }, balance: null, ...recOff.state,
    },
    settings: recOff.settings,
  },
  // Settings → Recorder: off with everything exported, and paused while the socket reconnects
  recoff: { ...recOff, recStore: { ...recStore, meta: { ...recStore.meta, exportedThrough: NOW } } },
  recpaused: { state: { rec: { status: 'down', reason: 'socket', since: NOW - 40e3 } } },
};
const revenge = bets.find((b) => b.auto.includes('revenge') && fmt.dayKey(b.t0) === fmt.dayKey(NOW));
const revPrev = revenge && S.prevOf(bets, revenge);
const nearAt = T(21, 15, 20), realityAt = sess.startedAt + 3600e3;
const upTo = sess.bets.filter((b) => b.pnl != null && b.t0 < realityAt), upToNet = r2(upTo.reduce((s2, b) => s2 + b.pnl, 0));
const events = [
  { ts: Date.UTC(2026, 10, 13, 14, 6), kind: 'limitChange', ruleId: 'lossLimit', severity: 'info', detail: { from: null, to: 15, step: 'applied' } },
  { ts: Date.UTC(2026, 10, 14, 16, 2), kind: 'rule', ruleId: 'streak', severity: 'stop', detail: { key: 'streak:a:4', text: '4 losses in a row', figure: '−$9.80', net: -11.4, fees: 2.1, streak: 4 } },
  { ts: Date.UTC(2026, 10, 14, 16, 3), kind: 'override', ruleId: 'streak', severity: 'override', reason: 'bounce', detail: { ruleId: 'streak', net: -11.4, fees: 2.1, streak: 4 } },
  { ts: Date.UTC(2026, 10, 16, 22, 4), kind: 'rule', ruleId: 'loss_limit', severity: 'stop', detail: { key: 'loss_limit:x', text: 'Daily limit hit', figure: '−$15.20', net: -15.2, fees: 3.4, streak: 2 } },
  { ts: Date.UTC(2026, 10, 16, 22, 9), kind: 'override', ruleId: 'loss_limit', severity: 'override', reason: 'ignored', detail: { ruleId: 'loss_limit', net: -15.2, fees: 3.4, streak: 2 } },
  { ts: Date.UTC(2026, 10, 18, 15, 6), kind: 'limitChange', ruleId: 'lossLimit', severity: 'override', detail: { from: 15, to: 30, step: 'requested' } },
  { ts: Date.UTC(2026, 10, 18, 20, 46), kind: 'break', ruleId: 'streak', severity: 'info', detail: { kind: 'timed', until: Date.UTC(2026, 10, 18, 21, 16) } },
  ...(revenge ? [{ ts: revenge.t0, kind: 'rule', ruleId: 'revenge', severity: 'warning', detail: { key: 'revenge:x', text: `Bigger bet ${Math.round((revenge.t0 - S.endOf(revPrev)) / 1000)}s after a loss`, figure: `${(revenge.cost / revPrev.cost).toFixed(1)}× · after ${fmt.money(revPrev.pnl)}`, net: r2(sess.bets.filter((b) => b.pnl != null && S.endOf(b) <= revenge.t0).reduce((s2, b) => s2 + b.pnl, 0)), fees: r2(revPrev.fees), streak: 1 } }] : []),
  { ts: realityAt, kind: 'rule', ruleId: 'reality_check', severity: 'caution', detail: { key: 'reality:s:1', text: `${fmt.duration(3600e3)} session`, figure: `${upTo.length} bets · ${fmt.money(upToNet)}`, net: upToNet, fees: r2(upTo.reduce((s2, b) => s2 + b.fees, 0)), streak: 2 } },
  { ts: realityAt + 50e3, kind: 'ack', ruleId: 'reality_check', severity: 'info', detail: { key: 'reality:s:1' } },
  { ts: nearAt, kind: 'rule', ruleId: 'loss_limit_near', severity: 'warning', detail: { key: 'loss_limit_near:d', text: state.verdict.text, figure: state.verdict.figure, net: state.today.net, fees: state.today.fees, streak } },
].map((e, i) => ({ id: i + 1, ...e }));

const out = {
  note: 'dev only: synthetic trades made by dev/make-dashboard-fixture.mjs (no account data) and a matching DashState; read by dashboard.html?dev[=variant]',
  now: NOW,
  settings: { onboarded: true, record: true, limits: LIMITS },
  state, variants, recStore, fills, resolutions: res, results: [], events,
  tags: [{ slug: 'aec-nba-bos-mia-2026-11-15', tags: ['impulse'], note: '' }],
};
fs.writeFileSync(path.join(HERE, 'dashboard-fixture.json'), JSON.stringify(out));
const fin = bets.filter((b) => b.pnl != null);
console.log(`${fills.length} fills, ${bets.length} bets (${fin.length} done), net ${fin.reduce((s, b) => s + b.pnl, 0).toFixed(2)}, gross ${fin.reduce((s, b) => s + b.gross, 0).toFixed(2)}, fees ${bets.reduce((s, b) => s + b.fees, 0).toFixed(2)}`);
console.log('today', JSON.stringify(state.today), 'session', JSON.stringify(state.session), 'streak', streak, 'revenge today', !!revenge);
console.log('?dev=stop today', JSON.stringify(gs.today), 'streak', gs.st.n, JSON.stringify(gs.headline));
