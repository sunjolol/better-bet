// Offscreen engine (spec G2): all network I/O, IndexedDB writes, the model (G5), guardrails, tones and state pushes.
// Uses only chrome.runtime. All timing hangs off the ticker worker, because a hidden document throttles its own timers.
import '../ui/format.js';
import { withDefaults } from '../lib/settings.js';
import { buildBets } from '../lib/journal.js';
import { ASSETS, parseMarket, slugOf } from '../lib/markets.js';
import { sigmaFrom } from '../lib/math.js';
import { DEFAULT_THETA } from './stats.js';
import * as db from './db.js';
import { loadSigner, signedFetch } from './keystore.js';
import { gatewayGet, parseCandles, fetchOdds, fetchSettlement, clockOffsetOf } from './feeds.js';
import { createMarketSocket, renewDue } from './ws.js';
import { createFillsPoller } from './fills.js';
import { createRecorder, recSlugs, pruneRecording } from './recorder.js';
import * as stats from './stats.js';
import { positionOf } from './position.js';
import { initialGuard, evaluate, applyAction } from './guardrails.js';
import * as alerts from './alerts.js';
import { marketFor, watchOf, isView, hasAids, buildPanelState, buildDashState, sidesOf, upChanceOf, valueFor, ptbOf, phaseOf, lockInOf, finishRecord } from './state.js';
import { gridOf, minutePoints, sigUsd, wavesAt, projectAt, pastLibrary, pastCount, finishScore, halfTimeOf, gradeHalf, FLOW_MIN, LINES, BIG_USD } from './aids.js';
import { needleOf, worthOf, linePushes, lineLearned, recordAt, featuresOf, betInputs, ratingModel, judgeOf, addRecords, hourSigma, zKey } from './history.js';
import { createIntl, intlSlug } from './intl.js';
import { KINDS, KIND_NAME, BASE, FRESH_S, buyable, buyableOf, signalsOf, recordOf, copyResult, describe } from './whales.js';
import { fee } from '../lib/math.js';
import { createSpotFeeds } from './spot.js';
import { createBigTrades, LEAD, ROW, BAND_ROWS } from './book.js';
import { createCandles } from './candles.js';
import { lightsOf, lightCode } from '../lib/lights.js';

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
  whale: {}, // the panel's whale card per BTC slug (whaleStep)
  aids: {}, aidRecords: null, past: null, // Waves and Project per BTC slug (updateAids); their shipped records (data/aid-records.json); Project's past BTC (aids.js pastLibrary)
  finishRec: null, // the Finish score's live record per window length (state.js finishRecord over the grades store)
  // what engine/learn.js last worked out from the window history: { fits, snipes, hist, at } (rates go to model.rates)
  learned: null,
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
  completeGrade(slug, row.upWon); completeHistory(slug, row.upWon);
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
  isStored: async (x) => (x.amount != null ? (await db.get('cash', x.id)) != null
    : x.id != null ? model.fills.some((f) => f.id === x.id) : model.resolutions.some((r) => r.slug === x.slug && r.ts === x.ts)),
  onStatus: ({ okAt, fails }) => Object.assign(model.fillsFeed, { okAt, fails }),
  onHttp: signedStatus,
  onData: async ({ fills, resolutions, cash }) => {
    await Promise.all([fills.length && db.put('fills', fills), resolutions.length && db.put('resolutions', resolutions), cash.length && db.put('cash', cash)]);
    const ids = new Set(fills.map((f) => f.id)), slugs = new Set(resolutions.map((r) => r.slug));
    model.fills = [...model.fills.filter((f) => !ids.has(f.id)), ...fills];
    model.resolutions = [...model.resolutions.filter((r) => !slugs.has(r.slug)), ...resolutions];
    for (const r of resolutions) { // a positionResolution is an official result
      const row = { closeAvg: null, ptb: null, ...model.results[r.slug], upWon: r.upWon, official: true };
      model.results[r.slug] = row;
      db.put('results', { slug: r.slug, ...row, ts: r.ts }).catch(report('results'));
      completeGrade(r.slug, r.upWon); completeHistory(r.slug, r.upWon);
    }
    rebuildBets();
    // a new trade, settlement or deposit moves the balance: fetch it now so the dashboard's Balance matches its bets
    if (model.ports.some((p) => p.role === 'dash')) refreshBalance().catch(report('balance'));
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
const bigTrades = createBigTrades();
const REJECT_MS = 30 * 60e3, WARN_MS = 48 * 3600e3;
// TRADE serves the recorder and the decks' Big trades (plan §2.6): one subscription, but a refusal is held against whoever
// was in it, so a refused deck never shows the recorder as rejected and the reverse
let recRejectedAt = -Infinity, recErr = null, recTrade = false, deckRejectedAt = -Infinity, deckTrade = false;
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
  onTrade: (t) => { recorder.trade(t); bigTrades.add(t); if (t?.marketSlug) tradeSeenAt[t.marketSlug] = Date.now() / 1000; },
  // an error while TRADE is subscribed is taken as the server refusing it: drop it for 30 min with a plain resubscribe
  onError: (m) => {
    const t = Date.now();
    if (deckTrade && !(t - deckRejectedAt < REJECT_MS)) deckRejectedAt = t;
    if (!recTrade) return;
    if (!(t - recRejectedAt < REJECT_MS)) recRejectedAt = t;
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
  const s = model.index[a].samples;
  if (!s.length) return; // no samples is no σ yet, not a σ from nothing
  model.index[a].sigma = sigmaFrom(minutePoints(s, nowSec));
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

// ---------- reading aids and the deck (plan §2–3) ----------
const r2 = (v) => Math.round(v * 100) / 100;

// Waves and Project for a BTC window a panel or deck shows, on each new index price (≤ 1 Hz): Project's cone starts at the
// live dot; its past-chart lines need model.past (data/past-btc.bin), else it is the cone alone. The deck's Finish score
// and buildPanelState only read this.
function updateAids(m, nowSec) {
  const ix = model.index.btc, s = ix?.samples ?? [], last = s.at(-1), c = model.aids[m.slug];
  if (!last || nowSec < m.start || c?.done || (c?.t === last.t && c.px === last.px && c.sigma === ix.sigma)) return;
  // from 16 min back at least: Project's last-15-min swing and the half-window its lines are matched on
  const now = Math.min(Math.floor(nowSec), m.end), grid = gridOf(s, Math.min(m.start - LEAD, now - 960), now);
  const sig = sigUsd(ix.sigma, last.px, model.rates?.volByHour, nowSec), step = Math.ceil((m.end - m.start) / 150); // chartOf's step
  const project = projectAt({ start: m.start, end: m.end, step, grid, sig, now, live: last.t < m.end ? last : null, lib: model.past, width: coneOf(m.horizon) });
  model.aids[m.slug] = { t: last.t, px: last.px, sigma: ix.sigma, done: nowSec >= m.end, waves: wavesAt(grid, { start: m.start, end: m.end, sig, now }), project };
}

// The BTC windows open decks show (and the next one in the last 90 s, as watchOf does): TRADE for their Big trades.
function deckSlugs(nowSec) {
  const out = new Set();
  for (const p of model.ports) {
    if (p.role !== 'deck' || !p.open) continue;
    const { market: m } = marketFor(p, nowSec);
    if (m.asset !== 'btc') continue;
    out.add(m.slug); tradeOpens[m.slug] = [m.start, m.end];
    if (nowSec < m.end && m.end - nowSec <= 90) { const nx = slugOf('btc', m.horizon, m.end); out.add(nx); tradeOpens[nx] = [m.end, 2 * m.end - m.start]; }
  }
  return [...out];
}

// tradeSince: when each slug's TRADE feed last came up (the deck's "since 12:51 PM"); the Big trades of slugs it no
// longer covers are dropped, which clears a window at its roll
const tradeSince = {};
// A deck left open across a window's start once listed no trades for 8 minutes of the new window (2026-12-16), with the
// subscription made before it opened: so TRADE is renewed when a subscribed window opens if it was subscribed before,
// and when a trading window has had no trade of any size for a minute since it opened or was last subscribed (a gap far
// longer than any in the user's lists, where $50+ trades came 4 to 52 s apart), at most 3 times a window.
const tradeOpens = {}, tradeSeenAt = {}, tradeSubAt = {}, tradeRenews = {}; // renewDue's 60 s and 3 times: the reasons above
function tradesStep(tradeSet, nowSec) {
  const up = model.ws.status === 'open';
  for (const k of Object.keys(tradeSince)) if (!up || !tradeSet.includes(k)) { delete tradeSince[k]; delete tradeSubAt[k]; delete tradeRenews[k]; }
  if (up) for (const k of tradeSet) { tradeSince[k] ??= Math.floor(nowSec); tradeSubAt[k] ??= nowSec; }
  bigTrades.retain(tradeSet);
  const renew = up && tradeSet.some((k) => renewDue({ open: tradeOpens[k]?.[0], end: tradeOpens[k]?.[1], sub: tradeSubAt[k], seen: tradeSeenAt[k], renews: tradeRenews[k] }, nowSec));
  if (renew) for (const k of tradeSet) { tradeSubAt[k] = nowSec; tradeRenews[k] = (tradeRenews[k] ?? 0) + 1; }
  return renew;
}

// Coinbase and Kraken (about 100 KB/s together) run while a deck is open on a BTC window from 4 minutes before its start
// to its close, in view or not, so the heat map has no hole after a tab switch, and close 60 s after the last one folds,
// disconnects or reaches its close (plan §2.5; a closed window is drawn from what was kept at its close).
const spot = createSpotFeeds();
let spotOn = false, spotWantedAt = 0, spotOpenedAt = 0;
function spotStep(want) {
  const t = Date.now();
  if (want) { spotWantedAt = t; if (!spotOn) { spot.open(); spotOn = true; spotOpenedAt = t; } }
  else if (spotOn && t - spotWantedAt >= 60e3) { spot.close(); spotOn = false; }
  if (spotOn) {
    const last = model.index.btc?.samples.at(-1); // the basis needs a fresh index price
    spot.tick(model.now, last && model.now / 1000 - last.t <= 5 ? last.px : null);
  }
}

// Finish score grades (plan §3.4): one row per window at 5 minutes left (15m) or 2 (5m), only with all four readings live
// and the market's odds known, completed when the result arrives (setResult).
const grades = new Map();
function gradeFinish(m, f, marketUp, nowSec, live) {
  const left = m.end - nowSec, at = m.horizon === '15m' ? 300 : 120;
  if (grades.has(m.slug) || left > at || left <= at - 5 || !live || marketUp == null) return;
  const row = { slug: m.slug, horizon: m.horizon, at: Math.floor(nowSec), finish: { side: f.side, score: f.score, marketUp, live: true, v: 2 }, upWon: null };
  grades.set(m.slug, row);
  db.put('grades', row).catch(report('grades'));
  resultMarkets.push(m);
}
function completeGrade(slug, upWon) {
  const g = grades.get(slug);
  if (!g || g.upWon != null || upWon == null) return;
  g.upWon = upWon ? 1 : 0;
  db.put('grades', g).catch(report('grades'));
  model.finishRec = finishRecord([...grades.values()]);
}

// ---------- Whales (history.js betInputs; the wallet records grow in engine/intl.js) ----------
// bigCfg: per window length, the bet size and the time the line counts, as research/big_bets.mjs measured best
// (data/wallets.json); the values here only stand in if that file fails to load
let bigCfg = { '15m': { T: 200, look: 'window' }, '5m': { T: 200, look: 'window' } }, walletModel = null;
const wallets = new Map(), liveRecs = new Map(); // wallet -> { n, e, v, S, P }: the bundled records plus those since; those since alone
const intl = createIntl({
  onSettled(slug, bets, upWon) {
    addRecords(wallets, bets, upWon); addRecords(liveRecs, bets, upWon);
    const ws = [...new Set(bets.map((b) => b.wallet))];
    if (ws.length) db.put('wallets', ws.map((w) => ({ w, ...liveRecs.get(w) }))).catch(report('wallets'));
    walletModel = ratingModel(wallets.values());
  },
  // from: the end of the first window the records since hold, so a newer bundled file that covers it can drop them (boot)
  onSwept: (t) => { sweptSince ??= t; db.put('meta', { k: 'intlSwept', v: { from: sweptSince, to: t } }).catch(report('wallets')); },
});
let sweptSince = null;
const judge = (w) => (wallets.has(w) && walletModel ? judgeOf(wallets.get(w), walletModel) : null);

// ---------- Whale signals (engine/whales.js): the panel's whale card, its chime and its live record ----------
// slug -> { m, kinds: { kind: { side, t, fresh, ask } }, two, clash }: each kind's first signal in a BTC window on screen,
// with the Polymarket US ask of its side when BetterBet first saw it, learned once the window's result is in. two: the
// first later kind on the first signal's side, as research/whale_copy.mjs tested "two kinds agree", bought at its own
// signal. clash: [the first kind, the first kind against it], as research/whale_later.mjs tested disagreements.
const whaleSeen = new Map();
let whaleLive = (model.whaleLive = { recs: {}, log: [] }); // recs[kind | 'two' | 'vsFirst' | 'vsLater'][hz] = { n, sum, won, paid }; log: the card's first signals (2 days)
const whaleWho = (w) => { const r = wallets.get(w), j = judge(w); return r && j ? { S: r.S, P: r.P, r: j.r } : null; };
const whaleRec = (k, hz) => recordOf(BASE[k][hz], whaleLive.recs[k]?.[hz]);
const saveWhales = () => {
  const from = model.now / 1000 - 2 * DAY_S;
  whaleLive.log = whaleLive.log.filter((e) => e.t >= from);
  db.put('meta', { k: 'whaleLive', v: whaleLive }).catch(report('whales'));
};

// once a second, for the BTC windows on screen: the card (model.whale[slug]); then any window whose result is in
function whaleStep(ms, nowSec) {
  const W = withDefaults(model.settings).whales, on = KINDS.filter((k) => W[k]), SIDE = { up: 'Up', down: 'Down' };
  for (const m of ms) {
    if (m.asset !== 'btc' || !BASE.top[m.horizon]) continue;
    const hz = m.horizon, bets = intl.bets(intlSlug(hz, m.start)), askOf = (side) => sidesOf(model, m, 'pre')?.[side]?.ask ?? null;
    if (!on.length || nowSec >= m.end) { model.whale[m.slug] = null; continue; }
    const x = whaleSeen.get(m.slug) ?? whaleSeen.set(m.slug, { m, kinds: {}, two: null }).get(m.slug);
    const all = bets ? signalsOf(bets, m, whaleWho) : [];
    for (const s of all) {
      const k = (x.kinds[s.kind] ??= { side: s.side, t: s.t, fresh: nowSec - s.t <= FRESH_S, ask: null });
      if (k.ask == null && nowSec - s.t <= FRESH_S) k.ask = askOf(s.side); // the first price seen while it could be copied
    }
    // judged at the first price seen while it could be copied; one seen too late to copy, at today's price
    const buy = buyableOf(all, (s) => x.kinds[s.kind].ask ?? askOf(s.side));
    const a2 = buy.find((s) => s !== buy[0] && s.side === buy[0].side);
    if (a2 && !x.two) x.two = a2.kind;
    const shown = buy.filter((s) => on.includes(s.kind)), A = shown[0];
    const also = A && shown.find((s) => s !== A && s.side === A.side), B = A && shown.find((s) => s.side !== A.side);
    if (B && !x.clash) x.clash = [A.kind, B.kind]; // the first signal and the first one against it, learned as vsFirst, vsLater
    if (A && x.kinds[A.kind].fresh && !whaleLive.log.some((e) => e.slug === m.slug)) {
      whaleLive.log.push({ slug: m.slug, hz, t: A.t, side: A.side, kind: A.kind, upWon: null });
      saveWhales();
    }
    // askAt: the price when BetterBet first saw the signal bought (s2 when a second kind agrees), null if seen too late.
    // rec: its kind's record; when two agree, theirs; when two disagree (vs), each side's in windows like that
    const card = (s, s2, vs) => {
      const d = describe(s, whaleWho), d2 = s2 && describe(s2, whaleWho);
      return { side: s.side, at: (s2 ?? s).t, kind: KIND_NAME[s.kind], kindTip: d2 ? `${d.tip}\n\n${d2.tip}` : d.tip, what: d.what, short: d.short,
        also: d2?.also ?? null, ask: askOf(s.side), askAt: x.kinds[(s2 ?? s).kind].ask,
        rec: vs ? whaleRec(vs, hz) : s2 ? { ...whaleRec('two', hz), two: true } : whaleRec(s.kind, hz) };
    };
    const day = fmt.dayKey(model.now), today = whaleLive.log.filter((e) => e.hz === hz && fmt.dayKey(e.t * 1000) === day);
    const last = whaleLive.log.filter((e) => e.hz === hz && e.slug !== m.slug).at(-1);
    model.whale[m.slug] = {
      on: on.length, wait: !bets, today: { n: today.length, won: today.filter((e) => e.upWon != null && (e.side === 'up') === e.upWon).length },
      last: last ? `Last signal at ${fmt.clock(last.t * 1000)} said buy ${SIDE[last.side]}. ${last.upWon == null ? 'No result yet.' : `${last.upWon ? 'Up' : 'Down'} won.`}` : null,
      sig: A ? (B ? card(A, null, 'vsFirst') : card(A, also)) : null, other: B ? card(B, null, 'vsLater') : null,
    };
  }
  // learn: every copy BetterBet could show in time, at the ask it showed, plus the fee, held to the close
  for (const [slug, x] of whaleSeen) {
    const res = model.results[slug]?.upWon; // stored as 1 or 0
    if (res == null) { if (nowSec > x.m.end + 3600) whaleSeen.delete(slug); continue; }
    const upWon = !!res;
    const add = (k, side, ask) => {
      if (ask == null || !buyable(ask)) return;
      const won = (side === 'up') === upWon, r = ((whaleLive.recs[k] ??= {})[x.m.horizon] ??= { n: 0, sum: 0, won: 0, paid: 0 });
      r.n++; r.sum += copyResult(ask, won, model.theta.value); r.won += won ? 1 : 0; r.paid += ask;
    };
    for (const [k, s] of Object.entries(x.kinds)) add(k, s.side, s.ask);
    if (x.two) add('two', x.kinds[x.two].side, x.kinds[x.two].ask);
    // a disagreement counts only when both sides could be bought, as tested
    const vs = x.clash?.map((k) => x.kinds[k]);
    if (vs?.every((s) => s.ask != null && buyable(s.ask))) { add('vsFirst', vs[0].side, vs[0].ask); add('vsLater', vs[1].side, vs[1].ask); }
    for (const e of whaleLive.log) if (e.slug === slug) e.upWon = upWon;
    whaleSeen.delete(slug);
    saveWhales();
  }
}
// the Whales inputs for window m at second sec: { intl, us, T, moveT, span, usSpan }, a feed null when it is not
// connected; its figures from the bets of the user's floor (BIG_USD) or more, its inputs from those of the measured size.
// Polymarket US's trade feed runs only while a deck is open, so it counts from then when that is later (usSpan says so).
function bigOf(m, sec) {
  const { T, look } = bigCfg[m.horizon], from = look === 'left' ? Math.max(m.start, sec - Math.max(FLOW_MIN, m.end - sec)) : m.start;
  const mins = Math.round((sec - from) / 60), span = from > m.start ? `in the last ${mins} minute${mins === 1 ? '' : 's'}` : 'so far in this window';
  const keep = (bs, f = from) => bs && bs.filter((b) => b.t >= f && b.t < sec);
  // polymarket.com takes bets on a window before it opens (Polymarket US only from its start; three $300+ bets came 7 to
  // 13 s early on 2026-12-17): the figures count them, the needle's inputs (cols) only bets from the start, as in the
  // research it was measured on (research/big_bets.mjs)
  const pre = from === m.start, all = intl.bets(intlSlug(m.horizon, m.start)), ib = keep(all), ibAll = pre ? keep(all, -Infinity) : ib;
  const ub = tradeSince[m.slug] != null ? keep(bigTrades.bets(m.slug)) : null;
  const mid = (m.start + m.end) / 2, both = (bs, cs, j) => bs && { ...betInputs(bs, BIG_USD, j, mid), cols: betInputs(cs, T, j, mid).cols };
  return { intl: both(ibAll, ib, judge), us: both(ub, ub, null), T: BIG_USD, moveT: T, span: pre ? 'since betting opened on this window' : span,
    usSpan: tradeSince[m.slug] > from ? 'since the deck opened' : span };
}
// the history row's line fields (5 on, history.js) from finishScore's lines, the past charts and the big bets
const tailOf = (v1, past, v3, big) => [k1000(v1), past, null, k1000(v3), ...(big?.intl?.cols ?? [null, null, null]).map(k1000), ...(big?.us?.cols.slice(0, 2) ?? [null, null]).map(k1000)];
const sig = (x) => 1 / (1 + Math.exp(-x));

// The Reading for an open deck's window, once a second (history.js: the needle, the worth and their record).
function finishOf(m, ptb, nowSec) {
  const ix = model.index.btc, s = ix?.samples ?? [], last = s.at(-1), sec = Math.floor(nowSec);
  if (!last || ptb == null || nowSec < m.start || nowSec >= m.end) return null;
  const lock = nowSec >= m.end - 60 ? lockInOf(model, m, nowSec) : null, st = spot.status();
  // buyers vs sellers looks back as long as the window has left to run (the user's pick, 2026-12-16: the bet is on where
  // BTC is that far ahead), never under FLOW_MIN (aids.js); the book keeps 20 minutes of trades (book.js KEEP), more than any 15m window
  const lockedAvg = lock?.n ? ptb + lock.lockedGap : null, past = pastCount(model.aids[m.slug]?.project, ptb, lockedAvg);
  const flow = st.coinbase === 'live' || st.kraken === 'live' ? spot.flow(sec, Math.max(FLOW_MIN, Math.ceil(m.end - nowSec))) : null;
  const big = bigOf(m, sec);
  const f0 = finishScore({ btc: last.px, ptb, sig: sigUsd(ix.sigma, last.px, model.rates?.volByHour, nowSec), tau: Math.ceil(m.end - nowSec),
    lockedAvg, bets: big, flow, past });
  if (!f0) return null;
  const sd = sidesOf(model, m, 'pre'), up = upChanceOf(sd?.up); // the chance the panel's side boxes show
  const tail = tailOf(f0.v[0], past?.n === LINES ? past.up : null, flow?.secs >= FLOW_MIN ? f0.v[2] : null, big);
  lineMemo[m.slug] = { sec, tail };
  // the needle: the charts' own chance from the lines alone, weighed as each has called past windows (history.js); never
  // the market's odds, which the tick shows. Each line's arrow is the way it points (finishScore); its tip says how far
  // it moves the needle, in whole points.
  const fit = model.learned?.fits?.[m.horizon], x = featuresOf([0, 0, 0, 0, 0, ...tail]), P = needleOf(fit, x), L = Math.log(P / (1 - P));
  const rows = f0.rows.map(([l, dir, t, fig], i) => {
    const pts = Math.round(100 * (P - sig(L - linePushes(fit, x)[i]))), learning = !lineLearned(fit, i);
    return [l, dir, `${t}${t.includes('\n') ? '\n' : ' '}${learning ? 'Still learning from the windows you watch.' : pts ? `Moves the needle ${Math.abs(pts)} point${Math.abs(pts) === 1 ? '' : 's'} toward ${pts > 0 ? 'Up' : 'Down'}.` : 'Not moving the needle now.'}`, fig];
  });
  const f = { chance: P, side: P >= 0.5 ? 'up' : 'down', score: Math.round(100 * Math.max(P, 1 - P)) };
  // value: what the worth fit says a share is worth (the market's odds moved by as much of the lines' push as has paid
  // off) against its ask plus the taker fee, for the side that comes out better
  const W = worthOf(fit, up, x);
  const val = W == null ? null : ['up', 'down'].map((s) => { const a = sd?.[s]?.ask, worth = s === 'up' ? W : 1 - W; return a == null ? null : { side: s, worth, cost: a + fee(a, model.theta.value) }; })
    .filter(Boolean).sort((a, b) => b.worth - b.cost - (a.worth - a.cost))[0] ?? null;
  // without the past-price file (the public copy) the past-charts reading is always level, and grades go on without it
  if (up != null) gradeFinish(m, f, up, nowSec, big.intl != null && flow?.secs >= FLOW_MIN && (past != null || !model.past) && nowSec - last.t <= 5);
  const ap = recordAt(fit, P, up);
  return {
    side: f.side, score: f.score, market: up == null ? null : f.side === 'up' ? up : r2(1 - up), rows, value: val,
    learned: model.learned?.hist?.[m.horizon] ?? null, apart: ap && { ...ap, gap: Math.round(100 * Math.abs(P - up)) },
    record: { ...(model.finishRec?.[m.horizon] ?? { n: 0, right: null, market: null }), need: 30, at: m.horizon === '15m' ? '5 minutes left' : '2 minutes left' },
  };
}

const deckBase = {}; // slug -> row 0's $5 bucket, fixed per window so the deck's incremental columns line up
// slug -> {at, finish, book, cols}: the last reading an open deck got, which the window keeps once closed. cols: the book
// columns it had, which outlive the ring (book.js keeps 1,200 s, so a 15m window's first columns go 120 s after its close)
const atClose = {};
const deckFeeds = (slug) => ({
  ...spot.status(),
  trades: model.key === 'none' || model.key === 'bad' ? 'nokey' : !canSign() ? 'off'
    : tradeSince[slug] != null ? 'live' : Date.now() - deckRejectedAt < REJECT_MS ? 'refused' : 'off',
});

// Per-window parts of the deck message every open deck of that window shares this second. A closed window (the panel's
// settling and settled phases) is drawn as it ended (plan §10): its clock, line and book columns stop at the close.
function deckShared(m, nowSec) {
  const phase = phaseOf(m, nowSec, model.results[m.slug]), closed = phase === 'settling' || phase === 'settled';
  const sec = Math.min(Math.floor(nowSec), m.end), ix = model.index.btc, s = ix?.samples ?? [], last = s.findLast((x) => x.t <= sec);
  const { ptb, projected } = ptbOf(ix, m, phase, nowSec), btc = last?.px ?? null;
  const px = []; // BTC on a 2 s grid from start − 180 s: the newest sample within 5 s
  for (let T = m.start - LEAD, j = 0; T <= sec; T += 2) {
    while (j < s.length && s[j].t <= T) j++;
    if (s[j - 1]?.t > T - 5) px.push([T, r2(s[j - 1].px)]);
  }
  if (deckBase[m.slug] == null && (ptb ?? btc) != null) deckBase[m.slug] = Math.floor((ptb ?? btc) / ROW) - BAND_ROWS / 2;
  // the rows the deck shows (specs.md §4 lo/hi): BTC ± 1.25 typical moves left, the price to beat and the line, ± $12
  const sig = btc && sigUsd(ix.sigma, btc, model.rates?.volByHour, nowSec), mv = 1.25 * (sig || 0) * Math.sqrt(Math.max(0, m.end - nowSec));
  const ys = [...px.map((p) => p[1]), ...(ptb != null ? [ptb] : []), ...(btc != null ? [btc - mv, btc + mv] : [])];
  // only a deck open at the close saw the window end: otherwise its last reading is unknown, never the book after the close
  const k = closed && atClose[m.slug]?.at >= m.end - 5 ? atClose[m.slug] : null;
  return {
    ptb, btc, base: deckBase[m.slug] ?? null, last, sec, closed, k,
    vis: ys.length ? [Math.floor((Math.min(...ys) - 12) / 5) * 5, Math.ceil((Math.max(...ys) + 12) / 5) * 5] : null,
    d: { v: 1, slug: m.slug, label: m.label, start: m.start, end: m.end, now: sec, ptb: ptb == null ? null : r2(ptb), ptbFinal: ptb != null && !projected,
      sigma: sig ? r2(sig) : null }, // σ$ as the Finish score uses it, for the deck's rows in view
    px, feeds: deckFeeds(m.slug), finish: closed ? k?.finish ?? null : undefined,
  };
}

// Engine → deck (plan §3.5), once a second to each open deck, in view or not (it reads 5 s of silence as lost contact, as a
// hidden panel gets its 1 Hz); the book goes out whole for a new window, then from the column the deck last got (bookView's
// add). An ETH page gets one message, so the deck folds to its bar.
function pushDecks(nowSec) {
  const sec = Math.floor(nowSec), shared = new Map();
  for (const c of conns.values()) {
    const r = c.rec;
    if (r.role !== 'deck' || !c.hello) continue;
    const { market: m } = marketFor(r, nowSec);
    if (m.asset !== 'btc') {
      if (c.deck?.slug === m.slug) continue;
      c.deck = { slug: m.slug, base: null, n: 0 };
      post(c, { t: 'deck', d: { v: 1, slug: m.slug, label: m.label, start: m.start, end: m.end, now: sec, ptb: null, ptbFinal: false, sigma: null, status: 'eth', feeds: deckFeeds(m.slug), px: [], book: null, finish: null, big: [], bigSince: null } });
      continue;
    }
    if (!r.open) continue;
    let x = shared.get(m.slug);
    if (!x) shared.set(m.slug, (x = deckShared(m, nowSec)));
    const from = x.base != null && c.deck?.slug === m.slug && c.deck.base === x.base ? c.deck.n : null;
    let book = spot.view({ start: m.start, now: x.sec, ptb: x.ptb, btc: x.btc, base: x.base, from, vis: x.vis });
    c.deck = { slug: m.slug, base: x.base, n: book.cols ? book.cols.length : book.add.from + book.add.cols.length };
    const kc = atClose[m.slug]?.cols;
    if (x.closed) { // NOW, walls and TRADED as they stood at the close (walls still waiting then run to it), else nothing;
      // the columns kept fill those the ring has dropped since
      const k = x.k?.book, fill = (cs, i0) => (kc ? cs.map((v, i) => v ?? kc[i0 + i] ?? null) : cs);
      book = { ...book, cols: book.cols && fill(book.cols, 0), add: book.add && { from: book.add.from, cols: fill(book.add.cols, book.add.from) },
        now: k?.now ?? null, walls: k?.walls.map((w) => (w.b >= x.k.at ? { ...w, b: m.end } : w)) ?? [],
        traded: k?.traded ?? null, tradedTotal: k?.tradedTotal ?? null, tradedSince: k?.tradedSince ?? null };
    }
    if (x.finish === undefined) x.finish = finishOf(m, x.ptb, nowSec);
    const cols = book.cols ?? (kc?.length >= book.add.from ? [...kc.slice(0, book.add.from), ...book.add.cols] : null); // all the deck has
    if (x.closed) (atClose[m.slug] ??= {}).cols = cols;
    else atClose[m.slug] = { at: x.sec, finish: x.finish, book: { now: book.now, walls: book.walls, traded: book.traded, tradedTotal: book.tradedTotal, tradedSince: book.tradedSince }, cols };
    const off = (v) => v === 'down' || v === 'off';
    const status = nowSec < m.start ? 'pre' : x.closed ? 'closed'
      : globalThis.navigator?.onLine === false || (off(x.feeds.coinbase) && off(x.feeds.kraken) && Date.now() - spotOpenedAt > 15e3) ? 'offline'
      : !x.last || !book.now ? 'warming' : 'ok';
    const since = tradeSince[m.slug];
    post(c, { t: 'deck', d: { ...x.d, status, feeds: x.feeds, px: x.px, book, finish: x.finish, big: bigTrades.list(m.slug), bigSince: since > m.start ? since : null } });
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
function broadcast(msg) { for (const c of conns.values()) if (c.rec.role !== 'deck') post(c, msg); } // flashes are for panels and the dashboard

function guardMarket(c) {
  const ctx = c.rec.role === 'panel' ? c.rec : { ...c.rec, url: '', follow: SERIES.includes(model.settings.watchSeries?.[0]) ? model.settings.watchSeries[0] : 'btc-5m' };
  return marketFor(ctx, model.now / 1000).market;
}

function moveTarget(slug, step) {
  const bet = model.bets.find((b) => b.slug === slug && b.status === 'open');
  const pos = bet ? positionOf(bet, model.books[slug], model.theta.value, { bookLive: false, targetRule: model.settings.target }) : null;
  // with no default target ('none'), the first press starts from the price you would sell at now, else from break-even
  const cur = model.targets[slug] ?? pos?.target?.px ?? (pos ? (pos.bid ?? pos.exitBE ?? 0.5) - step * 0.01 : null);
  if (cur == null) return;
  model.targets[slug] = Math.min(0.99, Math.max(0.01, Math.round((cur + step * 0.01) * 100) / 100)); // prices tick 1¢ to 99¢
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
  const { rec } = c, panel = rec.role === 'panel', dash = rec.role === 'dash', deck = rec.role === 'deck';
  model.now = engineNow();
  const setUrl = (u) => { if (!dash && typeof u === 'string' && u.startsWith('https://polymarket.us/')) rec.url = u; };
  const setFollow = (f) => { if (SERIES.includes(f)) rec.follow = f; };
  if (deck) c.deck = null; // the deck's next message carries the whole book, whatever it kept while folded or hidden
  switch (m?.t) {
    case 'hello': c.hello = true; rec.visible = !!m.visible; setUrl(m.url); setFollow(m.follow); if (deck) rec.open = !!m.open; break;
    case 'deck': if (deck) rec.open = !!m.open; break;
    case 'url': setUrl(m.url); break;
    case 'follow': setFollow(m.series); break;
    case 'visible':
      rec.visible = !!m.visible;
      if (panel && rec.visible) poller.tick(model.now, 0);
      break;
    case 'submitClick': if (panel) model.fillsFeed.fastUntil = model.now + 20e3; break;
    case 'target': if (panel && typeof m.slug === 'string' && (m.step === 1 || m.step === -1)) moveTarget(m.slug, m.step); break;
    case 'resume':
      if (deck) break; // the deck has no Resume button
      model.signed.stopped = false;
      db.del('meta', 'signedStop').catch(report('signedStop'));
      if (model.key === 'limited') model.key = signer ? 'ok' : 'none';
      model.gateway.stopped = false;
      poller.refresh();
      break;
    case 'guard': {
      if (deck || (m.action === 'hidden' && !panel)) break;
      const r = applyAction(model, { ...m, market: guardMarket(c) });
      if (r.error) { post(c, { t: 'error', text: r.error }); break; }
      setGuard(r.guard);
      r.events.forEach(logEvent);
      break;
    }
    case 'keyChanged': if (dash) keyChanged({ limited: m.limited === true }).catch(report('key')); break;
    case 'refresh': if (dash && canSign()) poller.backfill(); break;
    case 'testAlert': if (dash && typeof m.id === 'string') alerts.test(m.id, model, io); break;
    case 'rec': if (dash && m.action === 'exported' && Number.isFinite(m.through)) { recorder.setExported(m.through); due.recPrune = 0; } break;
  }
}

chrome.runtime.onConnect.addListener((port) => {
  const s = port.sender, role = port.name;
  const page = role === 'panel' || role === 'deck'; // the deck (plan §3.5) is checked like the panel
  const ok = s?.id === chrome.runtime.id && (page ? s.url?.startsWith('https://polymarket.us/') : role === 'dash' && s.url?.startsWith(DASHBOARD));
  if (!ok) { port.disconnect(); return; }
  const c = { port, rec: { id: nextPortId++, role, url: page ? s.url : '', visible: false, follow: 'btc-5m', ...(role === 'deck' && { open: false }) }, hello: false, json: '', sentAt: 0 };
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
// ---------- window history (engine/history.js) ----------
// One row a minute for every BTC window a panel or deck shows, on the first tick of each minute: what the bundled history
// holds, plus the buyers vs sellers line and Polymarket US's big bets, which only an open deck sees. Live rows come from the live book, so
// they are never frozen prints (stale 0).
const hist = new Map(); // slug -> {slug, hz, start, ptb, upWon, rows}: this session's windows and those still waiting for a result
const lineMemo = {}; // slug -> {sec, tail}: finishOf's row fields this second (tailOf)
let histVersion = 0; // windows that got their result since boot: the fit is redone when this moves
const k1000 = (x) => (x == null ? null : Math.round(x * 1000));
function logHistory(ms, nowSec) {
  const sec = Math.floor(nowSec), ix = model.index.btc, last = ix?.samples?.at(-1);
  for (const m of ms) {
    if (m.asset !== 'btc' || (m.horizon !== '5m' && m.horizon !== '15m')) continue;
    const M = (m.end - m.start) / 60 - 1, k = Math.floor((sec - m.start) / 60); // row k − 1 is k minutes after the start
    // a BTC price older than the slowest index poll (5 s, engine tick) means the index has stopped
    if (k < 1 || k > M || !last || sec - last.t > 5 || hist.get(m.slug)?.rows[k - 1]) continue;
    const { ptb, projected } = ptbOf(ix, m, 'live', nowSec), sd = sidesOf(model, m, 'pre')?.up;
    if (ptb == null || projected || sd?.source !== 'ws' || sd.bid == null || sd.ask == null) continue;
    const lm = lineMemo[m.slug]?.sec === sec ? lineMemo[m.slug] : null;
    let tail = lm?.tail;
    if (!lm) { // no deck open: the lines as finishOf would read them, but for buyers vs sellers
      const f = finishScore({ btc: last.px, ptb, sig: sigUsd(ix.sigma, last.px, model.rates?.volByHour, nowSec), tau: Math.ceil(m.end - nowSec) });
      const c = pastCount(model.aids[m.slug]?.project, ptb);
      tail = tailOf(f ? f.v[0] : null, c?.n === LINES ? c.up : null, null, bigOf(m, sec));
    }
    let w = hist.get(m.slug);
    if (!w) {
      hist.set(m.slug, (w = { slug: m.slug, hz: m.horizon, start: m.start, ptb: r2(ptb), upWon: model.results[m.slug]?.upWon ?? null, rows: Array(M).fill(null) }));
      if (w.upWon == null) resultMarkets.push(m);
    }
    w.rows[k - 1] = [Math.round(sd.bid * 100), Math.round(sd.ask * 100), Math.round(last.px - ptb), 0, model.lightUp ? lightCode(model.lightUp) : null, ...tail];
    db.put('history', w).catch(report('history'));
  }
}
// ---------- the past-price grid: Project's past charts and typical move by hour (engine/history.js) ----------
// data/past-btc.bin (the bundled 60 days) plus every hour of BTC the extension has seen since: IndexedDB 'grid', one
// record per UTC hour h holding its 720 5 s points (h + 4 + 5i, NaN where none). Project's library of past moments is
// rebuilt from it once an hour (about a quarter second on the bundled days), and each finished hour's σ goes to meta
// 'volHours', which the learning step turns into the typical move by hour.
const GRID_PAD = 17280; // the grid grows a day of 5 s points at a time
let pastGrid = null, gridNext = 0, volHours = {}, hoursVersion = 0;
const gridAt = (t) => (t - pastGrid.T0) / 5, hourOf = (t) => t - (t % 3600);
const coneOf = (hz) => model.learned?.cone?.[hz] ?? model.aidRecords?.cone?.[hz]?.width ?? null; // null: aids.js CONE
function buildGrid(bin, chunks, nowSec) {
  const T0 = bin ? new Float64Array(bin, 0, 1)[0] : (chunks[0]?.h ?? hourOf(Math.floor(nowSec) - KEEP_SAMPLES_S)) + 4;
  const G = new Float32Array(Math.ceil((nowSec - T0) / 5) + GRID_PAD).fill(NaN);
  if (bin) G.set(new Float32Array(bin, 8));
  pastGrid = { T0, G };
  for (const c of chunks) if (gridAt(c.h + 4) >= 0) G.set(c.px, gridAt(c.h + 4));
  let added = false; // an hour that finished while the engine was down
  for (const c of chunks) if (volHours[c.h] == null && c.h + 3600 <= nowSec) { const s = hourSigma(T0, G, c.h); if (s != null) { volHours[c.h] = s; added = true; } }
  if (added) db.put('meta', { k: 'volHours', v: volHours }).catch(report('grid'));
  rebuildLibrary();
}
function rebuildLibrary() {
  const lib = pastLibrary(pastGrid.T0, pastGrid.G);
  model.past = lib.at.length ? lib : null; // no complete moment yet (the public copy's first hours): no lines, as without the file
}
// once a minute: the new 5 s points of the BTC index, saved by hour; a finished hour gets its σ and the library its moments
function logGrid(nowSec) {
  const s = model.index.btc?.samples, sec = Math.floor(nowSec);
  if (!pastGrid || !s?.length) return;
  const pts = gridOf(s, Math.max(gridNext, sec - KEEP_SAMPLES_S), sec).filter((p) => p.t >= pastGrid.T0);
  if (!pts.length) return;
  const hours = new Set();
  let rebuild = false;
  for (const p of pts) {
    if (gridAt(p.t) >= pastGrid.G.length) { const G = new Float32Array(gridAt(p.t) + GRID_PAD).fill(NaN); G.set(pastGrid.G); pastGrid.G = G; rebuild = true; }
    pastGrid.G[gridAt(p.t)] = p.px; hours.add(hourOf(p.t));
  }
  gridNext = pts.at(-1).t + 5;
  db.put('grid', [...hours].map((h) => ({ h, px: pastGrid.G.slice(gridAt(h + 4), gridAt(h + 4) + 720) }))).catch(report('grid'));
  for (const h of hours) {
    if (h + 3600 > sec || volHours[h] != null) continue;
    const v = hourSigma(pastGrid.T0, pastGrid.G, h);
    if (v != null) { volHours[h] = v; hoursVersion++; db.put('meta', { k: 'volHours', v: volHours }).catch(report('grid')); }
    rebuild = true;
  }
  if (rebuild) rebuildLibrary();
}

// ---------- the aids' records: every watched BTC window graded as research/aid_records.mjs grades the bundled ones ----------
const halves = new Map(); // slug -> half-time reading (aids.js halfTimeOf), or {end, none} without one, until the close
function aidHalves(ms, nowSec) {
  const ix = model.index.btc, s = ix?.samples ?? [], last = s.at(-1), sec = Math.floor(nowSec);
  if (!last) return;
  for (const m of ms) {
    if (m.asset !== 'btc' || (m.horizon !== '5m' && m.horizon !== '15m') || halves.has(m.slug)) continue;
    const half = m.start + (m.end - m.start) / 2;
    if (sec < half || sec > half + 5 || last.t < half) continue; // at half-time, once a price from it on has come in
    const { ptb, projected } = ptbOf(ix, m, 'live', nowSec), grid = gridOf(s, half - 960, half), a = grid.at(-1);
    const sig = a && ptb != null && !projected ? sigUsd(sigmaFrom(minutePoints(s, half)), a.px, model.rates?.volByHour, half) : null;
    const h = sig && halfTimeOf({ start: m.start, end: m.end, ptb, grid, sig, lib: model.past, width: coneOf(m.horizon) });
    halves.set(m.slug, h || { end: m.end, none: true });
  }
  for (const [slug, h] of halves) {
    if (sec > h.end + 60 || (h.none && sec >= h.end)) { halves.delete(slug); continue; } // no price reached the close in a minute: no grade
    if (h.none || last.t <= h.end) continue; // wait for a price past the close, so the last 5 s point is final
    halves.delete(slug);
    const g = gradeHalf(h, gridOf(s, h.t0, h.end));
    saveAid(slug, { wave: g.wave, inside: g.inside == null ? null : Math.round(g.inside * 1e4) / 1e4, z: g.z.map((z) => Math.min(400, zKey(z))), lines: h.lines, above: h.above })
      .catch(report('history'));
  }
}
async function saveAid(slug, aid) {
  const w = hist.get(slug) ?? (await db.get('history', slug));
  if (!w) return; // no minute of this window was recorded (no live book): nothing to attach the grade to
  w.aid = aid;
  await db.put('history', w);
  if (w.upWon != null) histVersion++; // already settled: relearn now (completeHistory does it otherwise)
}

function completeHistory(slug, upWon) {
  const w = hist.get(slug);
  if (!w || w.upWon != null || upWon == null) return;
  w.upWon = upWon ? 1 : 0;
  db.put('history', w).then(() => { histVersion++; }, report('history'));
  hist.delete(slug); // the worker reads finished windows from the store
}

// Relearns in engine/learn.js when a watched window gets its result (the fit too), or the value-snipe rules or the fee
// rate change (the snipe figures and base rates only). One job at a time; a change during a job runs one more after it.
let learnWorker = null, learning = false, learnedKey = null, fitVersion = -1;
function learnStep() {
  const key = JSON.stringify([model.settings.value, model.theta.value, histVersion, hoursVersion]);
  if (learning || key === learnedKey || typeof Worker === 'undefined') return; // no Worker: the Node tests
  const fits = fitVersion !== histVersion || !model.learned?.fits, v = histVersion;
  learning = true;
  learnWorker ??= new Worker(new URL('./learn.js', import.meta.url), { type: 'module' });
  learnWorker.onmessage = ({ data }) => {
    learning = false; learnedKey = key;
    if (!data.ok) return report('learn')(data.error);
    const out = data.out, prev = model.learned;
    if (fits) fitVersion = v;
    model.learned = { fits: out.fits ?? prev?.fits ?? null, snipes: out.snipes, hist: out.hist, records: out.records, cone: out.cone, at: Date.now() };
    model.rates = out.rates;
    model.dataVersion++;
    db.put('meta', [{ k: 'learned', v: model.learned }, { k: 'baseRates', v: model.rates }]).catch(report('learned'));
  };
  learnWorker.onerror = (e) => { learning = false; learnedKey = key; report('learn')(e.message); };
  try { learnWorker.postMessage({ rules: model.settings.value, theta: model.theta.value, fits }); }
  catch (e) { learning = false; learnedKey = key; report('learn')(e); } // the last figures stay; the next change tries again
}
const snipes = new Set(); // slugs already logged; one row per window, at its first value buy on the live book
let resultMarkets = []; // this session's logged snipes and graded Finish scores, so their result gets fetched after the page moves on
function logSnipes(panels, nowSec) {
  for (const p of panels) {
    const mk = marketFor(p, nowSec).market, v = snipes.has(mk.slug) ? null : valueFor(model, mk);
    const sd = v?.hit && sidesOf(model, mk, 'pre');
    if (!sd || sd.up.source !== 'ws' || !model.lightUp) continue;
    const dog = v.side === 'up' ? 'down' : 'up', R = model.settings.value[mk.horizon], L = lightsOf(model.lightUp, dog === 'up' ? 1 : -1); // always the underdog, even while holding
    snipes.add(mk.slug); resultMarkets.push(mk);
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
    } else if (c.rec.role === 'dash' && t - c.sentAt >= 1000) { // ≤ 1 Hz on change, and a heartbeat at least every 2 s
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
  const panels = model.ports.filter((p) => p.role === 'panel'), views = model.ports.filter(isView);
  const visible = views.some((p) => p.visible), live = views.length > 0 || holding;

  // I/O cadences (G8). In a final minute polls land every 0.75–1 s, so every second of the settlement average gets a print
  // (≤ 1.33 req/s on the public gateway, where three 429s stop it).
  const finalMin = markets.some((m) => nowSec >= m.end - 61 && nowSec < m.end);
  if (live && watch.assets.length && !indexBusy && Date.now() - indexAt >= (visible || holding ? (finalMin ? 750 : 1000) : 5000)) {
    pollIndex(watch.assets, markets).catch(report('index'));
  }
  resultMarkets = resultMarkets.filter((m) => nowSec < m.end + 600 && !model.results[m.slug]);
  pollExact([...markets, ...resultMarkets], nowSec);
  pollSettlements(markets, nowSec);
  const shown = views.map((p) => [p, marketFor(p, nowSec).market]); // [port, its market] of every panel and deck
  pollOdds(shown.map(([, m]) => m), nowSec);
  const recSet = model.settings.record && !(Date.now() - recRejectedAt < REJECT_MS) ? recSlugs(nowSec) : [];
  const deckSet = Date.now() - deckRejectedAt < REJECT_MS ? [] : deckSlugs(nowSec);
  recTrade = canSign() && recSet.length > 0; deckTrade = canSign() && deckSet.length > 0;
  const tradeSet = recTrade || deckTrade ? [...new Set([...recSet, ...deckSet])] : [];
  const renew = tradesStep(tradeSet, nowSec);
  sock.setSlugs(canSign() ? [...(live ? watch.slugs : []), ...recSet] : [], { tradeSlugs: tradeSet, renew });
  spotStep(shown.some(([p, m]) => p.role === 'deck' && p.open && m.asset === 'btc' && nowSec >= m.start - LEAD - 60 && nowSec < m.end));
  for (const m of new Map(shown.map(([, m]) => [m.slug, m])).values()) if (hasAids(m)) updateAids(m, nowSec);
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
    pushDecks(nowSec);
  }
  // the lights run whenever a BTC panel shows (Coinbase's public candles, never Polymarket): the history records them
  // with every window, whether or not a value snipe is on
  if (panels.length && watch.assets.includes('btc')) {
    candles.tick(model.now).catch(report('candles'));
    model.lightUp = candles.signals(model.now);
    if (newSecond) logSnipes(panels, nowSec);
  }
  if (newSecond) {
    const ms = [...new Map(shown.map(([, m]) => [m.slug, m])).values()];
    intl.tick(ms.filter((m) => m.asset === 'btc' && (m.horizon === '5m' || m.horizon === '15m')).map((m) => intlSlug(m.horizon, m.start)));
    logHistory(ms, nowSec); aidHalves(ms, nowSec); learnStep(); whaleStep(ms, nowSec);
  }
  if (newSecond && (!gridNext || every('grid', 60e3))) logGrid(nowSec); // at once until the first points are in, then once a minute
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
  for (const map of [model.books, model.odds, model.lockSamples, model.upHist, oddsAt, settleTries, model.aids, model.whale, deckBase, atClose]) for (const k of Object.keys(map)) if (old(k)) delete map[k];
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
  const [settings, rates, fills, resolutions, results, guardRow, targetsRow, s, signedStop, recMeta, recWarned, snipeRows, fillsV, gradeRows, aidRecords, pastBin, learnedRow, ratesRow, histRows, gridRows, volRow, walletFile, walletRows, sweptRow, whaleRow] = await Promise.all([
    loadSettings(),
    fetch(new URL('../data/base-rates.json', import.meta.url)).then((r) => r.json()),
    db.getAll('fills'), db.getAll('resolutions'), db.getAll('results'), db.get('meta', 'guard'), db.get('meta', 'targets'), loadSigner(engineNow),
    db.get('meta', 'signedStop'), db.get('meta', 'rec'), db.get('meta', 'recWarned'), db.getAll('snipes'), db.get('meta', 'fillsV'),
    db.getAll('grades'),
    // the aids' records are shown, never needed: without the file the record lines read as missing
    fetch(chrome.runtime.getURL('data/aid-records.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    // Project's past BTC prices (research/past_btc.mjs): a local file, absent from the public copy, which then draws no lines
    fetch(chrome.runtime.getURL('data/past-btc.bin')).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null),
    // the last fit and base rates the history gave, so the needle and Share value use them before this session relearns
    db.get('meta', 'learned'), db.get('meta', 'baseRates'),
    db.getAll('history', { index: 'start', range: globalThis.IDBKeyRange?.lowerBound(Math.floor(Date.now() / 1000) - DAY_S) }), // a day back, as the grades
    // shortcut: every saved hour is read at start-up (about 25 MB a year of watching); past a few years, read the last year only
    db.getAll('grid'), db.get('meta', 'volHours'),
    // the wallet records: the bundled ones (research/big_bets.mjs) and those grown since
    fetch(chrome.runtime.getURL('data/wallets.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null), db.getAll('wallets'), db.get('meta', 'intlSwept'),
    db.get('meta', 'whaleLive'), // the whale signals' live record (whaleStep)
  ]);
  recorder.boot(recMeta?.v ?? null); // the engine gap from the last flush to now
  recWarnedAt = recWarned?.v ?? null;
  for (const r of snipeRows) snipes.add(r.slug);
  const nowSec = Date.now() / 1000, keep = new Set([...fills.map((f) => f.slug), ...snipes]);
  Object.assign(model, { settings: withDefaults(settings), rates: ratesRow?.v ?? rates, fills, resolutions, learned: learnedRow?.v ?? null });
  for (const w of histRows) if (w.upWon == null) hist.set(w.slug, w);
  model.results = Object.fromEntries(results.filter((r) => !staleResult(r, keep, Date.now()))
    .map(({ slug, upWon, closeAvg, ptb, official }) => [slug, { upWon, closeAvg, ptb, official }]));
  model.guard = guardRow?.v ?? initialGuard(fmt.dayKey(Date.now()));
  model.aidRecords = aidRecords;
  volHours = volRow?.v ?? {};
  if (walletFile?.big) bigCfg = walletFile.big;
  for (const [w, [n, e, v, S = 0, P = 0]] of Object.entries(walletFile?.recs ?? {})) wallets.set(w, { n, e, v, S, P });
  // a bundled file that reaches into the windows the records since hold would count those twice: those records start over
  // after its end (the sweep reads back a day, so most come back)
  const sw = sweptRow?.v, fileTo = walletFile?.to ?? 0, fresh = !sw?.from || fileTo < sw.from;
  if (fresh) sweptSince = sw?.from ?? null;
  else for (const { w } of walletRows) db.del('wallets', w).catch(report('wallets'));
  for (const { w, ...r } of fresh ? walletRows : []) { liveRecs.set(w, r); const b = wallets.get(w); wallets.set(w, b ? { n: b.n + r.n, e: b.e + r.e, v: b.v + r.v, S: b.S + (r.S ?? 0), P: b.P + (r.P ?? 0) } : { S: 0, P: 0, ...r }); }
  walletModel = ratingModel(wallets.values());
  if (whaleRow?.v) whaleLive = model.whaleLive = whaleRow.v;
  intl.sweptFrom(Math.max(fresh ? sw?.to ?? 0 : 0, fileTo));
  buildGrid(pastBin, gridRows, nowSec);
  for (const g of gradeRows) grades.set(g.slug, g);
  model.finishRec = finishRecord(gradeRows);
  for (const g of gradeRows) completeGrade(g.slug, model.results[g.slug]?.upWon); // a result that came in while the engine was down
  for (const w of [...hist.values()]) completeHistory(w.slug, model.results[w.slug]?.upWon);
  // a grade whose result was still out at the restart (up to a day old): within 10 min of its close the 1 s index gets it, as
  // for this session's grades; an older one gets one official-settlement try each, one at a time
  const late = [];
  for (const g of [...gradeRows, ...[...hist.values()].filter((w) => !grades.has(w.slug))]) {
    const m = g.upWon == null && parseMarket(g.slug);
    if (!m || m.end <= nowSec - DAY_S) continue;
    if (nowSec < m.end + 600) resultMarkets.push(m); else late.push(m.slug);
  }
  (async () => {
    for (const slug of late) {
      const v = await fetchSettlement(model.gateway, slug);
      if (v != null) setResult(slug, { closeAvg: null, ptb: null, upWon: v, official: true });
    }
  })().catch(report('settlement'));
  // a target outlives its window by a day at most
  model.targets = Object.fromEntries(Object.entries(targetsRow?.v ?? {}).filter(([slug]) => (parseMarket(slug)?.end ?? 0) > nowSec - DAY_S));
  signer = s;
  model.signed.stopped = !!signedStop; // a 429 before the restart still holds
  model.key = !s ? 'none' : signedStop ? 'limited' : 'ok';
  rebuildBets();
  if (signer && !signedStop) {
    poller.backfill(); refreshBalance().catch(report('balance'));
    // once: fills saved before the your-side fix (lib/journal.js, 2026-12-15) may be the other trader's side (v2), and
    // deposits and withdrawals were not kept before 2026-12-16 (v3, for the chart's Balance)
    if (fillsV?.v !== 3) poller.rescan().then((ok) => ok && db.put('meta', { k: 'fillsV', v: 3 })).catch(report('rescan'));
  }
  new Worker(new URL('./ticker.js', import.meta.url)).onmessage = () => { try { tick(); } catch (e) { report('tick')(e); } };
}
const ready = boot();
// a failed boot would leave a zombie engine: start over (panels reconnect on their own once the port drops)
ready.catch((e) => { report('boot')(e); setTimeout(() => location.reload(), 5000); });
