// Builds the UI states (spec G4) from the engine model (G5). Pure functions; the panel and dashboard compute nothing.
import '../ui/format.js';
import { parseMarket, slugOf, pageSlugOf, windowStart, LEN } from '../lib/markets.js';
import { fee, zScore, fairUp } from '../lib/math.js';
import { setupOf } from '../lib/journal.js';
import { lookup } from './baserates.js';
import { lightsOf } from '../lib/lights.js';
import { positionOf, holdings } from './position.js';
import { withDefaults } from '../lib/settings.js';
import { dayOf, dayStats, currentSession, isUnresolved } from './stats.js';
import { verdictOf, barsOf, stopCardOf, cooldownOf } from './guardrails.js';
import { sigUsd } from './aids.js';

const SERIES = ['btc-5m', 'btc-15m', 'eth-5m', 'eth-15m'];
const EVENT_URL = 'https://polymarket.us/event/';
const OFF = Object.freeze({ status: 'off', ageMs: null });
const inv = (px) => (px == null ? null : Math.round((1 - px) * 1e6) / 1e6);
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const openNow = (b, now) => b.market != null && b.status === 'open' && !isUnresolved(b, now);

function marketOf(p) {
  return {
    slug: p.slug, pageSlug: p.pageSlug, asset: p.asset, horizon: p.horizon, start: p.start, end: p.end,
    label: `${p.asset.toUpperCase()} ${p.horizon}`, url: EVENT_URL + p.pageSlug, nextUrl: EVENT_URL + pageSlugOf(p.asset, p.horizon, p.end),
  };
}
const seriesOf = (s) => (SERIES.includes(s) ? s : 'btc-5m');
// a deck (content/deck.js, plan §3.5) shows a market like a panel: it counts toward the watch set and live mode, but only on
// a window's page (deck.js connects on every polymarket.us page and never follows a series, so elsewhere it shows nothing)
export const isView = (p) => p.role === 'panel' || (p.role === 'deck' && !!parseMarket(p.url));
// Waves and Project only where data/aid-records.json has their record (plan §0: every aid shows its record)
export const hasAids = (m) => m.asset === 'btc' && (m.horizon === '5m' || m.horizon === '15m');

export function marketFor(ctx, nowSec) {
  const p = parseMarket(ctx?.url);
  if (p) return { market: marketOf(p), mode: 'market' };
  const [asset, horizon] = seriesOf(ctx?.follow).split('-');
  return { market: marketOf(parseMarket(slugOf(asset, horizon, windowStart(horizon, nowSec)))), mode: 'follow' };
}

export function watchOf(model) {
  const nowSec = model.now / 1000, slugs = new Set(), assets = new Set();
  const add = (m) => { slugs.add(m.slug); assets.add(m.asset); };
  for (const p of model.ports) {
    if (!isView(p)) continue;
    const { market: m } = marketFor(p, nowSec);
    add(m);
    if (nowSec < m.end && m.end - nowSec <= 90) add(parseMarket(slugOf(m.asset, m.horizon, m.end)));
  }
  for (const b of model.bets) if (b.market && b.status === 'open' && nowSec <= b.market.end + 1800) add(b.market);
  return { slugs: [...slugs], assets: [...assets] };
}

export function phaseOf(market, nowSec, result) {
  if (nowSec < market.start) return 'pre';
  if (nowSec < market.end - 60) return 'live';
  if (nowSec < market.end) return 'final';
  return result ? 'settled' : 'settling';
}

export function clockOf(market, phase, nowSec) {
  return {
    secsToStart: phase === 'pre' ? Math.ceil(market.start - nowSec) : null,
    secsLeft: phase === 'live' || phase === 'final' ? Math.max(0, Math.ceil(market.end - nowSec)) : null,
    nextSecsLeft: phase === 'settled' ? Math.max(0, Math.ceil(2 * market.end - market.start - nowSec)) : null,
  };
}

// The 60 s average over seconds to−59 … to, as the 1S series computes it: each second takes the newest sample at most 4 s
// older, so 5 s backfill samples and 1 s live samples weigh by the time they stand for. n = seconds covered.
function avg60(samples, to) {
  let sum = 0, n = 0, i = samples.length - 1;
  for (let k = to; k > to - 60; k--) {
    while (i >= 0 && samples[i].t > k) i--;
    if (i >= 0 && k - samples[i].t < 5) { sum += samples[i].px; n++; }
  }
  return { avg: n ? sum / n : null, n };
}

// Price to beat: the exact 1S value at start−1, else the 60 s average of raw samples before the start
// (before the start: over the last 60 s), marked projected.
export function ptbOf(ix, market, phase, nowSec) {
  const exact = ix?.avg?.[market.start - 1];
  if (exact != null && phase !== 'pre') return { ptb: exact, projected: false };
  const { avg } = avg60(ix?.samples ?? [], phase === 'pre' ? Math.floor(nowSec) : market.start - 1);
  return avg != null ? { ptb: avg, projected: true } : { ptb: null, projected: false };
}

// y-range: BTC has one range the aids share (plan §3.1): px ∪ the Waves box ∪ the Project cone ∪ the price to beat, padded
// 15% of the span and rounded out to $5 from the price to beat. It never depends on the aid toggles (the panel's), so a toggle
// never rescales. A floor of ± 0.015% keeps a flat line off a zero-height range. ETH keeps the symmetric range.
// The box counts only while its near edge is within the range BTC reaches 8 times in 10 before the close,
// 1.2816·σ$·√max(seconds left, 30) (plan §10, the Project band's rule), so a far box cannot squash the line; the panel
// clips it at the edge and pins its label there. box: whether it counted (the panel's steady scale lets its room go once it
// stops). sig: σ$ ($ per √s) or null.
export function chartOf(samples, market, phase, ptb, nowSec, markers = [], projected = false, ups = [], aids = null, sig = null) {
  const pre = phase === 'pre';
  const t0 = pre ? Math.floor(nowSec) - 120 : market.start, t1 = pre ? market.start : market.end;
  const step = pre ? 1 : Math.ceil((market.end - market.start) / 150), win = Math.max(step, 5);
  const n = Math.max(0, Math.min(150, Math.floor((Math.min(nowSec, t1) - t0) / step) + 1));
  const px = [], up = [];
  let j = 0, k = 0;
  for (let i = 0; i < n; i++) { // px[i], up[i] = newest sample in (at − win, at]
    const at = t0 + i * step;
    while (j < samples.length && samples[j].t <= at) j++;
    while (k < ups.length && ups[k].t <= at) k++;
    const s = samples[j - 1], u = ups[k - 1];
    px.push(s && s.t > at - win ? s.px : null);
    up.push(u && u.t > at - win ? u.up : null);
  }
  const vals = px.filter((x) => x != null);
  const c = ptb ?? (vals.length ? mean(vals) : samples.at(-1)?.px ?? 0);
  let yMin, yMax, near = false;
  if (market.asset === 'btc') {
    const box = aids?.waves?.target ?? [], btc = vals.at(-1), reach = sig > 0 ? 1.2816 * sig * Math.sqrt(Math.max(market.end - nowSec, 30)) : Infinity;
    near = box.length > 0 && btc != null && Math.max(0, box[0] - btc, btc - box[1]) <= reach;
    const offs = [...vals, ...(near ? box : []), ...(aids?.project ? [aids.project.lo.at(-1), aids.project.hi.at(-1)] : [])].map((v) => v - c), fl = c * 0.00015 || 1;
    const top = Math.max(fl, ...offs), bot = Math.min(-fl, ...offs), pad = 0.15 * (top - bot);
    [yMin, yMax] = [c + Math.floor((bot - pad) / 5) * 5, c + Math.ceil((top + pad) / 5) * 5];
  } else {
    const half = Math.max(1.25 * Math.max(0, ...vals.map((v) => Math.abs(v - c))), c * 0.00015) || 1;
    [yMin, yMax] = [c - half, c + half];
  }
  return { t0, t1, step, px, up, ptb: ptb ?? null, projected: ptb != null && projected, yMin, yMax, box: near, markers }; // box: the Waves box counted
}

export function lockInOf(model, market, nowSec) {
  const ix = model.index[market.asset], px = ix?.samples?.at(-1)?.px, { ptb } = ptbOf(ix, market, 'final', nowSec);
  if (px == null || ptb == null || nowSec < market.end - 60 || nowSec >= market.end) return null;
  const raw = model.lockSamples?.[market.slug] ?? [], elapsed = Math.floor(nowSec - (market.end - 60)); // 0–59
  const prints = Array.from({ length: 60 }, (_, i) => (i < elapsed && raw[i] != null ? raw[i] - ptb : null));
  const runAvg = [];
  let total = 0, n = 0;
  for (let i = 0; i < 60; i++) {
    if (prints[i] != null) { total += prints[i]; n++; }
    runAvg.push(i < elapsed && n ? total / n : null);
  }
  const lockedGap = n ? total / n : null;
  // A missed print still counts in the 60 s average, so the elapsed seconds (not the n printed) are taken as averaging
  // lockedGap, as zScore weights them. The rest must average flipGap to tie: (elapsed·lockedGap + r·flipGap)/60 = 0.
  const r = 60 - elapsed;
  const flipGap = n ? -(elapsed * lockedGap) / r : 0;
  const tau = Math.max(1, Math.ceil(market.end - nowSec));
  const p = ix.sigma ? fairUp({ S: px, K: ptb, sigma: ix.sigma, tau, lockedAvg: n ? ptb + lockedGap : null }) : null;
  const sure = p == null ? null : Math.max(p, 1 - p);
  return {
    elapsed, n, prints, runAvg, lockedGap, flipGap,
    leader: (elapsed * (lockedGap ?? 0) + r * (px - ptb)) / 60 >= 0 ? 'up' : 'down',
    favored: p == null ? null : p >= 0.5 ? 'up' : 'down',
    state: sure == null ? null : sure >= 0.97 ? 'locked' : sure >= 0.8 ? 'leaning' : 'coinflip',
  };
}

const liveMode = (model) => model.ports.some(isView) || model.bets.some((b) => openNow(b, model.now));

// market: the panel's window (its asset's index; its odds when there is no working key). Without it: the worst in use.
export function feedsOf(model, market = null) {
  const now = model.now, nowSec = now / 1000, live = liveMode(model);
  const byAge = (at, liveMs, staleMs) => {
    if (!at) return { status: 'down', ageMs: null };
    const ageMs = Math.max(0, Math.round(now - at));
    return { status: ageMs <= liveMs ? 'live' : ageMs <= staleMs ? 'stale' : 'down', ageMs };
  };
  const { slugs, assets } = market ? { slugs: [market.slug], assets: [market.asset] } : watchOf(model);
  const okAt = Math.min(...(assets.length ? assets : ['btc']).map((a) => model.index[a]?.okAt ?? 0));
  // the index is polled every 5 s while no panel is visible and nothing is held (G8), so its thresholds stretch by 5 s
  const fast = model.ports.some((p) => isView(p) && p.visible) || model.bets.some((b) => openNow(b, now));
  const brti = !live ? OFF : model.gateway?.stopped ? { status: 'down', ageMs: okAt ? Math.round(now - okAt) : null } : byAge(okAt, fast ? 5000 : 10000, fast ? 15000 : 20000);

  // a window's book only moves while it trades, from its start to its end (facts.md: none of 307,917 recorded trades came
  // before the start): otherwise the feed is off
  const trading = slugs.filter((s) => { const m = parseMarket(s); return m && nowSec >= m.start && nowSec < m.end; });
  let book = OFF;
  if (live && trading.length && model.key === 'ok' && !model.signed?.stopped) {
    // per slug, because recorded BTC books keep the socket busy: the worst wins. Before start + 10 s a window may have no
    // book row yet, so the socket's age stands in.
    const at = Math.min(...trading.map((s) => model.books[s]?.at ?? (nowSec < parseMarket(s).start + 10 ? model.ws.lastMsgAt : 0)));
    book = model.ws?.status === 'open' ? byAge(at, 10000, 30000) : { status: 'down', ageMs: model.ws?.lastMsgAt ? Math.round(now - model.ws.lastMsgAt) : null };
  } else if (live && trading.length) { // no working key: the public 1-minute odds stand in for the book
    const at = Math.max(0, ...trading.map((s) => model.odds[s]?.at ?? 0));
    const ageMs = Math.max(0, Math.round(now - at));
    book = at ? { status: ageMs <= 180000 ? 'delayed' : 'stale', ageMs } : { status: 'down', ageMs: null };
  }

  const ff = model.fillsFeed;
  const fills = model.key === 'none' ? OFF
    : model.key === 'bad' || ff.fails >= 5 ? { status: 'down', ageMs: ff.okAt ? Math.round(now - ff.okAt) : null }
    : byAge(ff.okAt, 2 * ff.intervalMs + 5000, Infinity);
  return { brti, book, fills };
}

const bookLive = (model, feeds) => model.key === 'ok' && (feeds.book.status === 'live' || feeds.book.status === 'stale');

// A 5¢ bucket's average result can exceed what one contract can make at this price (95¢ bucket, 99¢ ask): cap at 1 − all-in.
const capped = (h, allIn) => h && { ...h, ev: Math.min(h.ev, 1 - allIn), lo: Math.min(h.lo, 1 - allIn), hi: Math.min(h.hi, 1 - allIn) };

export function sidesOf(model, market, phase, feeds = feedsOf(model, market)) {
  if (phase === 'settling' || phase === 'settled') return null;
  const book = model.books[market.slug], odds = model.odds[market.slug], th = model.theta.value, nowSec = model.now / 1000;
  let q, source, at;
  if (book && bookLive(model, feeds)) {
    const b0 = book.bids[0]?.px ?? null, o0 = book.offers[0]?.px ?? null;
    q = { up: [o0, b0], down: [inv(b0), inv(o0)] };
    source = 'ws';
    at = book.at;
  } else if (odds) {
    q = { up: [odds.upAsk, inv(odds.downAsk)], down: [odds.downAsk, inv(odds.upAsk)] };
    source = 'history';
    at = odds.at;
  } else return null;
  const stats = model.key === 'ok' ? model.setupStats?.[`${market.asset}-${market.horizon}`] ?? {} : null; // {}: no bets on this series yet
  const side = ([ask, bid]) => {
    const f = ask > 0 ? fee(ask, th) : null, key = f == null ? null : setupOf({ market, entry: ask, t0: model.now }).key, you = stats?.[key];
    return {
      ask, bid, fee: f, allIn: f == null ? null : ask + f, feeShare: f == null ? null : f / ask,
      hist: f != null && (phase === 'live' || phase === 'final') ? capped(lookup(model.rates, market.asset, market.horizon, Math.ceil(market.end - nowSec), ask), ask + f) : null,
      you: stats && key ? { n: you?.n ?? 0, net: you?.net ?? 0, key } : null,
      source, ageMs: Math.max(0, Math.round(model.now - at)),
    };
  };
  return { up: side(q.up), down: side(q.down) };
}

// The chance a side box shows: the mid, or the one price quoted; none from public odds over 90 s old.
export function upChanceOf(u) {
  if (!u || (u.source === 'history' && !(u.ageMs <= 90000))) return null;
  const p = u.ask != null && u.bid != null ? (u.ask + u.bid) / 2 : u.ask ?? u.bid;
  return p == null ? null : Math.round(p * 100) / 100; // whole percents, so the two sides add to 100
}

// Value snipe (settings.value): the favourite's chance against the user's own rules for this window length, while the
// window is live (the final minute is never "more than N minutes left", N ≥ 1). BTC only: the distance rule is in BTC dollars.
// heat: 0 at a coin flip, 1 at the odds line. quiet: the guard state that mutes it, when the user asked for that.
export function valueFor(model, market, feeds = feedsOf(model, market)) {
  const V = withDefaults(model.settings).value, R = V[market.horizon], now = model.now, nowSec = now / 1000;
  if (!R?.on || market.asset !== 'btc' || phaseOf(market, nowSec, model.results[market.slug]) !== 'live') return null;
  const ix = model.index.btc, last = ix?.samples?.at(-1), { ptb } = ptbOf(ix, market, 'live', nowSec);
  const secsLeft = Math.ceil(market.end - nowSec), gap = last && ptb != null ? last.px - ptb : null;
  const up = upChanceOf(sidesOf(model, market, 'live', feeds)?.up), side = up == null || up >= 0.5 ? 'up' : 'down';
  const odds = up == null ? null : side === 'up' ? up : Math.round((1 - up) * 100) / 100, minOdds = R.minOdds / 100;
  const timeOk = secsLeft > R.minMins * 60, rangeOk = gap == null ? null : Math.abs(gap) <= R.maxGap;
  const brk = model.guard?.brk?.until > now;
  // the indicators judge the underdog, or the side held in this window until the user sells out
  const bet = model.bets.find((b) => b.slug === market.slug && openNow(b, now)), h = bet && holdings(bet);
  const mine = h && Math.abs(h.up - h.down) > 0.01 ? (h.up > h.down ? 'up' : 'down') : null;
  const quiet = !V.quiet ? null : stopCardOf(model) ? 'stop' : brk ? 'break' : cooldownOf(model) ? 'cool-down' : null;
  return {
    side, odds, minOdds, heat: odds == null ? 0 : Math.max(0, Math.min(1, (odds - 0.5) / (minOdds - 0.5))),
    secsLeft, minSecs: R.minMins * 60, timeOk, gap, maxGap: R.maxGap, rangeOk,
    hit: timeOk && rangeOk === true && odds != null && odds >= minOdds, quiet,
    lights: model.lightUp ? lightsOf(model.lightUp, (mine ?? (side === 'up' ? 'down' : 'up')) === 'up' ? 1 : -1, mine != null, model.learned?.snipes?.[market.horizon] ?? null) : null,
  };
}

// what selling an open bet now would net after fees: the same figure the holding card shows
const sellNowOf = (model, b, feeds) => positionOf(b, model.books[b.slug], model.theta.value, { bookLive: bookLive(model, feeds), targetPx: model.targets?.[b.slug], targetRule: model.settings?.target })?.sellNow?.net ?? null;

function tapeRow(model, b, feeds) {
  const now = model.now, open = openNow(b, now), brk = model.guard?.brkSlugs ?? [];
  return {
    slug: b.slug, t0: b.t0, asset: b.market.asset, horizon: b.market.horizon, side: b.side.toLowerCase(),
    entry: b.entry, exit: b.status === 'closed' ? b.exitPx : null, status: isUnresolved(b, now) ? 'unresolved' : b.status, net: b.pnl,
    sellNow: open ? sellNowOf(model, b, feeds) : null,
    fees: b.fees, flags: [...(b.auto ?? []).filter((t) => t === 'fast' || t === 'revenge'), ...(brk.includes(b.slug) ? ['break'] : [])],
  };
}

// Open crypto bets first, then today's crypto bets newest first.
function tapeBets(model) {
  const today = globalThis.fmt.dayKey(model.now), open = [], todays = [];
  for (const b of model.bets) {
    if (!b.market) continue;
    if (openNow(b, model.now)) open.push(b);
    else if (dayOf(b) === today) todays.push(b);
  }
  return [...open, ...todays];
}

// Results Log, newest first: the window happening now (live: a bet still held counts at what selling now would net after
// fees, so it changes every tick), then the followed series' last 9 windows. A window's bets (one per market) count by
// their result after fees: a sale for about $0 is a loss. 'open' = no result yet (or no price), 'none' = no bet.
export function logOf(model, market, nowSec, feeds = feedsOf(model, market)) {
  const len = LEN[market.horizon], cur = windowStart(market.horizon, nowSec);
  return Array.from({ length: 10 }, (_, k) => {
    const start = cur - k * len, b = model.bets.find((x) => x.slug === slugOf(market.asset, market.horizon, start));
    const held = k === 0 && !!b && b.pnl == null && openNow(b, model.now), net = held ? sellNowOf(model, b, feeds) : b?.pnl ?? null;
    return { start, r: !b ? 'none' : net == null ? 'open' : net > 0 ? 'win' : 'loss', net, live: k === 0, held };
  });
}

function sessionOf(model) {
  const s = currentSession(model.bets, model.now);
  return s && { startedAt: s.startedAt, mins: Math.floor((model.now - s.startedAt) / 60000), bets: s.bets.length, net: s.net };
}
const brkOf = (model) => {
  const b = model.guard?.brk;
  return b && b.until > model.now ? { kind: b.kind, until: b.until, label: b.label } : null;
};

export function buildPanelState(model, ctx) {
  const now = model.now, nowSec = now / 1000, { market, mode } = marketFor(ctx, nowSec), slug = market.slug;
  const raw = model.results[slug] ?? null, phase = phaseOf(market, nowSec, raw), clock = clockOf(market, phase, nowSec);
  const ix = model.index[market.asset], last = ix?.samples?.at(-1), { ptb, projected } = ptbOf(ix, market, phase, nowSec);
  const feeds = feedsOf(model, market), lockIn = phase === 'final' ? lockInOf(model, market, nowSec) : null;
  const bet = model.bets.find((b) => b.slug === slug);

  let index = null;
  if (last) {
    let gap = ptb == null ? null : last.px - ptb, basis = 'spot';
    const lockedAvg = lockIn?.lockedGap == null ? null : ptb + lockIn.lockedGap;
    const z = gap != null && ix.sigma && clock.secsLeft ? zScore({ S: last.px, K: ptb, sigma: ix.sigma, tau: clock.secsLeft, lockedAvg }) : null;
    // in the final minute settlement is the 60 s average: the hero reads where it is on pace to close, not the spot
    if (lockIn?.n > 0 && gap != null) { gap = (lockIn.elapsed * lockIn.lockedGap + (60 - lockIn.elapsed) * gap) / 60; basis = 'close'; }
    // the page's "current price" is the 60 s average, so the panel can explain when it disagrees with the spot
    const { avg, n } = avg60(ix.samples, Math.floor(nowSec));
    index = { px: last.px, ptb, projected, gap, z, leader: gap == null ? null : gap >= 0 ? 'up' : 'down', basis,
      avgGap: ptb == null || n < 50 ? null : avg - ptb };
  }
  // one marker per order: fills of the same kind and side within 2 s merge (an order often fills at several prices)
  const markers = [];
  for (const f of bet?.fills ?? []) {
    const m = markers.at(-1), side = f.side.toLowerCase();
    if (m && m.kind === f.action && m.side === side && f.ts / 1000 - m.t <= 2) { m.cost += f.qty * f.price; m.qty += f.qty; m.fee += f.fee; m.px = m.cost / m.qty; continue; }
    markers.push({ t: f.ts / 1000, side, kind: f.action, qty: f.qty, px: f.price, cost: f.qty * f.price, fee: f.fee });
  }
  const position = bet && openNow(bet, now)
    ? positionOf(bet, model.books[slug], model.theta.value, { bookLive: bookLive(model, feeds), targetPx: model.targets?.[slug], targetRule: model.settings?.target })
    : null;
  const result = phase === 'settled' ? {
    upWon: !!raw.upWon, official: !!raw.official, closeAvg: raw.closeAvg ?? null, ptb: raw.ptb ?? null,
    margin: raw.closeAvg != null && raw.ptb != null ? raw.closeAvg - raw.ptb : null, mine: bet?.pnl != null ? { net: bet.pnl } : null,
  } : null;
  const ds = dayStats(model.bets, globalThis.fmt.dayKey(now)), tape = tapeBets(model);
  // reading aids (plan §3.1): BTC 5m and 15m from the start on, read from main.js's per-slug cache; records shipped per window length
  const ac = model.aids?.[slug], rec = model.learned?.records ?? model.aidRecords; // learned: the shipped records plus every graded watched window
  const aids = !hasAids(market) || phase === 'pre' ? null : {
    waves: ac?.waves ?? null, project: ac?.project ?? null,
    record: { waves: rec?.waves?.[market.horizon] ?? null, project: rec?.project?.[market.horizon] ?? null },
  };

  return {
    v: 1, now, key: model.key, mode, follow: seriesOf(ctx?.follow), market, phase, clock, index,
    chart: ix?.samples?.length ? chartOf(ix.samples, market, phase, ptb, nowSec, markers, projected, model.upHist?.[market.slug], aids, sigUsd(ix.sigma, last.px, model.rates?.volByHour, nowSec)) : null,
    aids,
    lockIn, sides: sidesOf(model, market, phase, feeds), value: valueFor(model, market, feeds), whale: model.whale?.[slug] ?? null, position, result, cooldown: cooldownOf(model),
    verdict: verdictOf(model, { holding: !!position, feeds }), bars: barsOf(model), stop: stopCardOf(model), brk: brkOf(model),
    tape: tape.slice(0, 12).map((b) => tapeRow(model, b, feeds)), tapeTotal: tape.length, log: logOf(model, market, nowSec, feeds),
    today: { net: ds.net, fees: ds.feesDone, bets: ds.bets, wins: ds.wins, losses: ds.losses }, // fees of the bets in net, so "after $X fees" adds up
    session: sessionOf(model), feeds,
  };
}

export function buildDashState(model) {
  const now = model.now, ds = dayStats(model.bets, globalThis.fmt.dayKey(now)), feeds = feedsOf(model);
  const open = model.bets.filter((b) => openNow(b, now)).map((b) => tapeRow(model, b, feeds)), th = model.theta;
  return {
    v: 1, now, key: model.key, feeds, verdict: verdictOf(model, { holding: open.length > 0, feeds }),
    bars: barsOf(model), stop: stopCardOf(model), brk: brkOf(model), cooldown: cooldownOf(model),
    today: { net: ds.net, gross: ds.gross, fees: ds.fees, stake: ds.stake, bets: ds.bets, wins: ds.wins, losses: ds.losses },
    session: sessionOf(model), theta: { value: th.value, n: th.n, source: th.source }, open,
    panelVisible: model.ports.some((p) => p.role === 'panel' && p.visible), balance: model.balance ?? null,
    gatewayPaused: !!model.gateway?.stopped || (model.gateway?.pausedUntil ?? 0) > now,
    clockOffsetMs: Math.round(model.clockOffset || 0), audioBlocked: !!model.audioBlocked, dataVersion: model.dataVersion,
    rec: model.rec,
    // what the window history taught, for Settings: each length's snipe result at the user's rule, and the history's size
    whales: model.whaleLive?.recs ?? null, // the whale signals' live records, for Settings › Whales (main.js whaleStep)
    learned: model.learned && { snipes: Object.fromEntries(Object.entries(model.learned.snipes ?? {}).map(([hz, s]) => [hz, { all: s.all, from: s.from, to: s.to }])), hist: model.learned.hist, at: model.learned.at },
  };
}

// The Reading's live record per window length (plan §3.4): grades with a result; a score of 50 leans nowhere. Only grades
// of the needle as it is now (v 2, the charts' own chance since 2026-12-16): the older needle sat on the market's odds.
// right: the score's side won; market: the market's favorite at the checkpoint (Up chance ≥ 50%) won.
export function finishRecord(rows) {
  const r4 = (k, n) => (n ? Math.round((k / n) * 1e4) / 1e4 : null);
  return Object.fromEntries(['5m', '15m'].map((h) => {
    const xs = rows.filter((g) => g.horizon === h && g.upWon != null && g.finish?.v === 2 && g.finish.score !== 50);
    const right = xs.filter((g) => g.finish.side === (g.upWon ? 'up' : 'down')).length;
    const market = xs.filter((g) => (g.finish.marketUp >= 0.5) === !!g.upWon).length;
    return [h, { n: xs.length, right: r4(right, xs.length), market: r4(market, xs.length) }];
  }));
}
