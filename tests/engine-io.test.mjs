// node extension/tests/engine-io.test.mjs  (Node 22+; no dependencies). E1's pure I/O parts with a fake fetch and a fake WebSocket.
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import { gatewayGet, parseCandles, fetchOdds, fetchSettlement, clockOffsetOf } from '../engine/feeds.js';
import { createFillsPoller } from '../engine/fills.js';
import { createMarketSocket, parseBook, renewDue } from '../engine/ws.js';
import { slugOf } from '../lib/markets.js';

const calls = [];
let replies = [];
globalThis.fetch = async (url, opts) => {
  calls.push({ url, opts });
  const r = replies.shift();
  if (!r) throw new Error('network down');
  return new Response(r.body == null ? '' : JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers ?? {} });
};
const reply = (...rs) => { replies = rs; calls.length = 0; };
const flush = () => new Promise((r) => setTimeout(r, 0));

// parseCandles: printed candles only, "crypto:" stripped, numbers
assert.deepEqual(parseCandles({ series: [{ asset: { symbol: 'crypto:BTC' }, candles: [
  { timestamp: 105, close: '48001.5', tickCount: 3 }, { timestamp: 100, close: '48000', tickCount: 2 }, { timestamp: 110, close: '0', tickCount: 0 },
] }] }), { btc: [{ timestamp: 100, px: 48000 }, { timestamp: 105, px: 48001.5 }] });
assert.deepEqual(parseCandles(null), {});

// gatewayGet: 429 pauses max(Retry-After, 60 s); the third 429 within an hour stops; paused or stopped sends nothing
{
  const gw = { pausedUntil: 0, hits: [], stopped: false };
  reply({ status: 429, headers: { 'retry-after': '5', date: new Date().toUTCString() } });
  const t0 = Date.now(), r = await gatewayGet(gw, '/x');
  assert.equal(r.status, 429);
  assert.ok(gw.pausedUntil >= t0 + 60e3 && gw.pausedUntil < Date.now() + 61e3);
  assert.equal(gw.dates.length, 1);
  assert.equal(await gatewayGet(gw, '/x'), null); // paused
  assert.equal(calls.length, 1);
  reply({ status: 429, headers: { 'retry-after': '120' } });
  gw.pausedUntil = 0;
  await gatewayGet(gw, '/x');
  assert.ok(gw.pausedUntil >= Date.now() + 119e3);
  assert.equal(gw.stopped, false);
  reply({ status: 429 });
  gw.pausedUntil = 0;
  await gatewayGet(gw, '/x');
  assert.equal(gw.stopped, true);
  gw.pausedUntil = 0;
  assert.equal(await gatewayGet(gw, '/x'), null);
  // hits older than an hour do not count
  const gw2 = { pausedUntil: 0, hits: [Date.now() - 3601e3, Date.now() - 3700e3], stopped: false };
  reply({ status: 429 });
  await gatewayGet(gw2, '/x');
  assert.equal(gw2.stopped, false);
  assert.equal(gw2.hits.length, 1);
  // network failure -> null; 200 -> json
  const ok = { pausedUntil: 0, hits: [], stopped: false };
  reply();
  assert.equal(await gatewayGet(ok, '/x'), null);
  reply({ body: { a: 1 } });
  assert.deepEqual((await gatewayGet(ok, '/x')).json, { a: 1 });
}

// fetchOdds: the point labelled t is the price at t + 60
{
  const gw = { pausedUntil: 0, hits: [], stopped: false };
  reply({ body: { history: [{ timestamp: 1000, longPrice: '0.55', shortPrice: 0.46 }] } });
  assert.deepEqual(await fetchOdds(gw, 'cpc-btc-updown-5m-x', 900, 1100), [{ t: 1060, upAsk: 0.55, downAsk: 0.46 }]);
  assert.match(calls[0].url, /price-history\?symbol=cpc-btc-updown-5m-x&timestamp\.startTimestamp=900&timestamp\.endTimestamp=1100&fidelity=1$/);
  reply({ status: 500 });
  assert.deepEqual(await fetchOdds(gw, 's', 0, 1), []);
}

// fetchSettlement: 1, 0, or null while unresolved, for an empty body or a 404
{
  const gw = { pausedUntil: 0, hits: [], stopped: false };
  const market = (status, longPx) => ({ market: { status, marketSides: [{ long: false, price: String(1 - longPx) }, { long: true, price: String(longPx) }] } });
  reply({ body: market('MARKET_STATUS_RESOLVED', 1) }); assert.equal(await fetchSettlement(gw, 'cpc-btc-updown-5m-x'), 1);
  assert.match(calls[0].url, /\/v1\/market\/slug\/cpc-btc-updown-5m-x$/);
  reply({ body: market('MARKET_STATUS_RESOLVED', 0) }); assert.equal(await fetchSettlement(gw, 's'), 0);
  reply({ body: market('MARKET_STATUS_OPEN', 0.42) }); assert.equal(await fetchSettlement(gw, 's'), null);
  reply({ body: null }); assert.equal(await fetchSettlement(gw, 's'), null);
  reply({ status: 404, body: { code: 5 } }); assert.equal(await fetchSettlement(gw, 's'), null);
}

// clockOffsetOf: median of (Date header + 500 − receipt)
{
  const d = Date.UTC(2026, 11, 12, 22, 0, 0);
  const at = (ms) => ({ date: new Date(d).toUTCString(), at: d + ms });
  assert.equal(clockOffsetOf([at(100), at(300), at(-2000)]), 400); // offsets 400, 200, 2500
  assert.equal(clockOffsetOf([at(100), at(300)]), 300);
  assert.equal(clockOffsetOf([]), 0);
}

// fills poller
const trade = (id, slug = 'cpc-btc-updown-5m-2026-12-12-2210z') => ({ trade: { id, marketSlug: slug, aggressorExecution: {
  order: { intent: 'ORDER_INTENT_BUY_LONG', action: 'ORDER_ACTION_BUY' }, lastPx: { value: '0.55' }, lastShares: '10', aggressor: true,
  commissionNotionalCollected: { value: '0.17' }, transactTime: '2026-12-12T22:11:00.123456789Z' } } });
const sign = async () => ({ 'X-PM-Access-Key': 'k', 'X-PM-Timestamp': '1', 'X-PM-Signature': 's' });
function poller(stored = new Set()) {
  const seen = { data: [], http: [], status: [] };
  const p = createFillsPoller({
    getSigner: () => sign, isStored: async (x) => stored.has(x.id),
    onData: (d) => seen.data.push(d), onStatus: (f) => seen.status.push(f), onHttp: (s) => seen.http.push(s),
  });
  return { p, seen };
}

// the incremental poll stops at a page holding a known trade id, and reports only the new items
{
  const { p, seen } = poller(new Set(['t2']));
  reply({ body: { activities: [trade('t3'), trade('t2'), trade('t1')], nextCursor: 'c1', eof: false } }, { body: { activities: [trade('t0')], eof: true } });
  p.tick(Date.now(), 0);
  await flush(); await flush(); await flush();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/v1\/portfolio\/activities\?limit=10$/);
  assert.equal(calls[0].opts.headers['X-PM-Access-Key'], 'k');
  assert.deepEqual(seen.data.map((d) => d.fills.map((f) => f.id)), [['t3', 't1']]);
  assert.equal(seen.data[0].fills[0].px, 0.55);
  assert.equal(seen.status.at(-1).fails, 0);
  // cadence: no new request before cadenceMs has passed
  p.tick(Date.now(), 30e3);
  await flush();
  assert.equal(calls.length, 1);
}
// the incremental poll follows nextCursor while every item is new
{
  const { p, seen } = poller();
  reply({ body: { activities: [trade('a')], nextCursor: 'c 1', eof: false } }, { body: { activities: [trade('b')], eof: true } });
  p.tick(Date.now(), 0);
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /limit=10&cursor=c%201$/);
  assert.deepEqual(seen.data[0].fills.map((f) => f.id), ['a', 'b']);
}
// a new deposit reaches onData as cash; a stored one does not
{
  const { p, seen } = poller(new Set(['t1', 'd0']));
  const dep = (id) => ({ type: 'ACTIVITY_TYPE_ACCOUNT_DEPOSIT', accountBalanceChange: { transactionId: id, status: 'ACCOUNT_BALANCE_CHANGE_STATUS_COMPLETED',
    amount: { value: '25' }, createTime: '2026-12-12T22:00:00Z' } });
  reply({ body: { activities: [dep('d1'), trade('t1'), dep('d0')], eof: true } });
  p.tick(Date.now(), 0);
  for (let i = 0; i < 4; i++) await flush();
  assert.deepEqual(seen.data.map((d) => [d.fills.length, d.resolutions.length, d.cash.map((c) => [c.id, c.amount])]), [[0, 0, [['d1', 25]]]]);
}
// backfill pages with limit=100 until a page whose items are all stored
{
  const { p, seen } = poller(new Set(['x2', 'x3']));
  reply({ body: { activities: [trade('x1'), trade('x2')], nextCursor: 'c1' } }, { body: { activities: [trade('x3')], nextCursor: 'c2' } }, { body: { activities: [trade('x4')] } });
  await p.backfill();
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /limit=100$/);
  assert.deepEqual(seen.data[0].fills.map((f) => f.id), ['x1']);
}
// rescan re-reads every page to the end and hands back stored ids too (they get overwritten); true when it finished
{
  const { p, seen } = poller(new Set(['x1', 'x2']));
  reply({ body: { activities: [trade('x1')], nextCursor: 'c1' } }, { body: { activities: [trade('x2')], eof: true } });
  assert.equal(await p.rescan(), true);
  assert.equal(calls.length, 2);
  assert.deepEqual(seen.data[0].fills.map((f) => f.id), ['x1', 'x2']);
  reply({ status: 500 });
  assert.equal(await p.rescan(), false);
}
// 401 and 429: onHttp, then nothing until refresh()
for (const status of [401, 429]) {
  const { p, seen } = poller();
  reply({ status });
  p.tick(Date.now(), 0);
  await flush(); await flush();
  assert.deepEqual(seen.http, [status]);
  assert.equal(seen.status.at(-1).fails, 1);
  reply({ body: { activities: [], eof: true } });
  p.tick(Date.now() + 1e6, 0);
  await p.backfill();
  assert.equal(calls.length, 0);
  p.refresh();
  p.tick(Date.now(), 30e3); // refresh makes the next tick poll whatever the cadence
  await flush(); await flush();
  assert.equal(calls.length, 1);
}

// market socket: subscribe, replace the subscription, parse books, give up after 3 failed opens
{
  const sockets = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
    send(s) { this.sent.push(JSON.parse(s)); }
    close() { this.readyState = 3; this.onclose?.(); }
    open() { this.readyState = 1; this.onopen?.(); }
    fail() { this.onerror?.(); this.close(); }
  };
  const swCalls = [], books = [], statuses = [], trades = [], errors = [];
  let gaveUp = 0;
  const s = createMarketSocket({
    getSigner: () => sign, sw: async (m) => { swCalls.push(m.t); return { ok: true }; },
    onBook: (slug, b, md) => books.push([slug, b, md]), onTrade: (t) => trades.push(t), onError: (m) => errors.push(m),
    onStatus: (st) => statuses.push(st), onGiveUp: () => gaveUp++,
  });
  const say = (sock, o) => sock.onmessage({ data: JSON.stringify(o) });
  s.tick(Date.now()); // no slugs: nothing
  assert.equal(sockets.length, 0);
  s.setSlugs(['b', 'a']);
  s.tick(Date.now());
  await flush();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'wss://api.polymarket.us/v1/ws/markets');
  assert.deepEqual(swCalls, ['sw.wsHeaders']); // the header rule is in place before the socket opens
  sockets[0].open();
  assert.deepEqual(swCalls, ['sw.wsHeaders', 'sw.wsClear']);
  assert.deepEqual(sockets[0].sent, [{ subscribe: { requestId: 'MARKET_DATA-1', subscriptionType: 'SUBSCRIPTION_TYPE_MARKET_DATA', marketSlugs: ['a', 'b'] } }]);
  s.setSlugs(['a', 'b']); // same set: no change
  // TRADE: the same list again sends nothing, unless renewed (a subscription that streams nothing)
  s.setSlugs(['a', 'b'], { tradeSlugs: ['a'] }); s.setSlugs(['a', 'b'], { tradeSlugs: ['a'] }); s.setSlugs(['a', 'b'], { tradeSlugs: ['a'], renew: true });
  assert.deepEqual(sockets[0].sent.splice(1), [{ subscribe: { requestId: 'TRADE-2', subscriptionType: 'SUBSCRIPTION_TYPE_TRADE', marketSlugs: ['a'] } },
    { unsubscribe: { request_id: 'TRADE-2' } }, { subscribe: { requestId: 'TRADE-3', subscriptionType: 'SUBSCRIPTION_TYPE_TRADE', marketSlugs: ['a'] } }]);
  s.setSlugs(['a', 'b']); // TRADE off again
  sockets[0].sent.splice(1);
  // when to renew: subscribed before the window opened and nothing since; or a quiet minute while it trades; at most 3 times
  const W = { open: 1000, end: 1300 };
  assert.deepEqual([renewDue({ ...W, sub: 950 }, 999), renewDue({ ...W, sub: 950 }, 1000), renewDue({ ...W, sub: 950, seen: 1001 }, 1002)], [false, true, false]);
  assert.deepEqual([renewDue({ ...W, sub: 1010, seen: 1020 }, 1079), renewDue({ ...W, sub: 1010, seen: 1020 }, 1080), renewDue({ ...W, sub: 1010 }, 1070)], [false, true, true]);
  assert.deepEqual([renewDue({ ...W, sub: 1010, renews: 3 }, 1100), renewDue({ ...W, sub: 950 }, 1300), renewDue({ sub: 950 }, 1100)], [false, false, false]);
  s.setSlugs(['c']);
  assert.deepEqual(sockets[0].sent.slice(1), [{ unsubscribe: { request_id: 'MARKET_DATA-1' } }, { subscribe: { requestId: 'MARKET_DATA-4', subscriptionType: 'SUBSCRIPTION_TYPE_MARKET_DATA', marketSlugs: ['c'] } }]);
  // an error reply before any MARKET_DATA is a refused subscribe: close, then reconnect after the backoff
  say(sockets[0], { error: 'too many subscriptions' });
  assert.equal(statuses.at(-1), 'down');
  assert.deepEqual(errors, []);
  s.tick(Date.now());
  assert.equal(sockets.length, 1); // still backing off
  s.tick(Date.now() + 1500);
  await flush();
  assert.equal(sockets.length, 2);
  // three failed attempts in a row (the refused subscribe counts: that socket never held a minute) -> onGiveUp once,
  // then a 5-minute wait
  sockets[1].fail();
  s.tick(Date.now() + 10e3); await flush(); sockets[2].fail();
  assert.equal(gaveUp, 1);
  s.tick(Date.now() + 200e3); await flush();
  assert.equal(sockets.length, 3);
  s.tick(Date.now() + 301e3); await flush();
  assert.equal(sockets.length, 4);
  // stall: 60 s of silence reopens the socket, but only while a subscribed window trades (an ended one goes quiet for good)
  const t = Math.floor(Date.now() / 60e3) * 60;
  const ended = slugOf('btc', '5m', t - 3600), trading = slugOf('btc', '1h', t - 60);
  sockets[3].open();
  s.setSlugs([ended]);
  s.tick(Date.now() + 61e3);
  assert.equal(sockets[3].readyState, 1);
  s.setSlugs([ended, trading]);
  s.tick(Date.now() + 61e3);
  assert.equal(sockets[3].readyState, 3);
  assert.equal(statuses.at(-1), 'down');
  s.tick(Date.now() + 62e3); await flush();
  assert.equal(sockets.length, 5);
  sockets[4].open();
  // no slugs closes the socket and reports off
  s.setSlugs([]);
  assert.equal(statuses.at(-1), 'off');
  assert.equal(sockets[4].readyState, 3);
  assert.deepEqual(parseBook({}), { bids: [], offers: [] });
}

// market socket with TRADE (recorder): two subscriptions replaced independently, sync, stale ids, the error policy,
// the 15 s stall, offline retries and stats
{
  const sockets = [], books = [], trades = [], errors = [], handlers = {};
  globalThis.WebSocket = class {
    constructor() { this.readyState = 0; this.sent = []; this.extensions = 'permessage-deflate'; sockets.push(this); }
    send(x) { this.sent.push(JSON.parse(x)); }
    close() { this.readyState = 3; this.onclose?.(); }
    open() { this.readyState = 1; this.onopen?.(); }
    fail() { this.onerror?.(); this.close(); }
  };
  globalThis.addEventListener = (ev, f) => { handlers[ev] = f; };
  let gaveUp = 0;
  const s = createMarketSocket({
    getSigner: () => sign, sw: async () => ({ ok: true }), onStatus: () => {}, onGiveUp: () => gaveUp++,
    onBook: (slug, b, md) => books.push([slug, b, md]), onTrade: (t) => trades.push(t), onError: (m) => errors.push(m),
  });
  delete globalThis.addEventListener;
  const say = (o) => { const data = JSON.stringify(o); sockets.at(-1).onmessage({ data }); return data.length; };
  const subs = () => sockets.at(-1).sent.splice(0);
  const SUB = (type, n, slugs) => ({ subscribe: { requestId: `${type}-${n}`, subscriptionType: `SUBSCRIPTION_TYPE_${type}`, marketSlugs: slugs } });
  s.setSlugs(['b', 'a', 'a'], { tradeSlugs: ['a'] });
  s.tick(Date.now()); await flush();
  sockets[0].open();
  assert.deepEqual(subs(), [SUB('MARKET_DATA', 1, ['a', 'b']), SUB('TRADE', 2, ['a'])]);
  s.setSlugs(['a', 'b', 'c'], { tradeSlugs: ['a'] }); // only MD changes
  assert.deepEqual(subs(), [{ unsubscribe: { request_id: 'MARKET_DATA-1' } }, SUB('MARKET_DATA', 3, ['a', 'b', 'c'])]);
  s.setSlugs(['a', 'b', 'c'], { tradeSlugs: ['c'] }); // only TRADE changes
  assert.deepEqual(subs(), [{ unsubscribe: { request_id: 'TRADE-2' } }, SUB('TRADE', 4, ['c'])]);
  // synced: false after an MD subscribe, still false after a stale id (counted, passed on), true on the current id
  assert.equal(s.synced(), false);
  const md = { marketSlug: 'a', bids: [{ px: { value: '0.54' }, qty: '10.5' }], offers: [{ px: { value: '0.55' }, qty: '3' }] };
  let bytes = say({ requestId: 'MARKET_DATA-1', marketData: md });
  assert.deepEqual([s.synced(), s.stats().staleSubMsgs, books.length], [false, 1, 1]);
  bytes += say({ requestId: 'MARKET_DATA-3', marketData: md });
  assert.equal(s.synced(), true);
  assert.deepEqual(books[1], ['a', { bids: [{ px: 0.54, qty: 10.5 }], offers: [{ px: 0.55, qty: 3 }] }, md]);
  // a trade goes to onTrade, not onBook
  const tr = { marketSlug: 'c', id: 'T1', price: { value: '0.47' } };
  bytes += say({ requestId: 'TRADE-4', trade: tr });
  assert.deepEqual([trades, books.length, s.stats().staleSubMsgs], [[tr], 2, 1]);
  const st = s.stats();
  assert.deepEqual([st.wireBytes, st.ext], [bytes, 'permessage-deflate']);
  assert.ok(st.busyMs >= 0);
  // an error after MARKET_DATA flowed: onError once, the socket stays and nothing reconnects
  say({ error: 'subscription rejected' });
  assert.deepEqual([errors.length, sockets[0].readyState], [1, 1]);
  s.tick(Date.now() + 5000); await flush();
  assert.equal(sockets.length, 1);
  // stall: 15 s of silence while TRADE is on (a 1h window that trades, so the trading rule holds)
  const t = Math.floor(Date.now() / 60e3) * 60, live = slugOf('btc', '1h', t - 60);
  s.setSlugs([live], { tradeSlugs: [live] });
  say({ requestId: 'x' });
  s.tick(Date.now() + 14e3);
  assert.equal(sockets[0].readyState, 1);
  s.tick(Date.now() + 15.5e3);
  assert.equal(sockets[0].readyState, 3);
  s.tick(Date.now() + 20e3); await flush();
  sockets[1].open();
  s.setSlugs([live]); // TRADE off: back to 60 s
  say({ requestId: 'x' });
  s.tick(Date.now() + 30e3);
  assert.equal(sockets[1].readyState, 1);
  s.tick(Date.now() + 61e3);
  assert.equal(sockets[1].readyState, 3);
  // offline: failed opens are not counted (no give-up, no 5-minute wait: each retry comes 2 s later)
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  for (let i = 0; i < 4; i++) {
    const k = sockets.length;
    s.tick(Date.now() + 2100); await flush();
    assert.equal(sockets.length, k + 1);
    sockets.at(-1).fail();
  }
  assert.equal(gaveUp, 0);
  // online: a failure counts and backs off, and the online event retries at once
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  s.tick(Date.now() + 2100); await flush();
  sockets.at(-1).fail();
  const k = sockets.length;
  s.tick(Date.now() + 2100); await flush();
  assert.equal(sockets.length, k);
  handlers.online();
  s.tick(Date.now()); await flush();
  assert.equal(sockets.length, k + 1);
  s.close();
}

// market socket under a fake clock: a refused TRADE, a feed that goes quiet after each snapshot, and a socket that held
{
  const realNow = Date.now, micro = async () => { for (let i = 0; i < 20; i++) await null; };
  let T = Date.UTC(2026, 11, 13, 4, 0, 30), mode = 'quiet', heads = 0, gaveUp = 0;
  Date.now = () => T;
  const sockets = [], errors = [];
  globalThis.WebSocket = class {
    constructor() { this.readyState = 0; sockets.push(this); }
    send(x) {
      const o = JSON.parse(x).subscribe, say = (m) => queueMicrotask(() => this.readyState === 1 && this.onmessage({ data: JSON.stringify(m) }));
      if (o?.subscriptionType === 'SUBSCRIPTION_TYPE_TRADE' && mode === 'refuse') say({ error: 'subscription not allowed' });
      // the refused TRADE's error overtakes the MD snapshot sent just before it
      if (o?.subscriptionType === 'SUBSCRIPTION_TYPE_MARKET_DATA') queueMicrotask(() => say({ requestId: o.requestId, marketData: { marketSlug: o.marketSlugs[0], bids: [], offers: [] } }));
    }
    close() { this.readyState = 3; this.onclose?.(); }
  };
  const live = [slugOf('btc', '1h', Date.UTC(2026, 11, 13, 4) / 1000)];
  const make = () => createMarketSocket({
    getSigner: () => sign, sw: async (m) => { if (m.t === 'sw.wsHeaders') heads++; return { ok: true }; },
    onStatus: () => {}, onGiveUp: () => gaveUp++, onBook: () => {}, onError: (m) => errors.push(m),
  });
  const step = async (s, ms = 1000) => {
    T += ms; s.tick(T); await micro();
    const w = sockets.at(-1);
    if (w?.readyState === 0) { w.readyState = 1; w.onopen(); await micro(); }
  };

  // TRADE refused, its error ahead of the first MARKET_DATA: onError, and the caller drops TRADE on its next tick as main.js
  // does; no close, no reconnect loop
  mode = 'refuse';
  let s = make();
  for (let i = 0; i < 60; i++) {
    s.setSlugs(live, { tradeSlugs: errors.length ? [] : live });
    await step(s);
    if (sockets.at(-1)?.readyState === 1) sockets.at(-1).onmessage({ data: '{}' }); // the books keep flowing
  }
  assert.deepEqual([errors.length, sockets.length, heads, sockets[0].readyState], [1, 1, 1, 1]);
  s.close();

  // the feed answers each subscribe with a snapshot, then goes quiet: stall closes count as failed attempts, so the give-up
  // probe and its 5-minute wait bound the handshakes (it used to reconnect every ~16 s, about 216 an hour)
  mode = 'quiet'; heads = 0; sockets.length = 0;
  s = make();
  s.setSlugs(live, { tradeSlugs: live });
  for (let i = 0; i < 3600; i++) await step(s);
  assert.ok(heads <= 40 && gaveUp >= 8, `${heads} handshakes and ${gaveUp} give-ups in an hour of a quiet feed`);
  s.close();

  // a socket that held a minute resets the backoff: when the server drops it, the reconnect comes 1 s later
  T += 3600e3; sockets.length = 0;
  s = make();
  s.setSlugs(live);
  await step(s);
  for (let i = 0; i < 70; i++) { sockets[0].onmessage({ data: '{}' }); await step(s); }
  sockets[0].close();
  await step(s, 1100);
  assert.equal(sockets.length, 2);
  s.close();
  Date.now = realNow;
}

console.log('engine-io ok');
