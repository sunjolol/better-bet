// Day, session and habit statistics over bets from lib/journal buildBets (newest first). Pure functions.
// Definitions follow spec E1: crypto bet = bet.market set; completed = pnl != null; trading day = fmt.dayKey(t0).
import '../ui/format.js';
import { setupOf } from '../lib/journal.js';

export const SESSION_GAP_MS = 15 * 60e3;
export const UNRESOLVED_MS = 30 * 60e3;
// App/web Tier 1 (under $10k per 30 days), docs.polymarket.us/fees; a new account's first 7 days are charged 0.0695.
export const DEFAULT_THETA = 0.11;
const PROMO_MS = 7 * 86400e3;
const EPS = 1e-9;

const isCrypto = (b) => b.market != null;
const done = (b) => b.pnl != null;
export const isLoss = (b) => b.pnl < -EPS;
export const isWin = (b) => b.pnl > EPS;
const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);

// Bets are rebuilt as new objects whenever fills change, so caching by object never goes stale.
const dayCache = new WeakMap();
export function dayOf(bet) {
  let d = dayCache.get(bet);
  if (d === undefined) dayCache.set(bet, (d = globalThis.fmt.dayKey(bet.t0)));
  return d;
}

let hourFmt;
export const localHour = (ms) => Number((hourFmt ??= new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: globalThis.fmt.TZ })).format(ms));

// Linear-interpolated quantile of numbers (null for an empty list).
export function quantile(xs, q) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), i = (s.length - 1) * q, lo = Math.floor(i);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
}

// shortcut: a held bet ends at its window end (the resolution arrives about then); non-crypto held bets have no end.
export function endOf(bet) {
  if (bet.status === 'closed') return bet.tLast;
  return bet.market ? bet.market.end * 1000 : null;
}
const doneAt = (b) => endOf(b) ?? b.tLast;

export const isUnresolved = (bet, now) => bet.status === 'open' && isCrypto(bet) && now > bet.market.end * 1000 + UNRESOLVED_MS;

export function dayStats(bets, dayKey) {
  const day = bets.filter((b) => dayOf(b) === dayKey), fin = day.filter(done);
  return {
    net: sum(fin, (b) => b.pnl), gross: sum(fin, (b) => b.gross), fees: sum(day, (b) => b.fees), feesDone: sum(fin, (b) => b.fees), stake: sum(day, (b) => b.cost),
    bets: day.length, wins: fin.filter(isWin).length, losses: fin.filter(isLoss).length, open: day.length - fin.length,
  };
}

// The last days−1 trading days that had bets (oldest first), then today (always last, possibly empty).
export function daySeries(bets, now, days = 7) {
  const today = globalThis.fmt.dayKey(now);
  const past = [...new Set(bets.map(dayOf))].filter((d) => d < today).sort();
  return [...past.slice(Math.max(0, past.length - (days - 1))), today].map((day) => {
    const s = dayStats(bets, day);
    return { day, net: s.net, gross: s.gross, fees: s.fees, feesDone: s.feesDone, stake: s.stake, bets: s.bets, done: s.bets - s.open };
  });
}

// Session = crypto bets where each starts ≤ 15 min after the latest end so far. bets inside are newest first.
export function sessionsOf(bets) {
  const out = [];
  let cur = null;
  for (const b of bets.filter(isCrypto).sort((a, b) => a.t0 - b.t0)) {
    if (!cur || b.t0 - cur.lastEnd > SESSION_GAP_MS) out.push((cur = { id: b.slug, startedAt: b.t0, lastEnd: -Infinity, bets: [], net: 0 }));
    cur.bets.unshift(b);
    cur.lastEnd = Math.max(cur.lastEnd, endOf(b));
    if (done(b)) cur.net += b.pnl;
  }
  return out;
}

export function currentSession(bets, now) {
  const s = sessionsOf(bets).at(-1);
  if (!s) return null;
  const active = s.bets.some((b) => b.status === 'open' && !isUnresolved(b, now)) || now - s.lastEnd <= SESSION_GAP_MS;
  return active ? s : null;
}

// Consecutive losses back from the newest completed crypto bet; a 0 P&L bet neither counts nor breaks.
// first = the slug of the streak's oldest loss: it names the streak, so a later streak gets its own guardrail keys.
export function streakOf(sessionBets) {
  const fin = sessionBets.filter((b) => isCrypto(b) && done(b)).sort((a, b) => endOf(b) - endOf(a) || b.t0 - a.t0);
  let n = 0, total = 0, first = null;
  for (const b of fin) {
    if (isWin(b)) break;
    if (isLoss(b)) { n++; total += b.pnl; first = b.slug; }
  }
  return { n, sum: total, first };
}
export const lossStreak = (sessionBets) => streakOf(sessionBets).n;

// Previous bet for entry rules: the newest completed crypto bet that ended by this bet's t0.
export function prevOf(bets, bet) {
  let best = null;
  for (const p of bets) if (p !== bet && isCrypto(p) && done(p) && endOf(p) <= bet.t0 && (!best || endOf(p) > endOf(best))) best = p;
  return best;
}

// Θ from your own taker fills: fee / (qty·p·(1−p)); p(1−p) is the same for either side's price.
// Fills in the first 7 days after the earliest one paid the new-account rate, so they never set the current rate.
export function effectiveTheta(fills) {
  const t0 = Math.min(...(fills || []).map((f) => f.ts));
  const xs = (fills || []).filter((f) => f.taker && f.fee > 0 && f.qty > 0 && f.ts >= t0 + PROMO_MS).sort((a, b) => b.ts - a.ts).slice(0, 50)
    .map((f) => { const p = f.price ?? f.px; return f.fee / (f.qty * p * (1 - p)); }).filter(Number.isFinite);
  if (xs.length < 5) return { value: DEFAULT_THETA, n: xs.length, source: 'default', changedFrom: null };
  const all = quantile(xs, 0.5), recent = quantile(xs.slice(0, 5), 0.5);
  return Math.abs(recent - all) > 0.15 * all
    ? { value: recent, n: xs.length, source: 'fills', changedFrom: all }
    : { value: all, n: xs.length, source: 'fills', changedFrom: null };
}

// Day -> its completed bets as [doneAt, running net], in completion order.
function dayNets(bets) {
  const byDay = new Map();
  for (const b of bets) if (done(b)) (byDay.get(dayOf(b)) ?? byDay.set(dayOf(b), []).get(dayOf(b))).push(b);
  const out = new Map();
  for (const [d, xs] of byDay) { let net = 0; out.set(d, xs.sort((a, b) => doneAt(a) - doneAt(b)).map((b) => [doneAt(b), (net += b.pnl)])); }
  return out;
}

// Copies of the bets with `auto` tags (spec H, stats.tagBets).
export function tagBets(bets, limits = {}) {
  const R = (limits.revengeSecs ?? 90) * 1000, N = limits.stopAfterLosses ?? 4, L = limits.lossLimit ?? null;
  const sessionOf = new Map();
  for (const s of sessionsOf(bets)) for (const b of s.bets) sessionOf.set(b, s);
  const nets = L == null ? null : dayNets(bets);
  return bets.map((b) => {
    const auto = [];
    if (isCrypto(b)) {
      const p = prevOf(bets, b);
      if (p && isLoss(p) && b.t0 - endOf(p) <= R) {
        auto.push('fast');
        if (b.cost >= 1.5 * p.cost - EPS) auto.push('revenge');
      }
      if (streakOf(sessionOf.get(b).bets.filter((x) => x !== b && endOf(x) <= b.t0)).n >= N - 1) auto.push('afterStreak');
    }
    const net = nets?.get(dayOf(b))?.findLast(([t]) => t < b.t0)?.[1]; // the day's completed net when this bet started
    if (net != null && net <= -L + EPS) auto.push('afterLimit');
    if (b.entry != null && b.entry <= 0.35 + EPS) auto.push('cheap');
    if (b.takerShare >= 0.5) auto.push('taker');
    const h = localHour(b.t0);
    if (h >= 23 || h <= 4) auto.push('late');
    return { ...b, auto };
  });
}

const agg = (xs) => ({
  n: xs.length, net: sum(xs, (b) => b.pnl), gross: sum(xs, (b) => b.gross), fees: sum(xs, (b) => b.fees),
  winRate: xs.length ? xs.filter(isWin).length / xs.length : null,
});

// Completed bets with and without a tag, started at or after sinceMs.
export function costOfTilt(bets, tag, sinceMs = 0) {
  const fin = bets.filter((b) => done(b) && b.t0 >= sinceMs), has = (b) => !!b.auto?.includes(tag);
  return { tagged: agg(fin.filter(has)), rest: agg(fin.filter((b) => !has(b))) };
}

// Seconds from the previous bet's end to the next bet's start within a session (a gap over 15 min is a new
// session, not a re-entry), split by whether the previous bet lost or won.
export function gapStats(bets) {
  const afterLoss = [], afterWin = [];
  for (const b of bets) {
    if (!isCrypto(b)) continue;
    const p = prevOf(bets, b), gap = p && (b.t0 - endOf(p)) / 1000;
    if (!p || gap * 1000 > SESSION_GAP_MS) continue;
    if (isLoss(p)) afterLoss.push(gap); else if (isWin(p)) afterWin.push(gap);
  }
  const st = (gaps) => ({ median: quantile(gaps, 0.5), p25: quantile(gaps, 0.25), n: gaps.length, gaps });
  return { afterLoss: st(afterLoss), afterWin: st(afterWin) };
}

// { 'btc-5m': { 'cheap-early': { n, net } } } over completed crypto bets.
export function setupStats(bets) {
  const out = {};
  for (const b of bets) {
    if (!isCrypto(b) || !done(b)) continue;
    const c = ((out[`${b.market.asset}-${b.market.horizon}`] ??= {})[setupOf(b).key] ??= { n: 0, net: 0 });
    c.n++;
    c.net += b.pnl;
  }
  return out;
}

// Loss limit = median losing day rounded up to $5; fee budget = p75 of daily fees rounded up to $0.50.
export function suggestLimits(bets) {
  const days = new Map();
  for (const b of bets) {
    const d = days.get(dayOf(b)) ?? days.set(dayOf(b), { net: 0, fees: 0 }).get(dayOf(b));
    d.fees += b.fees;
    if (done(b)) d.net += b.pnl;
  }
  const losing = [...days.values()].map((d) => d.net).filter((x) => x < -EPS);
  const medianLosingDay = losing.length >= 3 ? quantile(losing, 0.5) : null;
  const p75Fees = days.size >= 3 ? quantile([...days.values()].map((d) => d.fees), 0.75) : null;
  return {
    lossLimit: medianLosingDay == null ? null : Math.max(5, Math.ceil(-medianLosingDay / 5 - EPS) * 5),
    feeBudget: p75Fees == null ? null : Math.max(0.5, Math.ceil(p75Fees * 2 - EPS) / 2),
    stopAfterLosses: 4,
    basis: { days: days.size, losingDays: losing.length, medianLosingDay, p75Fees },
  };
}

// Cumulative gross / net / fees by completion time over completed bets started at or after fromMs.
export function curve(bets, fromMs = 0) {
  let gross = 0, net = 0, fees = 0;
  return bets.filter((b) => done(b) && b.t0 >= fromMs).map((b) => ({ b, t: doneAt(b) })).sort((x, y) => x.t - y.t)
    .map(({ b, t }) => ({ t, gross: (gross += b.gross), net: (net += b.pnl), fees: (fees += b.fees), slug: b.slug, auto: b.auto ?? [] }));
}

// Account balance just after each completed bet: (slug, live balance) -> USD. Live balance + money still in open bets
// (stake + fees − sales) − net of every bet completed after it − deposits (+ withdrawals) made after it.
// cash: {ts, amount} rows from lib/journal.js normalizeActivities.
// shortcut: trades in other markets (esports, last on 2026-11-15) are not subtracted; upgrade by keeping their cash flow if they return
export function balanceAfter(bets, cash = []) {
  const all = curve(bets), at = new Map(all.map((p) => [p.slug, p])), end = all.at(-1)?.net ?? 0;
  const inOpen = sum(bets.filter((b) => !done(b)).flatMap((b) => b.fills ?? []), (f) => (f.action === 'buy' ? 1 : -1) * f.qty * f.price + f.fee);
  return (slug, live) => {
    const p = at.get(slug);
    return live == null || !p ? null : live + inOpen - end + p.net - sum(cash.filter((c) => c.ts > p.t), (c) => c.amount);
  };
}

// Stats tab (specs §6). Everything below counts completed bets only.

// Per-bet mean and its 90% range. With 5 or more trading days the standard error is clustered by trading day (a bad
// day's bets move together; research/exit_lab.py cl()); with fewer days it is iid (sd with n − 1). Under 2 bets: no range.
function meanRange(fin) {
  const n = fin.length, mean = n ? sum(fin, (b) => b.pnl) / n : null;
  if (n < 2) return { mean, lo: null, hi: null };
  const r = new Map();
  for (const b of fin) r.set(dayOf(b), (r.get(dayOf(b)) ?? 0) + b.pnl - mean);
  const G = r.size, se = G >= 5
    ? Math.sqrt((sum([...r.values()], (x) => x * x) * G) / (G - 1)) / n
    : Math.sqrt(sum(fin, (b) => (b.pnl - mean) ** 2) / (n - 1) / n);
  return { mean, lo: mean - 1.645 * se, hi: mean + 1.645 * se };
}

// One slice: n, net and fees, per = net per bet, lo/hi = its 90% range, won = share that made money (null when empty).
export function sliceOf(bets) {
  const fin = bets.filter(done), { mean, lo, hi } = meanRange(fin);
  return { n: fin.length, net: sum(fin, (b) => b.pnl), fees: sum(fin, (b) => b.fees), per: mean, lo, hi, won: fin.length ? fin.filter(isWin).length / fin.length : null };
}

// KPIs. made = share that made money; needed = the break-even share −avgLoss/(avgWin − avgLoss), null unless there is
// at least one win and one loss. Biggest drop: the running net in completion order from a best of 0; dd (≤ 0) is the
// deepest fall below the best so far, ddFrom/ddTo (ms) when the net was last at that best and when it hit that low
// (ddFrom = the first bet's start when the best is the 0 before any bet), nowBelow = best − final net. uw = [[dayKey, running net at the
// trading day's end − its best so far]] for the underwater strip.
export function betStats(bets) {
  const fin = bets.filter(done), n = fin.length, wins = fin.filter(isWin), losses = fin.filter(isLoss);
  const avg = (xs) => (xs.length ? sum(xs, (b) => b.pnl) / xs.length : null), avgWin = avg(wins), avgLoss = avg(losses);
  let peak = 0, peakAt = n ? fin.reduce((m, b) => Math.min(m, b.t0), Infinity) : null, run = 0, dd = 0, ddFrom = null, ddTo = null;
  for (const p of curve(fin)) {
    run = p.net;
    if (run >= peak - EPS) { peak = Math.max(peak, run); peakAt = p.t; } // the last time at the best: a drop starts where the fall does
    if (run - peak < dd - EPS) { dd = run - peak; ddFrom = peakAt; ddTo = p.t; }
  }
  const days = new Map();
  for (const b of fin) days.set(dayOf(b), (days.get(dayOf(b)) ?? 0) + b.pnl);
  let r = 0, pk = 0;
  const uw = [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([d, x]) => { r += x; pk = Math.max(pk, r); return [d, r - pk]; });
  return {
    n, net: sum(fin, (b) => b.pnl), fees: sum(fin, (b) => b.fees), staked: sum(fin, (b) => b.cost), ...meanRange(fin),
    made: n ? wins.length / n : null, needed: avgWin != null && avgLoss != null ? -avgLoss / (avgWin - avgLoss) : null, avgWin, avgLoss,
    dd, ddFrom, ddTo, nowBelow: Math.max(0, peak - run), uw,
  };
}

// Average-entry buckets [lo, hi) in dollars; 1.01 keeps 100¢ inside the last one.
export const PRICE_BUCKETS = [[0, 0.2, '0–20¢'], [0.2, 0.35, '20–35¢'], [0.35, 0.65, '35–65¢'], [0.65, 0.8, '65–80¢'], [0.8, 1.01, '80–100¢']];
const KEYS = {
  hour: (b) => localHour(b.t0), // wall clock in fmt.TZ, 0–23
  weekday: (b) => new Date(`${dayOf(b)}T12:00Z`).getUTCDay(), // of the 6 AM trading day, 0 = Sunday
  price: (b) => (b.entry == null ? null : PRICE_BUCKETS.findIndex(([, hi]) => b.entry < hi - EPS)), // cost/qty can land a hair under an edge
  market: (b) => (b.market ? `${b.market.asset.toUpperCase()} ${b.market.horizon}` : 'Other'),
};
// Which slice a bet is in; the dashboard's filterBets f.only uses it too, so a click-through matches its bar.
export const sliceKey = (kind, bet) => KEYS[kind]?.(bet); // an unknown kind (a stale route) gives undefined instead of throwing

// [{key, ...sliceOf}] by kind: 'hour' (all 24), 'weekday' (Sun–Sat), 'price' (every PRICE_BUCKETS index),
// 'market' (only markets with bets, most bets first).
export function slicesBy(bets, kind) {
  const groups = new Map();
  for (const b of bets) if (done(b)) { const k = sliceKey(kind, b); (groups.get(k) ?? groups.set(k, []).get(k)).push(b); }
  if (kind === 'market') return [...groups].map(([key, xs]) => ({ key, ...sliceOf(xs) })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
  return Array.from({ length: kind === 'hour' ? 24 : kind === 'weekday' ? 7 : PRICE_BUCKETS.length }, (_, key) => ({ key, ...sliceOf(groups.get(key) ?? []) }));
}
