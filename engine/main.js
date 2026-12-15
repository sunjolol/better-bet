// Offscreen engine (spec G2): all network I/O, IndexedDB writes, the model (G5), guardrails, tones and state pushes.
// Uses only chrome.runtime. All timing hangs off the ticker worker, because a hidden document throttles its own timers.
import '../ui/format.js';
import { withDefaults } from '../lib/settings.js';
import { buildBets } from '../lib/journal.js';
import { ASSETS, parseMarket } from '../lib/markets.js';
import { sigmaFrom } from '../lib/math.js';
import { DEFAULT_THETA } from './stats.js';
import * as db from './db.js';
import { loadSigner, signedFetch } from './keystore.js';
import { gatewayGet, parseCandles, fetchOdds, fetchSettlement, clockOffsetOf } from './feeds.js';
import { createMarketSocket } from './ws.js';
import { createFillsPoller } from './fills.js';
import { createRecorder, recSlugs, pruneRecording } from './recorder.js';
import * as stats from './stats.js';
import { positionOf } from './position.js';
import { initialGuard, evaluate, applyAction } from './guardrails.js';
import * as alerts from './alerts.js';
import { marketFor, watchOf, buildPanelState, buildDashState, sidesOf, upChanceOf, valueFor } from './state.js';
import { createCandles } from './candles.js';
import { lightsOf } from '../lib/lights.js';

const fmt = globalThis.fmt;
const DASHBOARD = chrome.runtime.getURL('dashboard.html');
const SERIES = ['btc-5m', 'btc-15m', 'eth-5m', 'eth-15m'];
const KEEP_SAMPLES_S = 3900, DAY_S = 86400;

const model = {
  now: Date.now(), clockOffset: 0, settings: withDefaults(null), rates: null, key: 'none',
  index: Object.fromEntries(ASSETS.map((a) => [a, { samples: [], avg: {}, sigma: null, okAt: 0, fails: 0 }])),
  books: {}, ws: { status: 'off', lastMsgAt: 0, attempts: 0 }, odds: {},
  fills: [], resolutions: [], results: {}, bets: [], betsVersion: 0, setupStats: {},
  theta: { value: DEFAULT_THETA, n: 0, source: 'default', changedFrom: null },
  fillsFeed: { okAt: 0, intervalMs: 30000, fails: 0, fastUntil: 0 },
  signed: { stopped: false }, gateway: { pausedUntil: 0, hits: [], stopped: false, dates: [] },
  lockSamples: {}, upHist: {}, targets: {}, guard: null, ports: [], audioBlocked: false, dataVersion: 0,
  balance: null, // USD, DashState.balance
  reentrySecs: null, suggestedLoss: null, // your median re-entry after a loss (n ≥ 10); the suggested daily loss limit
  rec: { status: 'off', reason: 'off', since: Date.now() }, // DashState.rec (recorder.status())
  lightUp: null, // value-snipe lights, Up terms (lib/lights.js upSignals)
};

let signer = null;
const engineNow = () => Date.now() + model.clockOffset;
const sw = (msg) => chrome.runtime.sendMessage(msg);
const canSign = () => model.key === 'ok' && !model.signed.stopped && !!signer;
const getSign = () => (canSign() ? signer.sign : null);
const errors = new Set();
const report = (where) => (e) => { const k = `${where}: ${e?.message || e}`; if (!errors.has(k)) { errors.add(k); console.error(k); } };

// ---------- bets, results, guard, events ----------
function rebuildBets() {
  const bets = buildBets(model.fills, model.resolutions, (s) => model.results[s]?.upWon ?? null);
  model.bets = stats.tagBets(bets, model.settings.limits);
  model.setupStats = stats.setupStats(model.bets);
  model.theta = stats.effectiveTheta(model.fills);
  const ga = stats.gapStats(model.bets).afterLoss;
  model.reentrySecs = ga.n >= 10 ? Math.round(ga.median) : null;
  model.suggestedLoss = stats.suggestLimits(model.bets).lossLimit;
  model.betsVersion++;
  model.dataVersion++;
}

function setResult(slug, row) {
  model.results[slug] = row;
  db.put('results', { slug, ...row, ts: engineNow() }).catch(report('results'));
  if (model.bets.some((b) => b.slug === slug)) rebuildBets(); // a window with no bet changes nothing the dashboard shows
}

function setGuard(guard) {
  if (!guard || guard === model.guard) return;
  model.guard = guard;
  db.put('meta', { k: 'guard', v: guard }).catch(report('guard'));
}

const logEvent = (ev) => db.logEvent({ ts: engineNow(), ...ev }).then(() => { model.dataVersion++; }, report('event'));

// the signed rule (G8): 401 = bad key until keyChanged; the first 429 stops every signed call until Resume, across restarts
const persistSignedStop = () => db.put('meta', { k: 'signedStop', v: engineNow() }).catch(report('signedStop'));
function signedStatus(status) {
  if (status === 401) model.key = 'bad';
  else if (status === 429) { model.signed.stopped = true; model.key = 'limited'; persistSignedStop(); }
  return status === 401 || status === 429;
}

// ---------- fills ----------
const poller = createFillsPoller({
  getSigner: getSign,
  now: engineNow,
  isStored: async (x) => (x.id != null ? model.fills.some((f) => f.id === x.id) : model.resolutions.some((r) => r.slug === x.slug && r.ts === x.ts)),
  onStatus: ({ okAt, fails }) => Object.assign(model.fillsFeed, { okAt, fails }),
  onHttp: signedStatus,
  onData: async ({ fills, resolutions }) => {
    await Promise.all([fills.length && db.put('fills', fills), resolutions.length && db.put('resolutions', resolutions)]);
    const ids = new Set(fills.map((f) => f.id)), slugs = new Set(resolutions.map((r) => r.slug));
    model.fills = [...model.fills.filter((f) => !ids.has(f.id)), ...fills];
    model.resolutions = [...model.resolutions.filter((r) => !slugs.has(r.slug)), ...resolutions];
    for (const r of resolutions) { // a positionResolution is an official result
      const row = { closeAvg: null, ptb: null, ...model.results[r.slug], upWon: r.upWon, official: true };
      model.results[r.slug] = row;
      db.put('results', { slug: r.slug, ...row, ts: r.ts }).catch(report('results'));
    }
    rebuildBets();
  },
});

async function refreshBalance() {
  const sign = getSign();
  if (!sign) return;
  const r = await signedFetch(sign, '/v1/account/balances');
  if (signedStatus(r.status)) return;
  const b = r.json?.balances?.[0];
  if (b) model.balance = Number(b.currentBalance?.value ?? b.currentBalance);
}

// ---------- socket and recorder ----------
const recorder = createRecorder({ write: (b) => db.putMany(b), serverNow: engineNow });
const REJECT_MS = 30 * 60e3, WARN_MS = 48 * 3600e3;
let recRejectedAt = -Infinity, recErr = null, tradeOn = false;
// Unexported recordings are never deleted silently (spec 3.3): a caution (topbar, card, one notification) starts 48 h before
// the oldest unexported row turns 14 days old, and unexported rows go only once it has been up 48 h. Its start is stored,
// so a browser closed through those 48 h still gets them after it opens. recPruneAt is undefined until the first prune.
let recPruneAt, recWarnedAt = null;
function recExportBy(now) {
  if (recPruneAt === undefined) return null;
  const caution = recPruneAt != null && now >= recPruneAt - WARN_MS;
  if (caution !== (recWarnedAt != null)) {
    recWarnedAt = caution ? now : null;
    (caution ? db.put('meta', { k: 'recWarned', v: now }) : db.del('meta', 'recWarned')).catch(report('recWarned'));
    if (caution && model.settings.notifications !== false) {
      io.notify({ id: 'rec-export', title: 'Export your recordings', message: 'Recordings you have not exported will be deleted in 48 hours. Open Settings → Recorder and click Export new.', sticky: false, pageSlug: null });
    }
  }
  return caution ? Math.max(recPruneAt, recWarnedAt + WARN_MS) : null;
}
const sock = createMarketSocket({
  getSigner: getSign,
  sw,
  onBook: (slug, book, md) => { const at = engineNow(); model.books[slug] = { ...book, at }; model.ws.lastMsgAt = at; recorder.book(slug, book, md); },
  onTrade: (t) => recorder.trade(t),
  // an error while TRADE is subscribed is taken as the server refusing it: drop it for 30 min with a plain resubscribe
  onError: (m) => {
    if (!tradeOn) return;
    if (!(Date.now() - recRejectedAt < REJECT_MS)) recRejectedAt = Date.now();
    recErr ??= (typeof m.error === 'string' ? m.error : JSON.stringify(m.error)).slice(0, 300);
  },
  onStatus: (status, attempts) => Object.assign(model.ws, { status, attempts }),
  onGiveUp: async () => { // three failed opens: one signed probe tells a bad key or a rate limit apart from a network problem
    const sign = getSign();
    if (sign) signedStatus((await signedFetch(sign, '/v1/account/balances')).status);
  },
});

// ---------- index ----------
const ensureIndex = (a) => (model.index[a] ??= { samples: [], avg: {}, sigma: null, okAt: 0, fails: 0 });

// rows sorted oldest first; keeps the last 3,900 s, one sample per second (existing samples win on a tie)
function addSamples(ix, rows) {
  const s = ix.samples, last = s.at(-1);
  if (rows.length === 1 && (!last || rows[0].t >= last.t)) {
    if (last?.t === rows[0].t) s[s.length - 1] = rows[0]; else s.push(rows[0]);
  } else {
    const byT = new Map(rows.map((r) => [r.t, r]));
    for (const x of s) byT.set(x.t, x);
    ix.samples = [...byT.values()].sort((a, b) => a.t - b.t);
  }
  const cut = ix.samples.at(-1).t - KEEP_SAMPLES_S;
  while (ix.samples[0].t < cut) ix.samples.shift();
}

function recordLockIn(asset, t, px, markets) {
  for (const m of markets) {
    if (m.asset === asset && t >= m.end - 60 && t < m.end) (model.lockSamples[m.slug] ??= Array(60).fill(null))[t - m.end + 60] = px;
  }
}

let indexBusy = false, indexAt = 0;
const backfillAt = {}, backfilled = {};
async function pollIndex(assets, markets) {
  indexBusy = true; indexAt = Date.now();
  try {
    const nowSec = Math.floor(engineNow() / 1000);
    // a new asset or a gap (live mode was off) gets the last hour, retried at most once a minute
    const gap = assets.filter((a) => (!backfilled[a] || nowSec - model.index[a].samples.at(-1).t > 30) && Date.now() - (backfillAt[a] ?? 0) >= 60e3);
    for (const a of gap) backfillAt[a] = Date.now();
    const q = assets.map((a) => `assets=crypto:${a}`).join('&');
    const r = await gatewayGet(model.gateway, `/v1/asset-prices/history?${q}&from=${nowSec - (gap.length ? 3600 : 30)}&to=0&bucket=ASSET_PRICE_BUCKET_5S`);
    const series = r?.status === 200 ? parseCandles(r.json) : {};
    const recv = r ? Math.floor((r.at + model.clockOffset) / 1000) : nowSec;
    for (const a of assets) {
      const ix = model.index[a], c = series[a] || [], newest = c.at(-1);
      if (gap.includes(a)) {
        const hist = c.filter((k) => k.timestamp + 4 < recv).map((k) => ({ t: k.timestamp + 4, px: k.px })); // a candle labelled t closes at t+4
        if (hist.length) { addSamples(ix, hist); updateSigma(a, recv); backfilled[a] = true; }
      }
      if (!newest || newest.timestamp < recv - 15) { ix.fails++; continue; } // no print for 15 s: the index is not flowing
      addSamples(ix, [{ t: recv, px: newest.px }]);
      recordLockIn(a, recv, newest.px, markets);
      ix.okAt = r.at + model.clockOffset; ix.fails = 0;
    }
  } finally { indexBusy = false; }
}

// per-second σ from 61 one-minute points over the last hour (missing minutes stay null and are skipped)
function updateSigma(a, nowSec) {
  const s = model.index[a].samples, pts = [];
  if (!s.length) return;
  for (let k = 0, j = 0; k <= 60; k++) {
    const T = nowSec - 3600 + 60 * k;
    while (j + 1 < s.length && s[j + 1].t <= T) j++;
    pts.push(s[j].t <= T && T - s[j].t < 60 ? s[j].px : null);
  }
  model.index[a].sigma = sigmaFrom(pts);
}

// 1S series (the 60 s average) at s = start−1 and end−1: at s+3, every 2 s for 60 s, then every 30 s up to 10 min.
// A second already past (a past window, a restart) is fetched at once, then follows the same schedule.
let exactBusy = false;
const exactTries = {};
function pollExact(markets, nowSec) {
  if (exactBusy) return;
  const need = new Map();
  for (const m of markets) for (const s of [m.start - 1, m.end - 1]) {
    if (model.index[m.asset].avg[s] != null) continue;
    const tr = exactTries[s], age = tr ? nowSec - tr.first : 0;
    if (tr ? age > 600 || nowSec - tr.last < (age < 60 ? 2 : 30) : nowSec < s + 3) continue;
    need.set(s, (need.get(s) || new Set()).add(m.asset));
  }
  if (!need.size) return;
  const [s, assets] = [...need].sort((a, b) => a[0] - b[0])[0];
  exactTries[s] = { first: exactTries[s]?.first ?? nowSec, last: nowSec };
  exactBusy = true;
  const q = [...assets].map((a) => `assets=crypto:${a}`).join('&');
  gatewayGet(model.gateway, `/v1/asset-prices/history?${q}&from=${s - 5}&to=${s + 2}&bucket=ASSET_PRICE_BUCKET_1S`).then((r) => {
    const series = r?.status === 200 ? parseCandles(r.json) : {};
    for (const a of assets) {
      const c = series[a]?.find((k) => k.timestamp === s);
      if (c) model.index[a].avg[s] = c.px;
    }
    resultsFromIndex(markets);
  }).catch(report('exact')).finally(() => { exactBusy = false; });
}

function resultsFromIndex(markets) {
  for (const m of markets) {
    const avg = model.index[m.asset].avg, ptb = avg[m.start - 1], close = avg[m.end - 1], cur = model.results[m.slug];
    if (ptb == null || close == null || cur?.closeAvg != null) continue;
    setResult(m.slug, cur?.official ? { ...cur, closeAvg: close, ptb } : { upWon: close >= ptb ? 1 : 0, closeAvg: close, ptb, official: false });
  }
}

// official settlement: at end+5, every 10 s for 2 min, then every 60 s up to 30 min (an old window gets one try at once)
let settleBusy = false;
const settleTries = {};
function pollSettlements(markets, nowSec) {
  if (settleBusy) return;
  const m = markets.find((x) => {
    if (model.results[x.slug]?.official || nowSec < x.end + 5) return false;
    const last = settleTries[x.slug], since = nowSec - x.end;
    return last == null || (since <= 1800 && nowSec - last >= (since < 125 ? 10 : 60));
  });
  if (!m) return;
  settleTries[m.slug] = nowSec;
  settleBusy = true;
  fetchSettlement(model.gateway, m.slug).then((v) => {
    if (v != null) setResult(m.slug, { closeAvg: null, ptb: null, ...model.results[m.slug], upWon: v, official: true });
  }).catch(report('settlement')).finally(() => { settleBusy = false; });
}

// public 1-minute odds for the panels' windows, every 20 s, only while the live book is unavailable
const oddsAt = {};
function pollOdds(markets, nowSec) {
  if (model.key === 'ok' && model.ws.status === 'open') return;
  for (const m of markets) {
    if (nowSec < m.start - 120 || nowSec >= m.end || Date.now() - (oddsAt[m.slug] ?? 0) < 20e3) continue;
    oddsAt[m.slug] = Date.now();
    fetchOdds(model.gateway, m.slug, m.start - 120, Math.floor(nowSec)).then((pts) => {
      const p = pts.at(-1);
      // the newest point is the minute in progress and updates live, so it is no older than this response
      if (p) model.odds[m.slug] = { upAsk: p.upAsk, downAsk: p.downAsk, at: Math.min(p.t * 1000, engineNow()) };
    }).catch(report('odds'));
  }
}

// ---------- alerts ----------
let audio = null;
const io = {
  notify: (n) => sw({ t: 'sw.notify', ...n }).catch(report('notify')),
  flash: (id, tier) => broadcast({ t: 'flash', id, tier }),
  play: (id, gain) => playTone(id, gain).catch(report('tone')),
  get anyPanelVisible() { return model.ports.some((p) => p.role === 'panel' && p.visible); },
};
async function playTone(id, gain) {
  audio ??= new AudioContext();
  // resume() can stay pending forever when autoplay is blocked, so give it a moment and then read the state
  await Promise.race([audio.resume(), new Promise((r) => setTimeout(r, 300))]);
  model.audioBlocked = audio.state !== 'running';
  if (!model.audioBlocked) alerts.playTone(audio, id, gain);
}

// ---------- ports ----------
const conns = new Map(); // port -> {port, rec, hello, json, sentAt}
let nextPortId = 1;
const syncPorts = () => { model.ports = [...conns.values()].map((c) => c.rec); };
function post(c, msg) {
  try { c.port.postMessage(msg); } catch { conns.delete(c.port); syncPorts(); }
}
function broadcast(msg) { for (const c of conns.values()) post(c, msg); }

function guardMarket(c) {
  const ctx = c.rec.role === 'panel' ? c.rec : { ...c.rec, url: '', follow: SERIES.includes(model.settings.watchSeries?.[0]) ? model.settings.watchSeries[0] : 'btc-5m' };
  return marketFor(ctx, model.now / 1000).market;
}

function moveTarget(slug, step) {
  const bet = model.bets.find((b) => b.slug === slug && b.status === 'open');
  const cur = model.targets[slug] ?? (bet ? positionOf(bet, model.books[slug], model.theta.value, { bookLive: false })?.target?.px : null);
  if (cur == null) return;
  model.targets[slug] = Math.min(0.98, Math.max(0.02, Math.round((cur + step * 0.01) * 100) / 100));
  db.put('meta', { k: 'targets', v: model.targets }).catch(report('targets'));
}

// limited: the dashboard's key test got a 429, so the account stays untouched until Resume
async function keyChanged({ limited = false } = {}) {
  signer = await loadSigner(engineNow);
  model.balance = null;
  if (signer && limited) {
    model.key = 'limited'; model.signed.stopped = true;
    persistSignedStop();
    poller.refresh();
    return;
  }
  model.key = signer ? 'ok' : 'none';
  model.signed.stopped = false;
  db.del('meta', 'signedStop').catch(report('signedStop'));
  poller.refresh();
  if (signer) { poller.backfill(); refreshBalance().catch(report('balance')); }
}

function onPortMessage(c, m) {
  const { rec } = c, panel = rec.role === 'panel';
  model.now = engineNow();
  const setUrl = (u) => { if (panel && typeof u === 'string' && u.startsWith('https://polymarket.us/')) rec.url = u; };
  const setFollow = (f) => { if (SERIES.includes(f)) rec.follow = f; };
  switch (m?.t) {
    case 'hello': c.hello = true; rec.visible = !!m.visible; setUrl(m.url); setFollow(m.follow); break;
    case 'url': setUrl(m.url); break;
    case 'follow': setFollow(m.series); break;
    case 'visible':
      rec.visible = !!m.visible;
      if (panel && rec.visible) poller.tick(model.now, 0);
      break;
    case 'submitClick': if (panel) model.fillsFeed.fastUntil = model.now + 20e3; break;
    case 'target': if (panel && typeof m.slug === 'string' && (m.step === 1 || m.step === -1)) moveTarget(m.slug, m.step); break;
    case 'resume':
      model.signed.stopped = false;
      db.del('meta', 'signedStop').catch(report('signedStop'));
      if (model.key === 'limited') model.key = signer ? 'ok' : 'none';
      model.gateway.stopped = false;
      poller.refresh();
      break;
    case 'guard': {
      if (m.action === 'hidden' && !panel) break;
      const r = applyAction(model, { ...m, market: guardMarket(c) });
      if (r.error) { post(c, { t: 'error', text: r.error }); break; }
      setGuard(r.guard);
      r.events.forEach(logEvent);
      break;
    }
    case 'keyChanged': if (!panel) keyChanged({ limited: m.limited === true }).catch(report('key')); break;
    case 'refresh': if (!panel && canSign()) poller.backfill(); break;
    case 'testAlert': if (!panel && typeof m.id === 'string') alerts.test(m.id, model, io); break;
    case 'rec': if (!panel && m.action === 'exported' && Number.isFinite(m.through)) { recorder.setExported(m.through); due.recPrune = 0; } break;
  }
}

chrome.runtime.onConnect.addListener((port) => {
  const s = port.sender, role = port.name;
  const ok = s?.id === chrome.runtime.id && (role === 'panel' ? s.url?.startsWith('https://polymarket.us/') : role === 'dash' && s.url?.startsWith(DASHBOARD));
  if (!ok) { port.disconnect(); return; }
  const c = { port, rec: { id: nextPortId++, role, url: role === 'panel' ? s.url : '', visible: false, follow: 'btc-5m' }, hello: false, json: '', sentAt: 0 };
  conns.set(port, c);
  syncPorts();
  port.onMessage.addListener((m) => { ready.then(() => onPortMessage(c, m)).catch(report('port')); });
  port.onDisconnect.addListener(() => { conns.delete(port); syncPorts(); });
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab || !String(msg?.t).startsWith('eng.')) return false; // only the service worker sends eng.*
  ready.then(async () => {
    if (msg.t === 'eng.settings') {
      const was = model.settings.record;
      model.settings = withDefaults(msg.settings);
      if (model.settings.record !== was) recRejectedAt = -Infinity; // toggling retries a refused TRADE feed at once
      rebuildBets();
    }
    if (msg.t === 'eng.keyChanged') await keyChanged();
    reply({ ok: true });
  }).catch(report('message'));
  return true;
});

// ---------- value-snipe log (never shown: exported with the journal JSON for forward-testing the lights) ----------
const candles = createCandles();
const snipes = new Set(); // slugs already logged; one row per window, at its first value buy on the live book
let snipeMarkets = []; // this session's logged windows, so their result gets fetched after the panel moves on
function logSnipes(panels, nowSec) {
  for (const p of panels) {
    const mk = marketFor(p, nowSec).market, v = snipes.has(mk.slug) ? null : valueFor(model, mk);
    const sd = v?.hit && sidesOf(model, mk, 'pre');
    if (!sd || sd.up.source !== 'ws' || !model.lightUp) continue;
    const dog = v.side === 'up' ? 'down' : 'up', R = model.settings.value[mk.horizon], L = lightsOf(model.lightUp, dog === 'up' ? 1 : -1); // always the underdog, even while holding
    snipes.add(mk.slug); snipeMarkets.push(mk);
    db.put('snipes', {
      slug: mk.slug, ts: model.now, horizon: mk.horizon, secsLeft: v.secsLeft, gap: v.gap, fav: v.side, favOdds: v.odds, quiet: v.quiet,
      dog, dogAsk: sd[dog].ask, dogBid: sd[dog].bid, theta: model.theta.value, rule: { minMins: R.minMins, maxGap: R.maxGap, minOdds: R.minOdds },
      lit: L.lit, pullback: L.lights.find((l) => l.id === 'pull3').lit,
      lights: Object.fromEntries(L.lights.map((l) => [l.id, l.known ? l.k / l.n : null])), up: model.lightUp,
    }).catch(report('snipes'));
  }
}

// ---------- tick ----------
let lastSecond = 0;
const due = {};
const every = (name, ms) => { const t = Date.now(); if (t < (due[name] ?? 0)) return false; due[name] = t + ms; return true; };

function pushStates() {
  const t = Date.now();
  for (const c of conns.values()) {
    if (c.rec.role === 'panel') {
      if (!c.hello || (!c.rec.visible && t - c.sentAt < 1000)) continue; // a hidden panel only needs to know it is alive: 1 Hz
      const state = buildPanelState(model, c.rec), json = JSON.stringify(state);
      if (state && json !== c.json) { c.json = json; c.sentAt = t; post(c, { t: 'state', state }); }
    } else if (t - c.sentAt >= 1000) { // ≤ 1 Hz on change, and a heartbeat at least every 2 s
      const state = buildDashState(model), json = JSON.stringify(state);
      if (state && (json !== c.json || t - c.sentAt >= 2000)) { c.json = json; c.sentAt = t; post(c, { t: 'dash', state }); }
    }
  }
}

// spec 2.4: the first matching reason wins; null = recording
function recReason() {
  if (!model.settings.record) return 'off';
  if (!canSign()) return 'key';
  if (Date.now() - recRejectedAt < REJECT_MS) return 'rejected';
  if (model.ws.status !== 'open') return 'socket';
  return sock.synced() ? null : 'resub';
}
// its own try/catch, so an exception in rules, pushes or state.js never stops flushes or model.rec
function recStep() {
  try {
    recorder.tick(recReason(), { ...sock.stats(), err: recErr })?.catch(report('rec'));
    model.rec = { ...recorder.status(), exportBy: recExportBy(Date.now()) };
  } catch (e) { report('rec')(e); }
}

async function clockAnchor() { // Coinbase time (public, CORS *): research needs this PC's clock against Coinbase's
  const t0 = Date.now(), r = await fetch('https://api.exchange.coinbase.com/time'), t1 = Date.now();
  if (!r.ok) throw new Error(`coinbase time HTTP ${r.status}`);
  recorder.clock({ at: Math.round((t0 + t1) / 2), cb: Math.round((await r.json()).epoch * 1000), rtt: t1 - t0 });
}

function tick() {
  recStep();
  model.now = engineNow();
  const nowSec = model.now / 1000, second = Math.floor(nowSec);
  const watch = watchOf(model), markets = watch.slugs.map(parseMarket).filter(Boolean);
  for (const a of watch.assets) ensureIndex(a);
  // an open crypto bet counts until it resolves or turns unresolved (30 min after its window), as in state.js
  const holding = model.bets.some((b) => b.status === 'open' && b.market && nowSec <= b.market.end + 1800);
  const panels = model.ports.filter((p) => p.role === 'panel');
  const visible = panels.some((p) => p.visible), live = panels.length > 0 || holding;

  // I/O cadences (G8). In a final minute polls land every 0.75–1 s, so every second of the settlement average gets a print
  // (≤ 1.33 req/s on the public gateway, where three 429s stop it).
  const finalMin = markets.some((m) => nowSec >= m.end - 61 && nowSec < m.end);
  if (live && watch.assets.length && !indexBusy && Date.now() - indexAt >= (visible || holding ? (finalMin ? 750 : 1000) : 5000)) {
    pollIndex(watch.assets, markets).catch(report('index'));
  }
  snipeMarkets = snipeMarkets.filter((m) => nowSec < m.end + 600 && !model.results[m.slug]);
  pollExact([...markets, ...snipeMarkets], nowSec);
  pollSettlements(markets, nowSec);
  pollOdds(panels.map((p) => marketFor(p, nowSec).market).filter(Boolean), nowSec);
  const recSet = model.settings.record && !(Date.now() - recRejectedAt < REJECT_MS) ? recSlugs(nowSec) : [];
  tradeOn = canSign() && recSet.length > 0;
  sock.setSlugs(canSign() ? [...(live ? watch.slugs : []), ...recSet] : [], { tradeSlugs: tradeOn ? recSet : [] });
  if (!sock.synced()) recStep(); // a resubscribe opens its gap now, not a tick after the new snapshot may already be in
  sock.tick(Date.now());
  if ((model.rec.reason == null || model.rec.reason === 'resub') && every('recClock', 600e3)) clockAnchor().catch(report('clock'));
  if (every('recPrune', 3600e3)) { // at boot, hourly and after an export, recording or not
    const t = Date.now(), spare = recWarnedAt == null || t - recWarnedAt < WARN_MS;
    pruneRecording(db, t, { exportedThrough: recorder.status().exportedThrough, spare }).then((at) => { recPruneAt = at; }, report('prune'));
  }
  if (canSign()) {
    const cadence = model.now < model.fillsFeed.fastUntil ? 2000 : visible || holding ? 30000 : model.ports.length ? 120000 : 300000;
    model.fillsFeed.intervalMs = cadence;
    poller.tick(model.now, cadence);
    if (model.ports.some((p) => p.role === 'dash') && every('balance', 300e3)) refreshBalance().catch(report('balance'));
  }

  // rules, alerts and pushes
  setGuard(runRules());
  pushStates();
  const newSecond = second !== lastSecond;
  if (newSecond) {
    lastSecond = second;
    const o = clockOffsetOf(model.gateway.dates);
    model.clockOffset = Math.abs(o) >= 1500 ? Math.round(o) : 0;
    for (const m of markets) { // the Up chance the side boxes show, once a second, for the chart's hover readout
      if (nowSec < m.start - 120 || nowSec >= m.end) continue;
      const up = upChanceOf(sidesOf(model, m, 'pre')?.up); // 'pre' skips the history lookup, which this does not need
      if (up != null) (model.upHist[m.slug] ??= []).push({ t: second, up });
    }
  }
  const V = model.settings.value;
  if (panels.length && watch.assets.includes('btc') && (V['5m'].on || V['15m'].on)) {
    candles.tick(model.now).catch(report('candles'));
    model.lightUp = candles.signals(model.now);
    if (newSecond) logSnipes(panels, nowSec);
  }
  if (every('sigma', 60e3)) for (const a of watch.assets) updateSigma(a, second);
  if (every('prune', 60e3)) prune(new Set(watch.slugs), nowSec);
}

function runRules() {
  const { guard, fired, events } = evaluate(model);
  for (const ev of events) logEvent(ev);
  const all = [...fired, ...alerts.detect(model)];
  if (all.length) alerts.dispatch(all, model, io);
  return guard;
}

// drop per-slug and per-second memory for windows nobody watches any more
function prune(watched, nowSec) {
  const old = (slug) => !watched.has(slug) && (parseMarket(slug)?.end ?? 0) < nowSec - 3600;
  for (const map of [model.books, model.odds, model.lockSamples, model.upHist, oddsAt, settleTries]) for (const k of Object.keys(map)) if (old(k)) delete map[k];
  for (const s of Object.keys(exactTries)) if (+s < nowSec - 7200) delete exactTries[s];
  for (const ix of Object.values(model.index)) for (const s of Object.keys(ix.avg)) if (+s < nowSec - DAY_S) delete ix.avg[s];
  if (every('pruneResults', 3600e3)) pruneResults().catch(report('prune'));
}

// results of windows you never traded are only needed for a couple of days (settling, the tape); bets keep theirs
const staleResult = (r, keep, nowMs) => r.ts < nowMs - 2 * DAY_S * 1000 && !keep.has(r.slug);
async function pruneResults() {
  const keep = new Set([...model.fills.map((f) => f.slug), ...snipes]), nowMs = engineNow();
  for (const r of await db.getAll('results')) {
    if (!staleResult(r, keep, nowMs)) continue;
    delete model.results[r.slug];
    await db.del('results', r.slug);
  }
}

// ---------- boot ----------
// The service worker may still be starting. Never fall back to defaults: that would silently replace the user's limits.
async function loadSettings() {
  for (let i = 1; ; i++) {
    const r = await sw({ t: 'sw.getSettings' }).catch(() => null);
    if (r && r.ok !== false) return r;
    if (i === 5) throw new Error('settings unavailable');
    await new Promise((ok) => setTimeout(ok, 500));
  }
}

async function boot() {
  const [settings, rates, fills, resolutions, results, guardRow, targetsRow, s, signedStop, recMeta, recWarned, snipeRows, fillsV] = await Promise.all([
    loadSettings(),
    fetch(new URL('../data/base-rates.json', import.meta.url)).then((r) => r.json()),
    db.getAll('fills'), db.getAll('resolutions'), db.getAll('results'), db.get('meta', 'guard'), db.get('meta', 'targets'), loadSigner(engineNow),
    db.get('meta', 'signedStop'), db.get('meta', 'rec'), db.get('meta', 'recWarned'), db.getAll('snipes'), db.get('meta', 'fillsV'),
  ]);
  recorder.boot(recMeta?.v ?? null); // the engine gap from the last flush to now
  recWarnedAt = recWarned?.v ?? null;
  for (const r of snipeRows) snipes.add(r.slug);
  const nowSec = Date.now() / 1000, keep = new Set([...fills.map((f) => f.slug), ...snipes]);
  Object.assign(model, { settings: withDefaults(settings), rates, fills, resolutions });
  model.results = Object.fromEntries(results.filter((r) => !staleResult(r, keep, Date.now()))
    .map(({ slug, upWon, closeAvg, ptb, official }) => [slug, { upWon, closeAvg, ptb, official }]));
  model.guard = guardRow?.v ?? initialGuard(fmt.dayKey(Date.now()));
  // a target outlives its window by a day at most
  model.targets = Object.fromEntries(Object.entries(targetsRow?.v ?? {}).filter(([slug]) => (parseMarket(slug)?.end ?? 0) > nowSec - DAY_S));
  signer = s;
  model.signed.stopped = !!signedStop; // a 429 before the restart still holds
  model.key = !s ? 'none' : signedStop ? 'limited' : 'ok';
  rebuildBets();
  if (signer && !signedStop) {
    poller.backfill(); refreshBalance().catch(report('balance'));
    // once: fills saved before the your-side fix (lib/journal.js, 2026-12-15) may be the other trader's side
    if (fillsV?.v !== 2) poller.rescan().then((ok) => ok && db.put('meta', { k: 'fillsV', v: 2 })).catch(report('rescan'));
  }
  new Worker(new URL('./ticker.js', import.meta.url)).onmessage = () => { try { tick(); } catch (e) { report('tick')(e); } };
}
const ready = boot();
// a failed boot would leave a zombie engine: start over (panels reconnect on their own once the port drops)
ready.catch((e) => { report('boot')(e); setTimeout(() => location.reload(), 5000); });
