// Polymarket's international site (polymarket.com): the same BTC 5m and 15m windows as Polymarket US (same start times,
// slug btc-updown-{5m|15m}-{start}), whose trades are public and name the wallet behind each. Public endpoints, no
// account, nothing sent but the window and the size: gamma-api (window -> condition id and result, up to 20 windows a
// request) and data-api /v2/trades (taker fills of FILL_USD or more, joined into orders, kept from $50: the wallet
// records count them all, for more evidence on each wallet; only bets of $200 or more move the needle, research/big_bets.mjs).
// - The windows on screen are polled every 5 s (the BTC index's slowest poll; the needle has no use for fresher), for
//   the Whales line.
// - Every BTC window that closes, watched or not (from a day back at start-up, as the window history), is read once
//   after its result is in, and its bets grow the wallet records (onSettled). At most one such request every 10 s, so a
//   missed day (about 400 requests) catches up in about an hour, in the background.
// One request at a time. A refusal (429) or an error pauses everything for its Retry-After (60 s without one).
import { joinBets } from './history.js';
import { FEED_USD } from './aids.js';

export const MIN_USD = FEED_USD;
// The size floor is per fill, not per order: an order that fills in pieces under $50 never came back at $50 (about 1
// bet of $200+ a window, 2026-12-17). At $10 every bet of $200+ that no floor finds came back, still in one request.
const FILL_USD = 10;
const TRADES = 'https://data-api.polymarket.com/v2/trades', GAMMA = 'https://gamma-api.polymarket.com/events';
const LIVE_MS = 5e3, SWEEP_MS = 10e3, PAUSE_MS = 60e3, SETTLE_S = 120; // a result takes a minute or two to post
const HZ = { '5m': 300, '15m': 900 };
export const intlSlug = (hz, start) => `btc-updown-${hz}-${start}`;

// a data-api trade -> a bet (history.js joinBets), or null for a sale or an unlabeled outcome
export function betOf(t) {
  if (t.side !== 'BUY' || (t.outcome !== 'Up' && t.outcome !== 'Down') || !(t.price > 0 && t.price < 1) || !(t.size > 0)) return null;
  return { t: t.timestamp, up: t.outcome === 'Up' ? 1 : -1, q: t.price, usd: t.size * t.price, wallet: t.proxy_wallet };
}

// cache: 'no-store' skips the browser's own copy (see bets)
export function createIntl({ fetchFn = (u) => fetch(u, { cache: 'no-store' }), nowMs = () => Date.now(), sweptTo = 0, onSettled = () => {}, onSwept = () => {} } = {}) {
  const ids = new Map(); // slug -> { c, up } (up: 1 | 0 | null until settled) | null (no such window there)
  const live = new Map(); // slug -> { bets, at (ms of the last poll) }
  let want = [], busy = false, pauseUntil = 0, lastSweep = 0, state = 'off', swept = sweptTo;

  async function json(url) {
    const r = await fetchFn(url);
    if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.retry = Number(r.headers?.get?.('retry-after')) * 1000 || PAUSE_MS; throw e; }
    return r.json();
  }
  async function lookup(slugs) { // condition ids and results, 20 windows a request
    const ev = await json(`${GAMMA}?${slugs.slice(0, 20).map((s) => `slug=${s}`).join('&')}`), by = new Map(ev.map((e) => [e.slug, e]));
    for (const s of slugs.slice(0, 20)) {
      const m = by.get(s)?.markets?.[0], px = m?.outcomePrices ? JSON.parse(m.outcomePrices) : null;
      ids.set(s, m ? { c: m.conditionId, up: px?.[0] === '1' ? 1 : px?.[1] === '1' ? 0 : null } : null);
    }
  }
  // every taker buy of $50 or more so far, pieces of one order joined (each piece $10 or more). The trade list may be
  // kept 5 minutes by polymarket.com's CDN and the browser (Cache-Control max-age=300): the same address gave the same
  // list for 50 s and more while new bets came in (2026-12-17), so each read asks its own address (at=, the read's ms)
  async function bets(c) {
    const out = [], at = nowMs();
    let cur = null;
    do {
      const d = await json(`${TRADES}?condition=${c}&filter_type=CASH&filter_amount=${FILL_USD}&limit=1000${cur ? `&cursor=${cur}` : ''}&at=${at}`);
      for (const t of d.data ?? []) { const b = betOf(t); if (b) out.push(b); }
      cur = d.pagination?.has_more ? d.pagination.next_cursor : null;
    } while (cur);
    return joinBets(out).filter((b) => b.usd >= MIN_USD);
  }
  // the next closed window to read for the wallet records, or null: windows end every 5 minutes, and a 15m one ends
  // with every third
  const nextClosed = (now) => {
    const t = Math.max(swept + 300, Math.floor((now / 1000 - 86400) / 300) * 300 + 300);
    if (t > now / 1000 - SETTLE_S) return null;
    return [intlSlug('5m', t - 300), ...(t % 900 === 0 ? [intlSlug('15m', t - 900)] : [])].map((s) => ({ s, end: t }));
  };
  let sweepList = [];

  async function step(now) {
    // 1. a window on screen whose condition id is unknown
    const unknown = want.filter((s) => !ids.has(s));
    if (unknown.length) return lookup(unknown);
    // 2. the window on screen polled longest ago, once 5 s have passed
    const due = want.map((s) => ({ s, at: live.get(s)?.at ?? 0 })).filter((x) => ids.get(x.s) && now - x.at >= LIVE_MS).sort((a, b) => a.at - b.at)[0];
    if (due) { const b = await bets(ids.get(due.s).c); live.set(due.s, { bets: b, at: now }); state = 'live'; return; }
    // 3. the wallet records: one closed window, at most every 10 s
    if (now - lastSweep < SWEEP_MS) return;
    if (!sweepList.length) sweepList = nextClosed(now) ?? [];
    if (!sweepList.length) return;
    lastSweep = now;
    const head = sweepList[0];
    if (!ids.has(head.s) || ids.get(head.s)?.up == null) {
      if (ids.has(head.s) && ids.get(head.s) === null) { sweepList.shift(); if (!sweepList.length) { swept = head.end; onSwept(swept); } return; }
      return lookup(sweepList.map((x) => x.s)); // the result may not be posted yet: tried again in 10 s
    }
    const id = ids.get(head.s), b = await bets(id.c);
    onSettled(head.s, b, id.up);
    sweepList.shift();
    if (!sweepList.length) { swept = head.end; onSwept(swept); }
  }

  return {
    // once a second: the international slugs on screen now
    tick(slugs) {
      want = slugs;
      for (const k of live.keys()) if (!slugs.includes(k)) live.delete(k);
      const now = nowMs();
      if (busy || now < pauseUntil) return;
      busy = true;
      step(now).catch((e) => { pauseUntil = nowMs() + (e.retry ?? PAUSE_MS); state = 'paused'; })
        .finally(() => { busy = false; });
    },
    // the bets of a window on screen, or null when it has not been read in the last 3 polls (the feed is down)
    bets(slug) { const x = live.get(slug); return x && nowMs() - x.at <= 3 * LIVE_MS + 5e3 ? x.bets : null; },
    // the end of the last closed window already in the records (the bundled file's or an earlier session's)
    sweptFrom(t) { swept = Math.max(swept, t); },
    status: () => state,
    swept: () => swept,
  };
}
