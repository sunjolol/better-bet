// node extension/tests/engine-main.test.mjs  (Node 22.15+; no dependencies). engine/main.js wiring: boot, the persisted
// signed-call stop, keyChanged, panel push throttling, results pruning and the settings retry. chrome.*, Worker and
// location are stubbed; engine/db.js and engine/keystore.js are swapped for in-memory fakes, so nothing hits the network.
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pageSlugOf } from '../lib/markets.js';

const F = globalThis.__fake = { db: {}, key: true, status: 200, signed: [], signNow: [], workers: [], reloads: 0, swFails: 0, settings: null, errors: [], index: [], notes: [] };
const FAKES = {
  'fake:db': `const KEY = { resolutions: 'slug', results: 'slug', tags: 'slug', meta: 'k', rec: 'k', recgaps: 'from', recclock: 'at' }, S = globalThis.__fake.db, st = (n) => (S[n] ??= new Map());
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

const conn = [];
globalThis.chrome = { runtime: {
  id: 'ext', getURL: (p) => `chrome-extension://ext/${p}`,
  onConnect: { addListener: (f) => conn.push(f) }, onMessage: { addListener() {} },
  sendMessage: async (m) => {
    if (m.t === 'sw.notify') F.notes.push(m);
    if (m.t !== 'sw.getSettings') return { ok: true };
    if (F.swFails-- > 0) throw new Error('Receiving end does not exist');
    return F.settings ?? {};
  },
} };
globalThis.Worker = class { constructor() { F.workers.push(this); } };
globalThis.WebSocket = class { constructor() { throw new Error('no sockets in tests'); } };
globalThis.location = { reload: () => F.reloads++ };
globalThis.IDBKeyRange = { upperBound: (upper, open) => ({ upper, open }), lowerBound: (lower) => ({ lower }) }; // the recorder's hourly prune
globalThis.fetch = async (u) => {
  if (String(u).endsWith('/data/base-rates.json')) return new Response('{}');
  if (/BUCKET_5S/.test(u)) F.index.push(Date.now());
  if (/exchange\.coinbase\.com\/products\/BTC-USD\/candles/.test(u)) return new Response('[]'); // value-snipe lights (engine/candles.js)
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
