// node extension/tests/engine-main.test.mjs  (Node 22.15+; no dependencies). engine/main.js wiring: boot, the persisted
// signed-call stop, keyChanged, panel push throttling, results pruning, the deck port and the settings retry. chrome.*, Worker,
// WebSocket and location are stubbed; engine/db.js and engine/keystore.js are swapped for in-memory fakes, so nothing hits
// the network.
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import { pageSlugOf, slugOf } from '../lib/markets.js';
import { effSeconds } from '../lib/math.js';

const F = globalThis.__fake = { intl: {}, db: {}, key: true, status: 200, signed: [], signNow: [], workers: [], reloads: 0, swFails: 0, settings: null, errors: [], index: [], notes: [], sockets: [], wsOpen: false, candles: false, settled: {}, settleAsked: [] };
const FAKES = {
  'fake:db': `const KEY = { resolutions: 'slug', results: 'slug', tags: 'slug', meta: 'k', rec: 'k', recgaps: 'from', recclock: 'at', snipes: 'slug', grades: 'slug', history: 'slug', grid: 'h', wallets: 'w' }, S = globalThis.__fake.db, st = (n) => (S[n] ??= new Map());
    export const get = async (s, k) => st(s).get(k);
    export const getAll = async (s) => [...st(s).values()];
    export const put = async (s, rows) => { for (const r of [rows].flat()) st(s).set(r[KEY[s] ?? 'id'], r); };
    export const putMany = async (b) => { for (const [s, rows] of Object.entries(b)) await put(s, rows); };
    export const del = async (s, k) => { st(s).delete(k); };
    export const logEvent = async (r) => { st('events').set(st('events').size + 1, r); };`,
  'fake:keystore': `const F = globalThis.__fake;
    export const loadSigner = async (now) => (F.key ? { keyId: 'k', sign: async () => { F.signNow.push(now?.()); return {}; } } : null);
    export async function signedFetch(sign, path) {
      await sign('GET', path); F.signed.push(path);
      return { status: F.status, json: F.status === 200 ? { balances: [{ currentBalance: { value: '12.5' } }], activities: [], eof: true } : null, date: null };
    }`,
};
registerHooks({
  resolve(spec, ctx, next) {
    const r = next(spec, ctx), m = r.url.match(/\/engine\/(db|keystore)\.js$/);
    return m ? { url: `fake:${m[1]}`, shortCircuit: true } : r;
  },
  load: (url, ctx, next) => (FAKES[url] ? { format: 'module', source: FAKES[url], shortCircuit: true } : next(url, ctx)),
});

const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms = 0, ...a) => realTimeout(f, ms / 100, ...a); // the 500 ms retries and the 5 s reload, 100× faster
const sleep = (ms) => new Promise((r) => realTimeout(r, ms));
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const until = async (cond, what) => { for (let i = 0; i < 400 && !cond(); i++) await sleep(5); assert.ok(cond(), what); };
console.error = (...a) => F.errors.push(a.join(' '));
// WebAudio: a context that runs and keeps the pitch of every note it is given (engine/alerts.js playTone)
F.tones = [];
globalThis.AudioContext = class {
  state = 'running'; currentTime = 0; destination = {};
  async resume() {}
  createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (x) => x }; }
  createOscillator() { const o = { frequency: {}, connect: (x) => x, start() { F.tones.push(o.frequency.value); }, stop() {} }; return o; }
};

const conn = [];
globalThis.chrome = { runtime: {
  id: 'ext', getURL: (p) => `chrome-extension://ext/${p}`,
  onConnect: { addListener: (f) => conn.push(f) }, onMessage: { addListener: (f) => { F.onMessage = f; } },
  sendMessage: async (m) => {
    if (m.t === 'sw.notify') F.notes.push(m);
    if (m.t !== 'sw.getSettings') return { ok: true };
    if (F.swFails-- > 0) throw new Error('Receiving end does not exist');
    return F.settings ?? {};
  },
} };
globalThis.Worker = class { constructor() { F.workers.push(this); } postMessage() {} }; // the learn worker never answers here
// every attempt is logged; it throws unless a test opens sockets (F.wsOpen), then the test drives onopen/onmessage itself
globalThis.WebSocket = class {
  constructor(url) { Object.assign(this, { url, sent: [], readyState: 0 }); F.sockets.push(this); if (!F.wsOpen) throw new Error('no sockets in tests'); }
  send(x) { this.sent.push(JSON.parse(x)); }
  close() { this.readyState = 3; this.closed = true; this.onclose?.(); }
};
globalThis.location = { reload: () => F.reloads++ };
globalThis.IDBKeyRange = { upperBound: (upper, open) => ({ upper, open }), lowerBound: (lower) => ({ lower }) }; // the recorder's hourly prune
const AID_RECORDS = fs.readFileSync(new URL('../data/aid-records.json', import.meta.url), 'utf8');
// F.candles: a made-up hour of 5 s index closes for each asset asked, wavy enough for the aids
const candles = (u) => {
  const q = new URL(u).searchParams, to = Math.floor(Date.now() / 5000) * 5 - 5, series = q.getAll('assets').map((a) => {
    const base = a.endsWith('btc') ? 45000 : 3000, out = [];
    for (let t = Math.max(+q.get('from'), to - 3600) - (Math.max(+q.get('from'), to - 3600) % 5); t <= to; t += 5) out.push({ timestamp: t, close: String(base + 40 * Math.sin(t / 97) + 15 * Math.sin(t / 23)), tickCount: 5 });
    return { asset: { symbol: a }, candles: out };
  });
  return new Response(JSON.stringify({ series }));
};
globalThis.fetch = async (u) => {
  if (String(u).endsWith('/data/base-rates.json')) return new Response('{}');
  if (u === 'chrome-extension://ext/data/aid-records.json') return new Response(AID_RECORDS);
  // Polymarket's international site (engine/intl.js): every window is there, and one that ended over a minute ago settled
  // Up. Trades: F.intl[condition], else one $300 Up buy by wallet 0xb at 40¢ in a window that has ended
  if (u === 'chrome-extension://ext/data/wallets.json') return new Response(JSON.stringify({ big: { '5m': { T: 200, look: 'window' }, '15m': { T: 500, look: 'left' } }, to: F.walletsTo ?? 0, recs: { '0xa': [30, 6, 7.5] } }));
  const ended = (s) => { const [, hz, t] = s.match(/-(5m|15m)-(\d+)$/); return +t + (hz === '5m' ? 300 : 900) <= Date.now() / 1000 - 60; };
  if (/^https:\/\/gamma-api\.polymarket\.com\/events\?/.test(u)) {
    return new Response(JSON.stringify(new URL(u).searchParams.getAll('slug').map((s) => ({ slug: s, markets: [{ conditionId: `c-${s}`, outcomePrices: ended(s) ? '["1","0"]' : '["0.5","0.5"]' }] }))));
  }
  if (/^https:\/\/data-api\.polymarket\.com\/v2\/trades\?/.test(u)) {
    const c = new URL(u).searchParams.get('condition'), s = c.slice(2);
    const data = F.intl[c] ?? (ended(s) ? [{ side: 'BUY', outcome: 'Up', price: 0.4, size: 750, timestamp: +s.split('-').at(-1) + 30, proxy_wallet: '0xb' }] : []);
    return new Response(JSON.stringify({ data, pagination: { has_more: false, next_cursor: null } }));
  }
  if (u === 'https://api.exchange.coinbase.com/time') return new Response(JSON.stringify({ epoch: Date.now() / 1000 })); // the recorder's clock anchor
  if (/BUCKET_5S/.test(u)) { F.index.push(Date.now()); if (F.candles) return candles(u); }
  if (F.candles && /BUCKET_1S/.test(u)) { // the 60 s average series: the same wave, one candle a second up to now
    const q = new URL(u).searchParams, out = [];
    for (let t = +q.get('from'); t <= Math.min(+q.get('to'), Date.now() / 1000 - 1); t++) out.push({ timestamp: t, close: String(45000 + 40 * Math.sin(t / 97)), tickCount: 60 });
    return new Response(JSON.stringify({ series: [{ asset: { symbol: 'btc' }, candles: out }] }));
  }
  if (F.candles && /price-history/.test(u)) return new Response(JSON.stringify({ history: [{ timestamp: Math.floor(Date.now() / 1000) - 60, longPrice: 0.62, shortPrice: 0.39 }] }));
  if (/exchange\.coinbase\.com\/products\/BTC-USD\/candles/.test(u)) return new Response('[]'); // value-snipe lights (engine/candles.js)
  const sm = String(u).match(/\/v1\/market\/slug\/([^?]+)/); // the official result: F.settled[slug] = 1 (Up) or 0
  if (sm) {
    const slug = decodeURIComponent(sm[1]), v = F.settled[slug];
    F.settleAsked.push(slug);
    if (v != null) return new Response(JSON.stringify({ market: { status: 'MARKET_STATUS_RESOLVED', marketSides: [{ long: true, price: String(v) }, { long: false, price: String(1 - v) }] } }));
  }
  return new Response('', { status: 503 });
};

let run = 0;
async function engine() { // a fresh engine instance over the same fake database, like a restart
  const n = F.workers.length;
  await import(`../engine/main.js?run=${++run}`);
  await until(() => F.workers.length === n + 1, 'engine booted');
  await flush();
  const connect = conn.at(-1), worker = F.workers.at(-1);
  const port = (name, url) => {
    const p = { name, sender: { id: 'ext', url }, sent: [], on: [], postMessage: (m) => p.sent.push(m), disconnect() {}, onMessage: { addListener: (f) => p.on.push(f) }, onDisconnect: { addListener() {} } };
    connect(p);
    p.say = async (m) => { p.on.forEach((f) => f(m)); await flush(); };
    p.last = () => p.sent.filter((x) => x.t === 'dash' || x.t === 'state').at(-1)?.state;
    return p;
  };
  const tick = () => worker.onmessage();
  // the dashboard gets at most one state a second, so wait that out before reading a fresh one
  const fresh = async (p) => { await sleep(1010); tick(); await flush(); return p.last(); };
  return { port, tick, fresh };
}
const signedStop = () => F.db.meta?.get('signedStop');

// the first 429 on a signed call is written down and still holds after a restart; Resume clears it
{
  F.status = 429;
  await engine();
  assert.ok(signedStop()?.v > 0, 'signedStop persisted');
  assert.equal(F.signed.length, 2); // boot's backfill and balance, each answered 429
  F.status = 200; F.signed.length = 0;
  const e = await engine(), dash = e.port('dash', 'chrome-extension://ext/dashboard.html');
  await dash.say({ t: 'hello', v: 1, visible: true });
  e.tick(); await flush();
  assert.equal(dash.last().key, 'limited');
  assert.equal(F.signed.length, 0, 'no signed call after a restart while stopped');
  await dash.say({ t: 'resume' });
  assert.equal(signedStop(), undefined);
  e.tick(); await flush();
  assert.deepEqual(F.signed.sort(), ['/v1/account/balances', '/v1/portfolio/activities?limit=10']); // signed polling is back
  assert.ok(F.signNow.every((t) => Number.isFinite(t)), 'signer stamped with the engine clock');

  // keyChanged {limited: true}: the dashboard's key test hit a 429, so the account stays untouched
  assert.equal((await e.fresh(dash)).key, 'ok');
  F.signed.length = 0;
  await dash.say({ t: 'keyChanged', limited: true });
  assert.deepEqual([(await e.fresh(dash)).key, F.signed.length, !!signedStop()], ['limited', 0, true]);
  await dash.say({ t: 'keyChanged' });
  assert.deepEqual([(await e.fresh(dash)).key, signedStop()], ['ok', undefined]);
  assert.ok(F.signed.includes('/v1/account/balances') && F.signed.includes('/v1/portfolio/activities?limit=100'));
}

// results: rows older than 2 days for windows never traded are skipped at boot and deleted; traded ones stay
{
  F.key = false;
  const old = Date.now() - 3 * 86400e3, slug = 'cpc-btc-updown-5m-2026-12-09-2210z';
  F.db.fills = new Map([['f1', { id: 'f1', slug, ts: old, intent: 'ORDER_INTENT_BUY_LONG', px: 0.5, qty: 2, fee: 0.03, taker: 1 }]]);
  F.db.results = new Map([[slug, { slug, upWon: 1, ts: old }], ['old-unbet', { slug: 'old-unbet', upWon: 0, ts: old }], ['new-unbet', { slug: 'new-unbet', upWon: 0, ts: Date.now() }]]);
  const e = await engine();
  e.tick(); await flush();
  assert.deepEqual([...F.db.results.keys()].sort(), [slug, 'new-unbet']);

  // a hidden panel gets one state a second; a visible one gets every tick
  const panel = e.port('panel', 'https://polymarket.us/event/btc-updown-5m-2026-12-12-2210z');
  await panel.say({ t: 'hello', v: 1, visible: false, url: 'https://polymarket.us/event/btc-updown-5m-2026-12-12-2210z' });
  for (let i = 0; i < 4; i++) { e.tick(); await sleep(20); }
  assert.equal(panel.sent.filter((m) => m.t === 'state').length, 1);
  await panel.say({ t: 'visible', visible: true });
  for (let i = 0; i < 3; i++) { e.tick(); await sleep(5); }
  assert.equal(panel.sent.filter((m) => m.t === 'state').length, 4);

  // in a window's final minute the index is polled every 0.75 s (1 s otherwise), so no second of the average goes unprinted
  const realNow = Date.now, end = Math.ceil(realNow() / 300e3) * 300e3 + 300e3, shift = end - 30e3 - realNow();
  Date.now = () => realNow() + shift; // 30 s before a window's end
  const url = `https://polymarket.us/event/${pageSlugOf('btc', '5m', end / 1000 - 300)}`;
  await panel.say({ t: 'url', url });
  F.index.length = 0;
  for (let i = 0; i < 6; i++) { e.tick(); await sleep(250); }
  Date.now = realNow;
  assert.ok(F.index.length >= 2 && F.index[1] - F.index[0] < 1000, `index polls ${F.index.map((t) => t - F.index[0])}`);
}

// Export new: a dash port's {t:'rec', action:'exported'} reaches the recorder (not the port's own record), is written
// with meta.rec at the next tick and shows in DashState.rec
{
  const e = await engine(), dash = e.port('dash', 'chrome-extension://ext/dashboard.html');
  await dash.say({ t: 'hello', v: 1, visible: true });
  await dash.say({ t: 'rec', action: 'exported', through: 123e3 });
  e.tick(); await flush();
  assert.equal(F.db.meta.get('rec')?.v.exportedThrough, 123e3);
  assert.equal((await e.fresh(dash)).rec.exportedThrough, 123e3);
}

// unexported recordings: the caution starts 48 h before the oldest unexported row turns 14 days old, with one
// notification and exportBy in DashState.rec; its start is stored, so a restart keeps counting the same 48 h
{
  const m = Math.floor((Date.now() - 13 * 86400e3) / 1000);
  F.db.rec = new Map([[`${m}`, { k: [m, 'cpc-btc-updown-5m-x', 1], b: [], tr: [], vol: null }]]);
  F.notes.length = 0;
  let e = await engine(), dash = e.port('dash', 'chrome-extension://ext/dashboard.html');
  await dash.say({ t: 'hello', v: 1, visible: true });
  e.tick(); await flush(); e.tick(); await flush();
  const warned = F.db.meta.get('recWarned')?.v;
  assert.ok(warned > 0, 'caution start stored');
  assert.deepEqual(F.notes.map((n) => n.id), ['rec-export']);
  assert.equal((await e.fresh(dash)).rec.exportBy, warned + 48 * 3600e3); // the 48 h run from the first warning
  e = await engine(); dash = e.port('dash', 'chrome-extension://ext/dashboard.html');
  await dash.say({ t: 'hello', v: 1, visible: true });
  e.tick(); await flush(); e.tick(); await flush();
  assert.deepEqual([F.db.meta.get('recWarned')?.v, F.notes.length], [warned, 1]);
  F.db.rec.clear();
}

// the deck port (plan §3.5): Coinbase and Kraken open only while a deck is open on a BTC window and close 60 s after it
// folds; its messages; TRADE for the recorder and the decks, with separate refusals; aids in BTC panel states only; grading
{
  const realNow = Date.now, start = Math.ceil(realNow() / 300e3) * 300 + 300;
  let shift = (start + 100) * 1000 - realNow(); // 100 s into a BTC 5m window: 200 s left, so no next window yet
  Date.now = () => realNow() + shift;
  const step = async (e, secs = 1) => { for (let i = 0; i < secs; i++) { shift += 1000; F.everySecond?.(); e.tick(); await flush(); } };
  const venues = () => F.sockets.filter((x) => /coinbase|kraken/.test(x.url));
  const pmSock = () => F.sockets.filter((x) => /polymarket/.test(x.url)).at(-1);
  const tradeSlugs = (x) => { // the TRADE subscription the socket holds now
    let cur = null;
    for (const m of x.sent) if (m.subscribe?.subscriptionType === 'SUBSCRIPTION_TYPE_TRADE') cur = m.subscribe; else if (m.unsubscribe && m.unsubscribe.request_id === cur?.requestId) cur = null;
    return cur?.marketSlugs ?? [];
  };
  const openPm = async (e) => { await step(e); const x = pmSock(); x.readyState = 1; x.onopen(); await step(e); return x; };
  const decks = (p) => p.sent.filter((m) => m.t === 'deck').map((m) => m.d);
  const url = `https://polymarket.us/event/${pageSlugOf('btc', '5m', start)}`, slug = slugOf('btc', '5m', start);
  assert.equal(venues().length, 0, 'no exchange feeds without a deck');
  F.key = true; F.wsOpen = true; F.candles = true;
  F.intl[`c-btc-updown-5m-${start}`] = [ // a $300 buy of Up at 30¢; a sale, which is not a bet
    { side: 'BUY', outcome: 'Up', price: 0.3, size: 1000, timestamp: start + 50, proxy_wallet: '0xa' }, { side: 'SELL', outcome: 'Down', price: 0.7, size: 1000, timestamp: start + 60, proxy_wallet: '0xc' }];

  let e = await engine();
  const deck = e.port('deck', url);
  await deck.say({ t: 'hello', v: 1, url, visible: false, open: false });
  await step(e, 2);
  assert.deepEqual([venues().length, decks(deck).length], [0, 0], 'a folded deck opens no feeds and gets nothing');
  // opened out of view: the feeds open (no hole in the heat map after a tab switch), and the deck hears from the engine once
  // a second (it reads 5 s of silence as lost contact)
  await deck.say({ t: 'deck', open: true });
  await step(e, 2);
  assert.deepEqual(venues().map((x) => new URL(x.url).host).sort(), ['ws-feed.exchange.coinbase.com', 'ws.kraken.com']);
  assert.deepEqual(decks(deck).map((d) => d.status), ['warming', 'warming']);
  const pm = await openPm(e);
  assert.deepEqual(tradeSlugs(pm), [slug], 'TRADE for the open deck, recorder off');
  await deck.say({ t: 'visible', visible: true });
  await step(e, 2);
  // messages: the plan's keys; the whole book first, then from the column the deck has; no book feed yet
  const [d1, d2] = decks(deck).slice(-2);
  assert.deepEqual(Object.keys(d2), ['v', 'slug', 'label', 'start', 'end', 'now', 'ptb', 'ptbFinal', 'sigma', 'status', 'feeds', 'px', 'book', 'finish', 'big', 'bigSince']);
  assert.deepEqual(Object.keys(d2.book), ['col', 'row', 'lead', 't0', 'base', 'cols', 'add', 'now', 'walls', 'traded', 'tradedTotal', 'tradedSince', 'scale']);
  assert.deepEqual([d2.slug, d2.label, d2.start, d2.end, d2.now, d2.status], [slug, 'BTC 5m', start, start + 300, start + 108, 'warming']);
  assert.deepEqual(d2.feeds, { coinbase: 'down', kraken: 'down', trades: 'live' });
  assert.deepEqual([d1.book.cols.length, d1.book.add, d2.book.cols, d2.book.add.from], [Math.floor((d1.now - start + 180) / 3) + 1, null, null, d1.book.cols.length - 1], 'full, then incremental');
  assert.ok(d2.px.length > 100 && d2.px.every(([t, p]) => (t - start) % 2 === 0 && p > 44900), 'BTC every 2 s from start − 180 s');
  assert.equal(d2.bigSince, start + 106); // TRADE came up after the window started
  assert.deepEqual(d2.finish.rows.map((r) => r[0]), ['Gap vs typical move', 'Whales', 'Buyers vs sellers', 'Past charts']);
  // polymarket.com's bets in this window: one $300 bet on Up at 30¢ (not an underdog bet: those are 25¢ or less), from a
  // wallet with no record yet; Polymarket US since its feed opened (after the start); no fit yet, so the line is learning
  assert.equal(d2.finish.rows[1][2], 'polymarket.com, since betting opened on this window\nUp: $300 (1 account, 0 top bettors)\nDown: none\nUnderdog: none\nTop bettors, second half: none\n\nPolymarket US, since the deck opened\nUp: none\nDown: none\nUnderdog: none\n\nUp and Down count bets of $200 or more. Underdog bets are $100 or more at 25¢ or less. Top bettors have made 25% or more on $5,000 or more staked.\nStill learning from the windows you watch.');
  assert.deepEqual([d2.finish.rows[1][1], d2.finish.rows[1][3]], ['up', 'Up $300']); // the arrow is the way the bets lean, learned or not
  assert.equal(d2.finish.apart, null); // no fit yet, so no record of how far the needle and the market were apart
  assert.equal(d2.finish.rows[2][2], 'The trade feed is not connected. Still learning from the windows you watch.');
  assert.deepEqual(d2.finish.record, { n: 0, right: null, market: null, need: 30, at: '2 minutes left' });
  // sigma (plan §10): the σ$ the Finish score uses, so its "typical move" is sigma·√(seconds left, effective)
  const typical = +d2.finish.rows[0][2].match(/about \$([\d,]+)/)[1].replace(',', '');
  assert.ok(d2.sigma > 0 && Math.abs(d2.sigma * Math.sqrt(effSeconds(d2.end - d2.now)) - typical) <= 1, `${d2.sigma} vs ${typical}`);
  // aids: in a BTC panel's state with the shipped 5m record; none on ETH
  const panel = e.port('panel', url);
  await panel.say({ t: 'hello', v: 1, visible: true, url });
  await step(e);
  const ps = panel.last();
  assert.ok(ps.aids.project?.center.length > 1 && ps.aids.project.hi.at(-1) > ps.aids.project.center[0], 'a live cone');
  assert.deepEqual(ps.aids.record, { waves: JSON.parse(AID_RECORDS).waves['5m'], project: JSON.parse(AID_RECORDS).project['5m'] });
  assert.equal(ps.aids.project.width, JSON.parse(AID_RECORDS).cone['5m'].width, 'the cone at the shipped width until the learning step answers');
  // whales: no signal from the one $300 bet; four more wallets betting $300 on Up in the first half make five that agree
  assert.deepEqual([ps.whale.on, ps.whale.wait, ps.whale.sig, ps.whale.other], [4, false, null, null]);
  const agreeing = ['0x1', '0x2', '0x3', '0x4'].map((w, i) => ({ side: 'BUY', outcome: 'Up', price: 0.6, size: 500, timestamp: start + 70 + i, proxy_wallet: w }));
  F.intl[`c-btc-updown-5m-${start}`].push(...agreeing);
  // and a $500 Down bet 10 s before the window opened: polymarket.com takes bets early; the tip and the figure count it
  F.intl[`c-btc-updown-5m-${start}`].push({ side: 'BUY', outcome: 'Down', price: 0.5, size: 1000, timestamp: start - 10, proxy_wallet: '0xp' });
  F.tones.length = 0;
  await step(e, 6); // polymarket.com is read every 5 s
  await until(() => F.tones.length === 4, 'the whale chime played');
  assert.deepEqual(F.tones, [587, 880, 587, 880]);
  const wh = panel.last().whale;
  assert.deepEqual([wh.sig.kind, wh.sig.side, wh.sig.what, wh.sig.rec.n, wh.today.n], ['Five bettors agree in the first half', 'up', '5 bettors put $1,500 on Up, and 1 on Down.', 573, 1]); // the early Down bet counts: wallets agree from their first bet
  assert.deepEqual(F.db.meta.get('whaleLive').v.log.map((x) => [x.kind, x.side, x.upWon]), [['agree', 'up', null]]);
  const dp = decks(deck).at(-1).finish.rows[1];
  assert.match(dp[2], /^polymarket\.com, since betting opened on this window\nUp: \$1,500 \(5 accounts, 0 top bettors\)\nDown: \$500 \(1 account, 0 top bettors\)\n/);
  assert.deepEqual([dp[1], dp[3]], ['up', 'Up $1,000']);
  F.intl[`c-btc-updown-5m-${start}`].splice(2); // back to the one bet the checks below count
  // the grid: each UTC hour of BTC's 5 s points the index has given, saved for Project's past charts and the typical move
  const hours = [...(F.db.grid?.values() ?? [])];
  assert.ok(hours.length >= 1 && hours.every((c) => c.h % 3600 === 0 && c.px.length === 720), 'hour records');
  const pts = hours.flatMap((c) => [...c.px].map((px, i) => [c.h + 4 + 5 * i, px])).filter(([, px]) => px === px);
  // a point at T holds the candle labelled T − 4 (its close), the backfilled hour; a live point the newest candle then
  const close = (t) => 45000 + 40 * Math.sin(t / 97) + 15 * Math.sin(t / 23), ok = ([t, px]) => [4, 9, 14].some((d) => Math.abs(px - close(t - d)) < 0.01);
  assert.ok(pts.length > 600 && pts.every(ok), 'the index closes on their 5 s points');
  const eth = `https://polymarket.us/event/${pageSlugOf('eth', '5m', start)}`, ep = e.port('panel', eth), ed = e.port('deck', eth);
  await ep.say({ t: 'hello', v: 1, visible: true, url: eth });
  await ed.say({ t: 'hello', v: 1, visible: true, url: eth, open: false });
  await step(e, 2);
  assert.equal(ep.last().aids, null);
  assert.deepEqual(decks(ed).map((d) => d.status), ['eth'], 'one message on ETH, folded or not');
  // a refusal while only the deck needs TRADE drops the deck's, never the recorder's
  pm.onmessage({ data: JSON.stringify({ error: 'refused' }) });
  await step(e);
  assert.deepEqual([tradeSlugs(pm), decks(deck).at(-1).feeds.trades], [[], 'refused']);
  await new Promise((ok) => F.onMessage({ t: 'eng.settings', settings: { record: true } }, { id: 'ext' }, ok));
  await step(e);
  assert.ok(tradeSlugs(pm).includes(slug) && tradeSlugs(pm).length > 1, 'the recorder still gets TRADE');
  // a $2,400 bet on Down at 60¢ in the second half points the other way: both show, each with its side's record from
  // windows like that (whales.js vsFirst, vsLater), and no chime. It sits after the TRADE checks, whose timing its 6 s would shift
  F.intl[`c-btc-updown-5m-${start}`].push(...agreeing, { side: 'BUY', outcome: 'Down', price: 0.6, size: 4000, timestamp: start + 160, proxy_wallet: '0xf' });
  F.tones.length = 0;
  await step(e, 6);
  await until(() => panel.last().whale.other, 'the whales disagree');
  const wd = panel.last().whale;
  const tenths = (c) => Math.round(c * 1000); // tenths of a cent
  assert.deepEqual([wd.sig.side, wd.sig.rec.n, tenths(wd.sig.rec.cents), wd.other.side, wd.other.kind, tenths(wd.other.rec.cents)], ['up', 57, 9, 'down', 'Big bet on the favorite in the second half', -8]);
  assert.equal(F.tones.length, 0);
  F.intl[`c-btc-updown-5m-${start}`].splice(2);
  // folded: the feeds stay 60 s, then close
  await deck.say({ t: 'deck', open: false });
  const k = decks(deck).length;
  await step(e, 30);
  assert.ok(venues().every((x) => !x.closed));
  assert.equal(decks(deck).length, k, 'a folded deck gets nothing');
  await step(e, 31);
  assert.ok(venues().every((x) => x.closed), 'closed 60 s after the fold');
  const n = venues().length;
  await step(e, 3);
  assert.equal(venues().length, n, 'and not reopened');

  // the reverse: a refusal while only the recorder needs TRADE leaves a deck opened later alone
  F.settings = { record: true };
  e = await engine();
  const d3 = e.port('deck', url);
  await d3.say({ t: 'hello', v: 1, url, visible: true, open: false });
  const pm2 = await openPm(e);
  assert.ok(tradeSlugs(pm2).length > 1 && !tradeSlugs(pm2).includes(undefined));
  pm2.onmessage({ data: JSON.stringify({ error: 'refused' }) });
  await step(e);
  assert.deepEqual(tradeSlugs(pm2), []);
  await d3.say({ t: 'deck', open: true });
  await step(e, 2);
  assert.deepEqual([tradeSlugs(pm2), decks(d3).at(-1).feeds.trades], [[slug], 'live']);

  // the Finish score is graded once, at 2 minutes left in a 5m window, with all four readings live and the odds known (no
  // key: public odds), into the grades store; the result completes it and the next window's record counts it
  F.key = false; F.settings = null;
  const s0 = F.sockets.length, own = () => venues().filter((x) => F.sockets.indexOf(x) >= s0); // this engine's exchange sockets
  e = await engine();
  shift = (start + 115) * 1000 - realNow();
  const d4 = e.port('deck', url);
  await d4.say({ t: 'hello', v: 1, url, visible: true, open: true });
  await step(e);
  const liveBook = () => { // the newest Coinbase socket opens with a one-level book and stays live
    const cb = venues().filter((x) => /coinbase/.test(x.url)).at(-1);
    cb.readyState = 1; cb.onopen();
    cb.onmessage({ data: JSON.stringify({ type: 'snapshot', product_id: 'BTC-USD', bids: [['44900', '2']], asks: [['45100', '2']] }) });
    F.everySecond = () => cb.onmessage({ data: '{"type":"heartbeat"}' });
  };
  liveBook();
  await step(e, 6);
  const g0 = decks(d4).at(-1);
  assert.deepEqual([g0.feeds.coinbase, g0.finish.rows[1][3], F.db.grades?.size ?? 0], ['live', 'Up $300', 0]);
  // the sweep: windows that closed in the last day, one every 10 s, grow the wallet records (0xb won each at 40¢)
  const b = F.db.wallets.get('0xb');
  assert.ok(b.n >= 1 && Math.abs(b.e - 0.6 * b.n) < 1e-9 && Math.abs(b.v - 0.24 * b.n) < 1e-9, JSON.stringify(b));
  const sw = F.db.meta.get('intlSwept')?.v;
  assert.ok(sw.from > start - 86400 && sw.to >= sw.from, 'the span the records since cover is saved');
  await step(e, 59); // through 120 s left, the book live for 64 s (buyers vs sellers reads from a minute of trades)
  const row = F.db.grades.get(slug);
  assert.deepEqual([row.horizon, row.at, row.finish.live, row.finish.v, row.upWon, typeof row.finish.marketUp], ['5m', start + 180, true, 2, null, 'number']);
  await step(e, 10);
  assert.equal(F.db.grades.size, 1, 'graded once');
  F.everySecond = null;
  shift = (start + 300 + 8) * 1000 - realNow(); // the close's 1 s average lands 3 s after the end
  await step(e, 3);
  assert.equal(F.db.grades.get(slug).upWon, 45000 + 40 * Math.sin((start + 299) / 97) >= 45000 + 40 * Math.sin((start - 1) / 97) ? 1 : 0);
  // the whale signal the last engine saw in this window gets its result (a true or false, never the stored 1 or 0)
  await until(() => F.db.meta.get('whaleLive').v.log[0].upWon != null, 'the whale signal got its result');
  assert.equal(F.db.meta.get('whaleLive').v.log[0].upWon, F.db.grades.get(slug).upWon === 1);
  // closed (plan §10, the panel's settling phase): the clock, the line and the columns stop at the close. This deck was last
  // open at start + 190, so its reading at the close is unknown: no score, no NOW, walls or TRADED (never the book after it)
  const dc = decks(d4).at(-1);
  assert.deepEqual([dc.status, dc.now, dc.px.at(-1)[0], dc.book.add.from + dc.book.add.cols.length], ['closed', start + 300, start + 300, (300 + 180) / 3 + 1]);
  assert.deepEqual([dc.finish, dc.book.now, dc.book.walls, dc.book.traded, dc.book.tradedTotal], [null, null, [], null, null]);
  const next = `https://polymarket.us/event/${pageSlugOf('btc', '5m', start + 300)}`;
  await d4.say({ t: 'url', url: next });
  await step(e, 2);
  assert.equal(decks(d4).at(-1).finish?.record.n ?? 1, row.finish.score === 50 ? 0 : 1);
  // a book live for under 15 s at the checkpoint cannot see a wall yet: that window is not graded
  shift = (start + 300 + 168) * 1000 - realNow();
  await step(e, 2); // the jump stalls the old socket, which reconnects
  liveBook();
  await step(e, 16); // through 120 s left, the book live for 10–14 s
  assert.deepEqual([decks(d4).at(-1).feeds.coinbase, F.db.grades.has(slugOf('btc', '5m', start + 300))], ['live', false]);
  // open across the close, the deck keeps its last reading (end − 1): the score, and the book's NOW, walls and TRADED
  const end2 = start + 600;
  await step(e, end2 + 2 - (start + 486));
  const ds = decks(d4), [b4, cl] = [ds.findLast((d) => d.now < end2), ds.at(-1)];
  assert.deepEqual([b4.now, b4.status, cl.status, cl.now, cl.px.at(-1)[0] <= end2], [end2 - 1, 'ok', 'closed', end2, true]);
  assert.ok(b4.finish && b4.book.now && b4.book.traded, 'a reading at the close');
  assert.deepEqual([cl.finish, cl.book.now, cl.book.traded, cl.book.tradedTotal, cl.book.walls], [b4.finish, b4.book.now, b4.book.traded, b4.book.tradedTotal, b4.book.walls]);
  assert.equal(cl.book.add.from + cl.book.add.cols.length, (300 + 180) / 3 + 1, 'no column after the close');
  // a closed window needs no live book: with no deck on a window still to close, the feeds close 60 s after the close
  await step(e, 60);
  assert.ok(own().length && own().every((x) => x.closed), 'feeds closed 60 s after the close');
  // the closed window keeps its columns: after a deck on a live window has pushed 400 more through the ring (book.js keeps
  // 400), a full resend still has every column the deck had at the close
  await d4.say({ t: 'visible', visible: true });
  await step(e);
  const atEnd = decks(d4).at(-1).book.cols;
  assert.ok(atEnd.length === (300 + 180) / 3 + 1 && atEnd.filter(Boolean).length > 40, 'the full book at the close');
  const d5 = e.port('deck', url), live5 = () => `https://polymarket.us/event/${pageSlugOf('btc', '5m', Math.floor(Date.now() / 300e3) * 300)}`;
  await d5.say({ t: 'hello', v: 1, url: live5(), visible: true, open: true });
  await step(e);
  liveBook();
  for (let i = 0, at = live5(); i < 400; i++) {
    shift += 3000; F.everySecond(); e.tick(); await flush(2);
    if (live5() !== at) { at = live5(); await d5.say({ t: 'url', url: at }); }
  }
  assert.ok(decks(d5).at(-1).feeds.coinbase === 'live' && decks(d5).at(-1).book.now, 'the live deck kept the book going');
  await d4.say({ t: 'visible', visible: true });
  await step(e);
  assert.deepEqual(decks(d4).at(-1).book.cols, atEnd);
  F.everySecond = null;
  Date.now = realNow; F.settings = null; F.wsOpen = false; F.candles = false;
}

// a grade whose result was still out when the engine stopped: one written over 10 min after its close gets one try at the
// official settlement at the next start; one over a day old gets none
{
  F.key = false;
  const nowSec = Date.now() / 1000, old = slugOf('btc', '15m', Math.floor(nowSec / 900) * 900 - 3600), stale = slugOf('btc', '15m', Math.floor(nowSec / 900) * 900 - 2 * 86400);
  const row = (slug) => ({ slug, horizon: '15m', at: 0, finish: { side: 'up', score: 60, marketUp: 0.6, live: true }, upWon: null });
  F.db.grades = new Map([[old, row(old)], [stale, row(stale)]]);
  F.settled = { [old]: 1, [stale]: 1 }; F.settleAsked.length = 0;
  // and a newer bundled wallet file that reaches into the windows the records since hold: those records start over
  assert.ok(F.db.wallets.size > 0); F.walletsTo = F.db.meta.get('intlSwept').v.from;
  await engine();
  await until(() => F.db.grades.get(old).upWon != null, 'grade completed');
  assert.equal(F.db.wallets.size, 0, 'the overlapping records are dropped'); F.walletsTo = 0;
  assert.deepEqual([F.db.grades.get(old).upWon, F.db.results.get(old)?.official, F.settleAsked], [1, true, [old]]);
  assert.equal(F.db.grades.get(stale).upWon, null);
  F.db.grades.clear(); F.settled = {};
}

// settings: a service worker still starting is retried; the user's limits are used, never defaults
{
  F.key = true; F.swFails = 2; F.settings = { limits: { lossLimit: 7 } };
  const e = await engine(), dash = e.port('dash', 'chrome-extension://ext/dashboard.html');
  await dash.say({ t: 'hello', v: 1, visible: true });
  e.tick(); await flush();
  assert.equal(dash.last().bars[0].max, 7);
  // five failures: boot throws, reports it and reloads the engine instead of running on defaults
  assert.deepEqual(F.errors, [], 'no engine errors so far');
  F.swFails = 5;
  const n = F.workers.length;
  await import(`../engine/main.js?run=${++run}`);
  await until(() => F.reloads === 1, 'reloaded');
  assert.equal(F.workers.length, n);
  assert.deepEqual(F.errors, ['boot: settings unavailable']);
}
console.log('engine-main ok');
process.exit(0); // the fake engines' fills pollers and timers would otherwise keep running
