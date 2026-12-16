// Dashboard entry (D1): router, top bar, engine port, settings. Every page module exports mount(root, ctx) and
// update(ctx, what) with what = 'state' | 'data' | 'settings' | 'route'. root is the 12-column grid.
import { SETTINGS_KEY, withDefaults } from '../lib/settings.js';
import { logEvent } from '../engine/db.js';
import { keyInfo } from '../engine/keystore.js';
import { dayStats } from '../engine/stats.js';
import { DEV, devFixture, loadData } from './data.js';
import { h, icon, button, verdictChip, feedDot, feedDots, toneOf, limit } from './ui.js';
import { suggestions, useLimit, recStatusText, recCautionText } from './pages/settings.js';

const { fmt } = globalThis;
const TITLES = { today: 'Today', journal: 'Journal', stats: 'Stats', tilt: 'Tilt & habits', costs: 'Costs & execution', lab: 'Market lab', settings: 'Settings', welcome: null };
const $ = (id) => document.getElementById(id);
const root = $('root'), topRight = $('top-right');
$('page-tz').textContent = `All times ${fmt.ZONE}`;

// One hover card for every [data-tip] on any page (tag chips, chart marks, labels): follows the pointer, or sits
// under a focused element. The first line of a tip is its heading.
const tipEl = document.body.appendChild(h('div', { class: 'tip hover-tip', role: 'tooltip', hidden: true }));
let tipFor = null;
function tipAt(t, x, y) {
  if (t !== tipFor) { tipFor = t; tipEl.hidden = !t; if (t) tipEl.textContent = t.dataset.tip; }
  if (!t) return;
  const w = tipEl.offsetWidth, ht = tipEl.offsetHeight;
  tipEl.style.left = `${Math.max(8, x + 14 + w > innerWidth - 8 ? x - 14 - w : x + 14)}px`;
  tipEl.style.top = `${Math.max(8, y + 18 + ht > innerHeight - 8 ? y - 10 - ht : y + 18)}px`;
}
const tipOf = (e) => e.target.closest?.('[data-tip]') ?? null;
document.addEventListener('pointermove', (e) => tipAt(tipOf(e), e.clientX, e.clientY));
document.documentElement.addEventListener('pointerleave', () => tipAt(null));
document.addEventListener('focusin', (e) => { const t = tipOf(e), r = t?.getBoundingClientRect(); tipAt(t, r?.left, r?.bottom); });
document.addEventListener('focusout', () => tipAt(null));
addEventListener('scroll', () => tipAt(null), true);

let port = null, backoff = 500, lastDash = Date.now(), page = null, routeSeq = 0;

const ctx = {
  state: null, // DashState from the engine (null until the first message)
  settings: withDefaults(null),
  data: null, // dashboard/data.js loadData()
  keyInfo: null, // engine/keystore.js keyInfo(): {keyIdTail, savedAt} | null
  engineDown: false, // no dash message for 5 s
  route: { page: 'today', arg: null }, // #journal/<slug> -> {page: 'journal', arg: slug}
  head: { title: $('page-title'), tools: $('page-tools') },
  // engine clock, advanced locally between messages so countdowns tick
  now: () => (ctx.state ? ctx.state.now + Date.now() - lastDash : Date.now()),
  go: (hash) => { location.hash = hash; },
  send(msg) { try { port.postMessage(msg); return true; } catch { return false; } }, // false: not sent (reconnect handles the port)
  restart() { if (!DEV) chrome.runtime.sendMessage({ t: 'sw.ensureEngine' }).catch(() => {}); },
  async saveSettings(next) {
    const s = withDefaults(next), limitsChanged = JSON.stringify(s.limits) !== JSON.stringify(ctx.settings.limits);
    ctx.settings = s;
    applyPalette();
    if (!DEV) await chrome.storage.local.set({ [SETTINGS_KEY]: s });
    notify('settings');
    if (limitsChanged) await ctx.reload(); // auto tags (past limit, after streak) depend on the limits
  },
  async logEvent(row) {
    if (DEV) { ctx.data.events.push({ ...row, id: ctx.data.events.length + 1, ts: row.ts ?? Date.now() }); return notify('data'); }
    await logEvent(row);
    await ctx.reload();
  },
  reload,
};

let loading = null, again = false;
async function reload() {
  if (loading) { again = true; return loading; }
  loading = (async () => {
    do {
      again = false;
      try { ctx.data = await loadData({ limits: ctx.settings.limits, now: ctx.now() }); } catch (e) { toast(`Could not read the local database: ${e.message}`); }
    } while (again);
  })();
  await loading;
  loading = null;
  notify('data');
}

function notify(what) {
  drawTop();
  if (page?.ready) page.mod.update?.(ctx, what);
}

// ---------- router ----------
async function route() {
  const [p, ...rest] = (location.hash.slice(1) || 'today').split('/');
  const name = p in TITLES ? p : 'today';
  ctx.route = { page: name, arg: rest.length ? decodeURIComponent(rest.join('/')) : null };
  drawTop();
  for (const a of document.querySelectorAll('.tabs a')) {
    if (a.dataset.page === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (page?.name === name) return page.mod.update?.(ctx, 'route');
  const seq = ++routeSeq;
  const mod = await import(`./pages/${name}.js`);
  if (seq !== routeSeq) return;
  page = { name, mod, ready: false };
  root.replaceChildren();
  ctx.head.tools.replaceChildren();
  ctx.head.title.textContent = TITLES[name] ?? '';
  $('page-head').hidden = !TITLES[name];
  document.title = TITLES[name] ? `${TITLES[name]} · BetterBet` : 'BetterBet';
  scrollTo(0, 0);
  await mod.mount(root, ctx);
  if (page.mod === mod) page.ready = true;
}

// ---------- top bar: feed dots (key and balance in their tooltip), verdict chip, today's net ----------
const slots = { feeds: h('span'), verdict: h('span', { class: 'shrink' }), net: h('span') };
const drawn = {};
function slot(name, key, build) {
  if (drawn[name] === key) return;
  drawn[name] = key;
  slots[name].replaceChildren(...[build()].flat().filter(Boolean));
}
const ACTION = { setLimits: () => ctx.go('#settings'), resume: () => ctx.send({ t: 'resume' }) };
function drawTop() {
  const s = ctx.state, v = s?.verdict;
  const by = s?.rec?.exportBy ?? null;
  slot('feeds', JSON.stringify([s?.feeds ?? null, s?.rec ?? null, by != null && by <= ctx.now()]), () => {
    if (!s) return null;
    const el = feedDots(s.feeds);
    // unexported recordings about to be deleted outrank the recording status, and show even with recording off
    if (by != null) el.append(h('span', { class: 'feed down', 'data-tip': `Recorder\n${recCautionText(by, ctx.now())}` }, h('i', { class: 'dot' }), h('span', { class: 'feed-label num' }, 'Rec: export soon')));
    else if (s.rec && s.rec.status !== 'off') { const rec = feedDot(s.rec, 'Rec'); rec.dataset.tip = `Recorder\n${recStatusText(s.rec)}`; el.append(rec); }
    return el;
  });
  // no limit yet: offer the suggested one as one click (a first limit is a tightening, so it applies now)
  const sug = v?.id === 'no_limit' ? suggestions(ctx)?.lossLimit : null;
  slot('verdict', ctx.engineDown ? 'down' : JSON.stringify([v ?? null, sug]), () => (ctx.engineDown
    ? [h('span', { class: 'verdict tier-stale' }, icon('stale', { size: 14 }), h('span', { class: 'v-text' }, 'Engine not running')), button({ label: 'Restart', onClick: ctx.restart })]
    : !s ? h('span', { class: 'verdict tier-calm' }, icon('stale', { size: 14 }), h('span', { class: 'v-text' }, 'Connecting…'))
      : sug != null ? [verdictChip(v), button({ label: `Use ${limit(sug)} limit`, kind: 'primary sm', onClick: () => useLimit(ctx, 'lossLimit', sug) })]
        : verdictChip(v, ACTION[v.action?.kind])));
  const t = ctx.data && dayStats(ctx.data.bets, fmt.dayKey(ctx.now()));
  const showNet = t?.bets && ctx.route?.page !== 'today'; // the Today page's first tile says it
  slot('net', showNet ? String(t.net) : '', () => showNet && h('span', { class: 'today-net' }, h('span', { class: 'lbl' }, 'Today'), h('span', { class: ['num', toneOf(t.net)] }, fmt.money(t.net))));
  fitTop();
}
// Short of room, the feed labels go to their dots (tips and screen-reader text stay) before the verdict is cut; then
// today's net goes (the Today page shows it, and a loss verdict's figure is usually the same number); then the
// verdict's words wrap to two lines.
function fitTop() {
  const feeds = slots.feeds.firstElementChild, v = slots.verdict.querySelector('.verdict');
  const cut = () => [v, v?.querySelector('.v-text')].some((el) => el && el.scrollWidth > el.clientWidth);
  feeds?.classList.remove('no-labels');
  v?.classList.remove('wrap');
  slots.net.hidden = false;
  if (feeds && cut()) feeds.classList.add('no-labels');
  if (cut()) slots.net.hidden = true;
  if (cut()) v.classList.add('wrap');
}
addEventListener('resize', fitTop);
document.fonts?.ready.then(fitTop);

let lastFlash = 0;
function flash(tier) {
  const el = slots.verdict.querySelector('.verdict');
  if (!el || Date.now() - lastFlash < 350) return;
  lastFlash = Date.now();
  el.style.setProperty('--flash', tier === 'stop' ? 'var(--bad)' : tier === 'warning' || tier === 'caution' || tier === 'stale' ? 'var(--warn)' : 'var(--text-2)');
  el.classList.remove('flash');
  void el.offsetWidth; // restart the animation
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1500); // --dur-cue
}

function toast(text) {
  const t = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}

// ---------- engine port (spec G3) ----------
function connect() {
  try { port = chrome.runtime.connect({ name: 'dash' }); } catch { return retry(); }
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; port = null; ctx.restart(); retry(); });
  ctx.send({ t: 'hello', v: 1, visible: document.visibilityState === 'visible' });
}
function retry() {
  setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 5000);
}
function onMessage(m) {
  if (m.t === 'dash') {
    const prev = ctx.state;
    ctx.state = m.state; lastDash = Date.now(); backoff = 500; ctx.engineDown = false;
    if (prev?.key !== m.state.key) keyInfo().then((k) => { ctx.keyInfo = k; notify('state'); }, () => {});
    if (!prev || prev.dataVersion !== m.state.dataVersion) reload();
    notify('state');
  } else if (m.t === 'flash') flash(m.tier);
  else if (m.t === 'error') toast(m.text);
}

function applyPalette() {
  const root = document.documentElement, q = DEV ? new URLSearchParams(location.search) : null;
  if ((q?.get('palette') ?? ctx.settings.palette) === 'pm') root.dataset.palette = 'pm';
  else delete root.dataset.palette;
  // dev screenshots may pin ?theme= and ?palette=; otherwise the saved theme, mirrored for theme-boot.js's first paint
  const pinned = q?.get('theme');
  root.dataset.theme = pinned || ctx.settings.theme;
  if (!pinned) try { localStorage.setItem('udh-theme', ctx.settings.theme); } catch { /* storage blocked: boot falls back to the default */ }
}

// ---------- boot ----------
topRight.append(slots.feeds, slots.verdict, slots.net);
if (DEV) {
  const fx = await devFixture();
  ctx.settings = withDefaults(fx.settings);
  ctx.state = fx.state;
  ctx.keyInfo = ctx.state.key === 'none' ? null : { keyIdTail: 'demo', savedAt: fx.now - 864e5 };
} else {
  const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY];
  ctx.settings = withDefaults(stored);
  // a change still waiting from the old 24h raise lock is applied by withDefaults; save it so the queue is gone for good
  if (!DEV && stored?.pending && Object.keys(stored.pending).length) await chrome.storage.local.set({ [SETTINGS_KEY]: ctx.settings });
  ctx.keyInfo = await keyInfo().catch(() => null);
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !ch[SETTINGS_KEY]) return;
    const s = withDefaults(ch[SETTINGS_KEY].newValue);
    if (JSON.stringify(s) === JSON.stringify(ctx.settings)) return;
    const limitsChanged = JSON.stringify(s.limits) !== JSON.stringify(ctx.settings.limits);
    ctx.settings = s;
    applyPalette();
    notify('settings');
    if (limitsChanged) reload();
  });
  document.addEventListener('visibilitychange', () => ctx.send({ t: 'visible', visible: document.visibilityState === 'visible' }));
  setInterval(() => {
    const down = Date.now() - lastDash > 5000;
    if (down !== ctx.engineDown) { ctx.engineDown = down; notify('state'); }
  }, 1000);
  connect();
  if (!ctx.settings.onboarded && !/^#welcome(\/|$)/.test(location.hash)) history.replaceState(null, '', '#welcome');
}
// Stop and break countdowns tick between engine messages (pages redraw only when the shown second changes).
setInterval(() => (ctx.state?.stop || ctx.state?.brk) && notify('state'), 1000);
applyPalette();
ctx.data = { fills: [], resolutions: [], results: [], events: [], tags: [], bets: [] };
await reload();
addEventListener('hashchange', route);
await route();
