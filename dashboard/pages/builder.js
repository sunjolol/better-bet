// Market lab · Strategy builder (#lab, the default view; v2 build plan §1, §2.7, §3.6; specs.md §7). Rules on the left, the
// tested result on the right. A test runs on the oldest two thirds of past BTC windows (engine/backtest.js), next to
// 200 random replays at the same prices; the newest third is held back for one check per rule version.
// Saved rules, the versions tested per dataset and the held-back checks live in chrome.storage.local 'lab', never in
// settings (settings.value drives live alerts). The full test takes about 70–150 ms, so it runs on the main thread.
import { h, card, icon, segmented, toggle, chip, toneOf } from '../ui.js';
import { s, fit } from '../charts.js';
import { unpack, splitHeld, matchCounts, runRule, summary, luckCheck, barToBeat, ruleHash, luckTier } from '../../engine/backtest.js';
import { withDefaults } from '../../lib/settings.js';
import { DEV } from '../data.js';
import { asFile } from '../../engine/history.js';
import { getAll } from '../../engine/db.js';

const { money, cents, pct, num, date, clock } = globalThis.fmt;
const LAB_KEY = 'lab';
const FEES = [[0.11, 'Web Tier 1: up to 2.75¢ a share', 'Web Tier 1'], [0.1, 'Web Tier 2: up to 2.5¢ a share', 'Web Tier 2'],
  [0.09, 'Web Tier 3: up to 2.25¢ a share', 'Web Tier 3'], [0.0695, 'Web Tier 4 or API: up to 1.74¢ a share', 'Web Tier 4 or API']];
const SIDES = [['dog', 'the underdog'], ['fav', 'the favorite'], ['up', 'Up'], ['down', 'Down']];
const TOP = { '15m': 14, '5m': 4 }; // most minutes left at a history snapshot
const COND = {
  minLeft: { label: 'Time left', tip: 'Time left\nMinutes left in the window when the rule checks. History is sampled once a minute.', def: (hz) => (hz === '5m' ? [2, 4] : [10, 14]) },
  maxGap: { label: 'BTC distance', tip: 'BTC vs the price to beat\nHow far BTC is from the price to beat, in dollars, at that minute.', def: () => 100 },
  minFav: { label: 'Favorite', tip: 'Favorite\'s chance\nThe higher of the two sides\' prices, read as a chance.', def: () => 0.7 },
  price: { label: 'Price you pay', tip: 'Price you pay\nThe ask of the side you buy, before the fee.', def: () => [0.18, 0.3] },
};
const LUCK_TIP = 'Luck check\nEach bar counts random replays with that result. A replay moves every trade to a random window at the same price and minute.'; // approved wording
const c1 = (x) => cents(x, { sign: true, dp: 1 });
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
const url = (p) => globalThis.chrome?.runtime?.getURL?.(p) ?? p; // ?dev pages are served outside the extension

// ---------- state (survives page switches) ----------
const B = { ctx: null, rule: null, src: 'value', base: null, run: null, saved: [], versions: {}, checks: {}, adding: false, naming: false, deleting: false };
let file = null; // data/lab-windows.json, parsed once
const sets = {}; // hz → { tune, held, ds }
let els = null;

const blankRule = (hz, theta) => ({ hz, when: {}, buy: { side: 'dog', shares: 10 },
  exits: { bidAtLeast: { on: false, px: 0.55 }, bidAtMost: { on: false, px: 0.1 }, minLeft: { on: false, min: 2 } }, theta });
// Live Value alerts fire with more than N minutes left; here the range includes both ends, so that is N + 1 and up.
// History has no minute with more than TOP left, so the highest settings (4 on 5m, 14 on 15m) test that last minute.
function valueRule(settings, hz, theta) {
  const V = withDefaults(settings).value[hz];
  return { ...blankRule(hz, theta), when: { minLeft: [Math.min(V.minMins + 1, TOP[hz]), TOP[hz]], maxGap: V.maxGap, minFav: V.minOdds / 100 } };
}
// A stored rule back into a complete one: unknown or broken parts are dropped (runRule throws on unknown conditions).
function clean(r, theta = 0.11) {
  const hz = r?.hz === '5m' ? '5m' : '15m', out = blankRule(hz, FEES.some(([t]) => t === r?.theta) ? r.theta : theta);
  const fin = Number.isFinite, pair = (x) => Array.isArray(x) && x.length === 2 && x.every(fin);
  const ok = { minLeft: pair, maxGap: fin, minFav: fin, price: pair };
  for (const [k, v] of Object.entries(r?.when ?? {})) if (Object.hasOwn(ok, k) && ok[k](v)) out.when[k] = Array.isArray(v) ? [...v] : v;
  if (SIDES.some(([v]) => v === r?.buy?.side)) out.buy.side = r.buy.side;
  if (Number.isInteger(r?.buy?.shares) && r.buy.shares > 0) out.buy.shares = r.buy.shares;
  for (const [k, f] of [['bidAtLeast', 'px'], ['bidAtMost', 'px'], ['minLeft', 'min']]) {
    const x = r?.exits?.[k];
    if (fin(x?.[f])) out.exits[k] = { on: !!x.on, [f]: x[f] };
  }
  return out;
}

// ---------- storage ----------
let mem = {}; // ?dev: no extension storage
async function loadLab() {
  const lab = DEV ? mem : await chrome.storage.local.get(LAB_KEY).then((r) => r[LAB_KEY] ?? {}, () => ({}));
  B.saved = Array.isArray(lab.rules) ? lab.rules.filter((r) => typeof r?.name === 'string') : [];
  // broken entries (a hand edit, corruption) are dropped: a string would count its letters as versions
  const entries = (o) => Object.entries(o && typeof o === 'object' ? o : {});
  B.versions = Object.fromEntries(entries(lab.versions).filter(([, v]) => Array.isArray(v) && v.every((x) => typeof x === 'string')));
  B.checks = Object.fromEntries(entries(lab.checks).filter(([, c]) => Number.isFinite(c?.at) && Number.isFinite(c?.n) && (c.n === 0 || Number.isFinite(c.per))));
  return lab;
}
// shortcut: read-modify-write without a lock; two dashboard tabs saving in the same instant can drop one change
async function saveLab(patch) {
  const lab = { ...(await loadLab()), ...patch };
  if (DEV) mem = lab; else await chrome.storage.local.set({ [LAB_KEY]: lab });
  await loadLab();
}

async function dataOf(hz) {
  // the bundled 60 days plus every window the extension has watched since (engine/history.js)
  file ??= asFile(await fetch(url('data/lab-windows.json')).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }), DEV ? [] : await getAll('history').catch(() => []));
  return (sets[hz] ??= { ...splitHeld(unpack(file, hz).windows), ds: `${file.generated}|${hz}` });
}
const versionsOf = (hz) => (sets[hz] ? B.versions[sets[hz].ds] ?? [] : []);
const checksOn = (ds) => Object.keys(B.checks).filter((k) => k.startsWith(`${ds}|`)).length;

// ---------- page-local styles (house pattern; prefixed bld-) ----------
const CSS = `
#root > .bld { grid-column: span 5; }
#root > .bld-res { grid-column: span 7; align-self: stretch; }
@media (max-width: 1099px) { #root > .bld, #root > .bld-res { grid-column: 1 / -1; } }
.bld .bld-grp { margin-top: 18px; }
.bld .bld-grp > .micro { display: block; margin-bottom: 8px; }
.bld-cond { display: grid; grid-template-columns: 120px minmax(0, 1fr) 96px 28px; align-items: center; height: 48px; padding: 0 8px 0 14px; border-radius: 14px; background: var(--bg-2); }
.bld-cond + .bld-cond { margin-top: 8px; }
.bld-body { container-type: inline-size; }
/* a narrow Rules card (about 1100–1500 px windows): the controls get their own line under the label and the count */
@container (max-width: 529px) {
  .bld-cond { grid-template-columns: minmax(0, 1fr) auto 28px; row-gap: 6px; height: auto; padding: 8px 8px 8px 14px; }
  .bld-cond .ctl { grid-row: 2; grid-column: 1 / -1; }
}
.bld-cond .lbl { justify-self: start; font-size: 14px; font-weight: var(--fw-medium); color: var(--text-1); text-decoration: underline dotted var(--text-3); text-underline-offset: 3px; }
.bld-cond .ctl { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--text-3); font-size: 13px; white-space: nowrap; }
.bld-cond .lw { width: 52px; flex: none; }
.bld-cond .cnt { justify-self: end; font-size: 12px; color: var(--text-3); white-space: nowrap; }
.bld-x { all: unset; box-sizing: border-box; width: 28px; height: 28px; display: grid; place-items: center; border-radius: 8px; color: var(--text-3); cursor: pointer; }
.bld-x:hover { color: var(--text-1); background: var(--bg-3); }
.bld-x:focus-visible { outline: 2px solid var(--focus-color); outline-offset: 1px; }
.bld-inp { box-sizing: border-box; width: 56px; height: 34px; padding: 0 4px; border: 1px solid var(--line-strong); border-radius: 12px; text-align: center;
  font: 500 14px var(--font-sans); color: var(--text-1); background: var(--bg-3); }
.bld-inp.w { width: 72px; }
.bld-inp.err { border-color: var(--warn); box-shadow: inset 0 0 0 1px var(--warn); }
.bld-name { width: 190px; padding: 0 12px; text-align: left; }
.bld-line { display: flex; align-items: center; gap: 8px; color: var(--text-2); font-size: 14px; }
.bld-cap { margin: 8px 0 0; font-size: 12px; color: var(--text-3); }
.bld-add { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.bld-exit { display: flex; align-items: center; gap: 10px; height: 40px; color: var(--text-2); font-size: 14px; }
.bld-exit .switch-state { display: none; } /* the switch alone, as approved; role="switch" and aria-checked carry the state */
.bld-exit .el { width: 130px; flex: none; }
.bld-foot { margin-top: 22px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.bld-vers, .bld-ask { font-size: 13px; color: var(--text-3); }
.bld-rbody { flex: 1 1 auto; display: flex; flex-direction: column; min-height: 0; }
.bld-rb { margin: 0; max-width: 900px; font-size: 15px; line-height: 23px; color: var(--text-1); }
.bld-stale { margin: 6px 0 0; font-size: 13px; color: var(--warn); }
.bld-hero3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 26px; margin-top: 22px; }
.bld-hero3 .kpi-value { margin-top: 10px; }
.bld-hero3 .kpi-sub { white-space: normal; } /* "won 26%, break-even 28%" must not be cut off on narrower windows */
.bld-luck { margin-top: 26px; }
.bld-luck .stmt { margin: 0; font-size: 15px; color: var(--text-1); }
.bld-luck .stmt b { font-weight: var(--fw-semibold); }
.bld-hist { margin-top: 12px; }
.bld-eq { flex: 1 1 auto; min-height: 220px; margin-top: 28px; }
.bld-eq > svg { position: absolute; inset: 0; }
.chart .bld-bin { fill: var(--text-3); opacity: 0.55; }
.chart .bld-zero { stroke: var(--text-1); stroke-width: 1.5; }
.chart .bld-bar { stroke: var(--text-2); stroke-width: 1.5; stroke-dasharray: 3 3; }
.chart .bld-hit { stroke: transparent; stroke-width: 10; }
.chart .bld-mark { fill: var(--text-1); }
.chart .bld-mark-t { font-weight: 600; fill: var(--text-1); }
.chart .bld-well { fill: var(--bg-3); fill-opacity: 0.6; }
.chart .bld-well-t { fill: var(--text-2); font-size: 13px; }
.chart .line-net.bld-held { stroke-dasharray: 4 3; }
.bld-res .bld-foot { margin-top: 8px; }
.bld-note { font-size: 12.5px; color: var(--text-3); }
.bld-empty { margin: 0; font-size: 14px; color: var(--text-2); }
.bld-page-note { margin-top: 0; }

:root[data-theme="frost"] .bld-cond { background: var(--fr-well); box-shadow: var(--fr-press-xs); }
:root[data-theme="frost"] .bld-inp { border: 0; background: var(--bg-4); box-shadow: var(--fr-press-xs); }
:root[data-theme="frost"] .bld-inp.err { box-shadow: var(--fr-press-xs), inset 0 0 0 1.5px var(--warn); }
:root[data-theme="frost"] .bld-x:hover { background: var(--fr-well); }
:root[data-theme="frost"] .chart .bld-bin { fill: #9fadc6; opacity: 1; }
:root[data-theme="frost"] .card .chart-box.bld-hist { margin: 12px 0 0; }
:root[data-theme="frost"] .card .chart-box.bld-hist::before { display: none; }
:root[data-theme="frost"] .card .chart-box.bld-eq { margin: 28px 14px 6px; }

:root[data-theme="instrument"] .bld-cond { background: rgba(255, 255, 255, 0.035); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06); border-radius: 10px; }
:root[data-theme="instrument"] .bld-inp { border: 0; border-radius: 8px; background: var(--i-well); box-shadow: var(--i-well-shadow);
  color: var(--i-amber-hot); font: 600 16px var(--font-cond); }
:root[data-theme="instrument"] .bld-inp.err { box-shadow: var(--i-well-shadow), inset 0 0 0 1px var(--warn); }
:root[data-theme="instrument"] .bld-name { color: var(--text-1); font: 500 14px var(--font-sans); }
:root[data-theme="instrument"] .bld-hero3 .kpi-value { font-size: 42px; }
:root[data-theme="instrument"] .card-head .bld-vers, :root[data-theme="instrument"] .bld-ask { color: var(--i-ink-2); }
:root[data-theme="instrument"] .bld-page-note { color: var(--i-ink-3); } /* on the light chassis, not the dark screen */
:root[data-theme="instrument"] .bld > .card-head .btn.ghost { color: #c9d1de; background: var(--i-key);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -2px 0 rgba(0, 0, 0, 0.38), 0 0 0 1px rgba(0, 0, 0, 0.55), 0 2px 4px rgba(0, 0, 0, 0.4); }
`;
let sheet = null;
function adoptCss() {
  if (sheet) return;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

// ---------- controls ----------
const sel = (opts, cur, onPick, label) => h('select', { class: 'sel', 'aria-label': label, onchange: (e) => onPick(e.target.value) },
  ...opts.map(([v, t]) => h('option', { value: String(v), selected: String(v) === String(cur) }, t)));
// A number box that accepts "$100", "70%" or "18¢"; kind: 'n' whole number, 'usd' dollars, 'pct' and 'c' stored as 0–1.
// A value out of [lo, hi] is not applied: the box is marked and its tip says what fits.
function box(value, kind, [lo, hi], onSet, label, wide = false) {
  const show = (v) => (kind === 'usd' ? `$${v}` : kind === 'pct' ? `${Math.round(v * 100)}%` : kind === 'c' ? `${Math.round(v * 100)}¢` : String(v));
  const unit = kind === 'usd' ? 'dollars' : kind === 'pct' ? 'percent' : kind === 'c' ? 'cents' : null;
  const el = h('input', { class: ['bld-inp num', wide && 'w'], type: 'text', inputmode: 'decimal', value: show(value), 'aria-label': label });
  el.addEventListener('change', () => {
    const raw = Number(el.value.replace(/[$¢%,\s]/g, '')), ok = el.value.trim() !== '' && raw >= lo && raw <= hi && (kind === 'usd' || Number.isInteger(raw));
    el.classList.toggle('err', !ok);
    el.toggleAttribute('aria-invalid', !ok);
    if (!ok) { el.dataset.tip = `Not used\nEnter a ${kind === 'usd' ? 'number' : 'whole number'} from ${lo} to ${hi}${unit ? ` ${unit}` : ''}.`; return; }
    delete el.dataset.tip;
    const v = kind === 'pct' || kind === 'c' ? raw / 100 : raw;
    el.value = show(v);
    onSet(v);
    changed();
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.dispatchEvent(new Event('change')); });
  return el;
}
const ghost = (label, onClick, extra = {}) => h('button', { class: 'btn ghost sm', type: 'button', onclick: onClick, ...extra }, label);

// ---------- mount ----------
export async function mountBuilder(root, ctx) {
  adoptCss();
  B.ctx = ctx;
  els = { acts: h('div', { style: 'display:contents' }), rules: h('div', { class: 'bld-body' }), resActs: h('div', { style: 'display:contents' }), res: h('div', { class: 'bld-rbody' }), note: h('p', { class: 'card-note full bld-page-note' }), cnt: [] };
  root.append(
    card({ title: 'Rules', span: 5, cls: 'bld', actions: els.acts, body: els.rules }),
    card({ title: 'Result', span: 7, cls: 'stretch bld-res', actions: els.resActs, body: els.res }),
    els.note);
  const lab = await loadLab();
  if (!B.rule && lab.current) { // the last tested rule comes back as it was, so it counts as edited from its start
    B.rule = clean(lab.current);
    if (typeof lab.src === 'string') B.src = lab.src;
  } else if (!B.rule) {
    B.rule = valueRule(ctx.settings, '15m', FEES[0][0]);
    B.base = JSON.stringify(B.rule);
  }
  drawActs();
  drawRules();
  els.res.replaceChildren(h('p', { class: 'bld-empty' }, 'Loading past windows…'));
  try { await dataOf(B.rule.hz); } catch {
    // same words as Base rates; a status code means nothing to a stranger
    els.res.replaceChildren(h('p', { class: 'bld-empty' }, 'Could not read data/lab-windows.json.'));
    return;
  }
  drawRules();
  const f = file['15m'], last = Math.max(...['15m', '5m'].filter((hz) => file[hz]).map((hz) => file[hz].w.at(-1)[0]));
  els.note.textContent = `Past windows from ${date(f.w[0][0] * 1000)} to ${date(last * 1000)}. The 5m data has only 1 of every 3 windows. Prices are sampled once a minute, so quick moves are missed, and every order is assumed filled at the price shown.`;
  // a version already counted is shown again at once; a new one waits for Run test, so opening the page never counts one
  if (!B.run && versionsOf(B.rule.hz).includes(ruleHash(B.rule))) await run(false);
  else drawResult();
}

// ---------- Rules card ----------
function drawActs() {
  if (B.naming) {
    const name = h('input', { class: 'bld-inp bld-name', type: 'text', maxlength: 40, 'aria-label': 'Rule name', placeholder: 'Rule name',
      value: B.src.startsWith('saved:') ? B.src.slice(6) : `Rule ${B.saved.length + 1}` });
    const done = (at) => { B.naming = false; drawActs(); els.acts.querySelector(at)?.focus(); };
    const save = async () => {
      const n = name.value.trim() || `Rule ${B.saved.length + 1}`;
      await saveLab({ rules: [...B.saved.filter((r) => r.name !== n), { name: n, rule: structuredClone(B.rule), at: Date.now() }] });
      B.src = `saved:${n}`;
      B.base = JSON.stringify(B.rule);
      done('select');
    };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') done('button'); });
    els.acts.replaceChildren(name, h('button', { class: 'btn primary sm', type: 'button', onclick: save }, 'Save'), ghost('Cancel', () => done('button')));
    name.focus();
    name.select();
    return;
  }
  if (B.deleting) {
    const n = B.src.slice(6), done = () => { B.deleting = false; drawActs(); els.del.focus(); };
    const yes = async () => {
      await saveLab({ rules: B.saved.filter((r) => r.name !== n) });
      B.deleting = false;
      startFrom('value'); // the editor never shows a start that no longer exists
      drawActs();
      els.pick.focus();
    };
    const no = ghost('No', done);
    no.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(); });
    els.acts.replaceChildren(h('span', { class: 'bld-ask' }, `Delete “${n}”?`), h('button', { class: 'btn primary sm', type: 'button', onclick: yes }, 'Yes'), no);
    no.focus();
    return;
  }
  const opts = [['value', 'Start from: My Value rule'], ...B.saved.map((r) => [`saved:${r.name}`, `Start from: ${r.name}`]), ['blank', 'Start from: a blank rule']];
  // After an edit a hidden copy of the start's label is selected, so picking that same start again still fires change.
  els.pick = sel(opts, B.src, startFrom, 'Start from');
  els.pick.prepend(h('option', { value: '', hidden: true, disabled: true }));
  els.del = ghost('Delete', () => { B.deleting = true; drawActs(); }, { 'data-tip': 'Delete\nRemoves this saved rule from this browser.' });
  els.acts.replaceChildren(els.pick, els.del, ghost('Save', () => { B.naming = true; drawActs(); }, { 'data-tip': 'Save\nKeeps these rules under a name in this browser. Live Value alerts do not change.' }));
  syncPick();
}
function syncPick() {
  const p = els.pick, o = [...p.options].find((x) => x.value && x.value === B.src);
  p.options[0].textContent = (o ?? p.options[1]).textContent;
  p.value = o && JSON.stringify(B.rule) === B.base ? B.src : '';
  els.del.hidden = !B.src.startsWith('saved:') || !o; // only while a saved rule is the start
}

function startFrom(v) {
  if (!v) return;
  const { hz, theta } = B.rule, saved = v.startsWith('saved:') && B.saved.find((r) => r.name === v.slice(6));
  B.src = v;
  B.rule = saved ? clean(saved.rule, theta) : v === 'value' ? valueRule(B.ctx.settings, hz, theta) : blankRule(hz, theta);
  B.base = JSON.stringify(B.rule);
  B.adding = false;
  drawRules();
  if (saved && saved.rule?.hz !== hz) dataOf(B.rule.hz).then(() => drawRules(), () => {});
}

// focus: a selector in the Rules card to focus after the redraw, so a keyboard user keeps their place
function drawRules(focus) {
  const had = els.rules.contains(document.activeElement);
  const r = B.rule, top = TOP[r.hz], d = sets[r.hz];
  els.cnt = [];
  const row = (k) => {
    const c = COND[k], w = r.when;
    const ctl = {
      minLeft: () => ['between', box(w.minLeft[0], 'n', [1, top], (v) => { w.minLeft[0] = v; }, 'Time left, fewest minutes'), 'and', box(w.minLeft[1], 'n', [1, top], (v) => { w.minLeft[1] = v; }, 'Time left, most minutes'), 'min'],
      maxGap: () => ['within', box(w.maxGap, 'usd', [0, 5000], (v) => { w.maxGap = v; }, 'BTC distance in dollars', true), 'of the price to beat'],
      minFav: () => ['at least', box(w.minFav, 'pct', [50, 99], (v) => { w.minFav = v; }, 'Favorite\'s chance, at least')],
      price: () => [null, box(w.price[0], 'c', [1, 99], (v) => { w.price[0] = v; }, 'Lowest price you pay'), 'to', box(w.price[1], 'c', [1, 99], (v) => { w.price[1] = v; }, 'Highest price you pay')],
    }[k]();
    const cnt = h('span', { class: 'cnt num', 'data-tip': 'Windows left\nPast windows still matching after this condition.' }, '');
    els.cnt.push(cnt);
    return h('div', { class: 'bld-cond', 'data-k': k },
      h('span', { class: 'lbl', 'data-tip': c.tip }, c.label),
      h('span', { class: 'ctl' }, h('span', { class: 'lw' }, ctl[0]), ...ctl.slice(1)),
      cnt,
      h('button', { class: 'bld-x', type: 'button', 'aria-label': `Remove ${c.label}`, onclick: () => { delete r.when[k]; drawRules('.bld-add button'); } }, icon('close', { size: 14 })));
  };
  const missing = Object.keys(COND).filter((k) => !(k in r.when));
  const add = !missing.length ? null : B.adding
    ? h('div', { class: 'bld-add' }, ...missing.map((k) => ghost(`+ ${COND[k].label}`, () => { r.when[k] = COND[k].def(r.hz); B.adding = false; drawRules(`.bld-cond[data-k="${k}"] input`); })), ghost('Cancel', () => { B.adding = false; drawRules('.bld-add button'); }))
    : h('div', { class: 'bld-add' }, ghost('+ Add condition', () => { B.adding = true; drawRules('.bld-add button'); }));
  const ex = r.exits;
  const exit = (k, label, ctl, tip) => h('div', { class: 'bld-exit', 'data-tip': tip },
    toggle({ label: `Sell when: ${label}`, hideLabel: true, checked: ex[k].on, onChange: (on) => { ex[k].on = on; changed(); } }),
    h('span', { class: 'el' }, label), ...ctl);
  const vers = h('span', { class: 'bld-vers has-tip', 'data-tip': 'Versions tested\nEach version you test gives luck another chance to look good, so the bar to beat rises with every one.' });
  els.vers = vers;
  els.runBtn = h('button', { class: 'btn primary', type: 'button', disabled: !d, onclick: () => run(true) }, 'Run test');
  els.rules.replaceChildren(
    segmented({ label: 'Market', value: r.hz, onChange: switchHz, options: [{ value: '15m', label: 'BTC 15m' },
      { value: '5m', label: 'BTC 5m · small sample', tip: 'BTC 5m\nOnly 1 of every 3 past 5m windows is in the data.' }] }),
    h('div', { class: 'bld-grp' }, h('span', { class: 'micro' }, 'Enter when all are true'),
      ...Object.keys(r.when).map(row),
      !Object.keys(r.when).length && h('p', { class: 'bld-cap' }, 'No conditions: every window buys at its first minute with prices.'),
      add),
    h('div', { class: 'bld-grp' }, h('span', { class: 'micro' }, 'Buy'),
      h('div', { class: 'bld-line' }, sel(SIDES, r.buy.side, (v) => { r.buy.side = v; changed(); }, 'Side to buy'), 'at the ask ·',
        box(r.buy.shares, 'n', [1, 10000], (v) => { r.buy.shares = v; }, 'Shares'), 'shares'),
      h('p', { class: 'bld-cap' }, 'Once per window, at the first minute everything is true.')),
    h('div', { class: 'bld-grp' }, h('span', { class: 'micro' }, 'Sell: first that happens'),
      exit('bidAtLeast', 'Bid reaches', [box(ex.bidAtLeast.px, 'c', [1, 99], (v) => { ex.bidAtLeast.px = v; }, 'Sell when the bid reaches')],
        'Sell at target\nSells at this price once the bid reaches it, paying the fee again. Quick spikes inside a minute are missed.'),
      exit('bidAtMost', 'Bid falls to', [box(ex.bidAtMost.px, 'c', [1, 99], (v) => { ex.bidAtMost.px = v; }, 'Sell when the bid falls to')],
        'Sell to stop a loss\nSells at the bid once it falls to this price or lower, paying the fee again.'),
      exit('minLeft', 'Time left', [box(ex.minLeft.min, 'n', [1, top], (v) => { ex.minLeft.min = v; }, 'Sell with this many minutes left'), 'min'],
        'Sell with time left\nSells at the bid once this many minutes or fewer are left, paying the fee again.'),
      h('p', { class: 'bld-cap' }, 'Otherwise held to the close: $1 or $0 a share, no fee.')),
    h('div', { class: 'bld-grp' }, h('span', { class: 'micro' }, 'Fee'),
      sel(FEES, r.theta, (v) => { r.theta = Number(v); changed(); }, 'Fee')),
    h('div', { class: 'bld-foot' }, els.runBtn, vers));
  changed();
  if (focus && (had || document.activeElement === document.body)) els.rules.querySelector(focus)?.focus();
}

function switchHz(hz) {
  const r = B.rule, top = TOP[hz], at = '.seg [aria-pressed="true"]';
  r.hz = hz;
  if (r.when.minLeft) r.when.minLeft = r.when.minLeft.map((m) => Math.min(m, top));
  r.exits.minLeft.min = Math.min(r.exits.minLeft.min, top);
  drawRules(at);
  dataOf(hz).then(() => drawRules(at), () => {});
}

// After any edit: the windows still matching per condition, the version count, and whether the result shown is stale.
function changed() {
  const r = B.rule, d = sets[r.hz];
  if (d) {
    const c = matchCounts(d.tune, r);
    els.cnt.forEach((el, i) => { el.textContent = plural(c[i + 1], 'window'); });
  }
  const n = versionsOf(r.hz).length;
  els.vers.textContent = `${plural(n, 'version')} tested on this data`;
  const stale = B.run && (ruleHash(r) !== B.run.hash || r.buy.shares !== B.run.rule.buy.shares);
  if (els.stale) els.stale.hidden = !stale;
  if (els.pick) syncPick();
}

// ---------- run and check ----------
async function run(count) {
  const rule = structuredClone(B.rule), hash = ruleHash(rule);
  els.runBtn.disabled = true;
  els.runBtn.textContent = 'Running…';
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); // paint "Running…" first
  try {
    const d = await dataOf(rule.hz), vs = B.versions[d.ds] ?? [], res = runRule(d.tune, rule);
    // a version with no trades gives luck nothing to work with, so it does not raise the bar
    await saveLab({ current: rule, src: B.src, ...(count && res.trades.length && !vs.includes(hash) && { versions: { ...B.versions, [d.ds]: [...vs, hash] } }) });
    const N = Math.max(1, versionsOf(rule.hz).length), luck = luckCheck(d.tune, rule, res);
    B.run = { rule, hash, d, N, trades: res.trades, sum: summary(res, rule.buy.shares), luck, bar: luck && barToBeat(luck.nulls, N), heldN: matchCounts(d.held, rule).at(-1) };
  } finally {
    els.runBtn.disabled = false;
    els.runBtn.textContent = 'Run test';
  }
  drawResult();
  changed();
}

async function checkHeld() {
  const R = B.run, key = `${R.d.ds}|${R.hash}`;
  await loadLab();
  if (!B.checks[key]) {
    const sm = summary(runRule(R.d.held, R.rule), R.rule.buy.shares);
    await saveLab({ checks: { ...B.checks, [key]: { at: Date.now(), n: sm.n, per: sm.per, lo: sm.lo, hi: sm.hi, total: sm.total, won: sm.won, breakEven: sm.breakEven } } });
  }
  drawResult();
}

// ---------- Result card ----------
const sideWord = (side) => SIDES.find(([v]) => v === side)[1];
const andList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0]);
const orList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}` : xs[0]);
export function sentence(rule) {
  const w = rule.when, side = sideWord(rule.buy.side), parts = [], x = rule.exits;
  if (w.minLeft) parts.push(`with ${w.minLeft[0] === w.minLeft[1] ? w.minLeft[0] : `${w.minLeft[0]}–${w.minLeft[1]}`} min left`);
  if (w.maxGap != null) parts.push(`BTC within $${num(w.maxGap, Number.isInteger(w.maxGap) ? 0 : 2)} of the price to beat`);
  if (w.minFav != null) parts.push(`the favorite at ${pct(w.minFav)} or more`);
  if (w.price) parts.push(`${side} at ${Math.round(w.price[0] * 100)}–${cents(w.price[1], { dp: 0 })}`);
  const sells = [x.bidAtLeast.on && `the bid reaches ${cents(x.bidAtLeast.px, { dp: 0 })}`, x.bidAtMost.on && `the bid falls to ${cents(x.bidAtMost.px, { dp: 0 })}`,
    x.minLeft.on && `${x.minLeft.min} min ${x.minLeft.min === 1 ? 'is' : 'are'} left`].filter(Boolean);
  return `BTC ${rule.hz} · ${parts.length ? andList(parts) : 'in every window, at the first minute with prices'}: buy ${side} at the ask, ${plural(rule.buy.shares, 'share')}, `
    + `${sells.length ? `sell when ${orList(sells)}, else hold to the close` : 'hold to the close'}.`;
}

function drawResult() {
  const R = B.run, r = R?.rule ?? B.rule, d = R?.d ?? sets[r.hz], fee = FEES.find(([t]) => t === r.theta)?.[2] ?? `${r.theta} fee rate`;
  if (d) {
    els.resActs.replaceChildren(
      chip(`Tested on ${date(d.tune[0].start * 1000)} – ${date(d.tune.at(-1).start * 1000)}`, { tip: 'Test dates\nThe oldest two thirds of past windows. The newest third is held back until you check it.' }),
      h('span', { class: 'bld-vers' }, `${num(d.tune.length)} past windows · ${fee} fee`));
  }
  if (!R) return els.res.replaceChildren(h('p', { class: 'bld-empty' }, 'Press Run test to test these rules on past windows.'));
  const { sum, luck: L, N, heldN } = R, sh = R.rule.buy.shares, chk = B.checks[`${R.d.ds}|${R.hash}`] ?? null;
  els.stale = h('p', { class: 'bld-stale', hidden: true }, 'The rules have changed since this test. Press Run test to see their result.');
  const head = [h('p', { class: 'bld-rb' }, sentence(R.rule)), els.stale];
  if (!sum.n) return els.res.replaceChildren(...head, h('p', { class: 'bld-empty', style: 'margin-top:22px' }, 'No past window met every condition at the same minute, so there is nothing to test.'));
  const hero = (label, v, tone, sub, tip) => h('div', {}, h('h2', { class: 'micro has-tip', 'data-tip': tip }, label), h('div', { class: ['kpi-value num', tone] }, v), h('div', { class: 'kpi-sub num' }, sub));
  // plan §10 tiers (engine/backtest.js luckTier); a rule that lost money is never called anything else, however the
  // replays did (Base rates' words)
  const st = {
    lost: () => ['Lost money after fees: ', 'the whole likely range is below 0¢.'],
    noProfit: () => ['No profit after fees: ', `the average is ${c1(sum.per)} a share.`],
    none: () => ['No sign of an edge: ', 'at least half of 200 random replays at the same prices did as well.'],
    luck: () => ['Could be luck: ', `${L.beat} of 200 random replays did as well.`],
    beats: () => (chk ? [`Beats luck, even after ${plural(N, 'version')}. `, `On the held-back third it ${chk.per < 0 ? 'lost' : 'made'} ${cents(Math.abs(chk.per), { dp: 1 })} a share over ${plural(chk.n, 'trade')}.`]
      : [`Beats luck, even after ${plural(N, 'version')}: `, `now check the ${plural(heldN, 'held-back trade')} once.`]),
  }[luckTier(sum, L, R.bar)]();
  els.res.replaceChildren(...head,
    h('div', { class: 'bld-hero3' },
      hero('After fees, per share', c1(sum.per), toneOf(sum.per), sum.lo == null ? 'one trade: too few for a range' : `average likely ${c1(sum.lo)} to ${c1(sum.hi)}`,
        'After fees, per share\nAverage result of one share after buy and sell fees. The range is where the long-run average likely sits, 90% sure.'),
      hero(`Per trade, ${plural(sh, 'share')}`, money(sum.perTrade), toneOf(sum.perTrade), `${money(sum.total)} over ${plural(sum.n, 'trade')}`,
        `Per trade, ${plural(sh, 'share')}\nThe same result in dollars at the size in your rules.`),
      hero('Trades', num(sum.n), '', `${sum.perDay.toFixed(1)} a day · won ${pct(sum.won)}, break-even ${pct(sum.breakEven)}`,
        'Trades\nOne a window at most, at the first minute every condition held. Break-even is the share of trades that had to win to make money.')),
    h('div', { class: 'bld-luck' }, h('p', { class: 'stmt' }, h('b', {}, st[0]), st[1]), hist(R)),
    equity(R, chk),
    h('div', { class: 'bld-foot' }, h('span', { class: 'bld-note' }, 'Past windows only. A rule that beats luck here is worth rechecking on later windows.'), checkBtn(R, chk)));
  changed();
}

function checkBtn(R, chk) {
  if (!chk) {
    return h('button', { class: 'btn', type: 'button', onclick: checkHeld,
      'data-tip': 'Check held-back data\nRuns this version once on the newest third of windows. Each version gets one check, so check when you have stopped changing the rule.' }, 'Check held-back data');
  }
  // a disabled button gets no pointer events, so its tip sits on a wrapper
  return h('span', { 'data-tip': `Held-back check\nDone for this version on ${date(chk.at)} at ${clock(chk.at)}. ${plural(checksOn(R.d.ds), 'version')} checked on this data so far.` },
    h('button', { class: 'btn', type: 'button', disabled: true }, 'Held-back data checked'));
}

// Replays as a 40-bin histogram, with 0¢, the dashed bar to beat and this rule's marker.
function hist(R) {
  // luck.thin (trades with under 5 look-alike windows keep their own result) only makes luck harder to beat, and is
  // rare (2 of 130 sample rules, 1 trade each), so the approved two-sentence tip stays as it is
  const { nulls } = R.luck, per = R.sum.per, bar = R.bar, N = R.N, tip = LUCK_TIP;
  return fit(h('div', { class: 'chart-box bld-hist', style: 'height:92px' }), (w) => {
    const lo = Math.min(nulls[0], per, 0) - 0.004, hi = Math.max(nulls.at(-1), per, 0) + 0.004, X = (v) => 16 + ((v - lo) / (hi - lo)) * (w - 32);
    const bins = new Array(40).fill(0), bw = (w - 32) / 40;
    for (const v of nulls) bins[Math.min(39, Math.floor(((v - lo) / (hi - lo)) * 40))]++;
    const mx = Math.max(...bins), xb = X(bar), xp = X(per);
    const svg = s('svg', { class: 'chart', width: w, height: 92, role: 'img', 'data-tip': tip,
      'aria-label': `This rule ${c1(per)} a share; ${R.luck.beat} of 200 random replays did as well; bar to beat ${c1(bar)}` });
    bins.forEach((k, i) => k && svg.append(s('rect', { x: 16 + i * bw + 0.5, y: 70 - (k / mx) * 40, width: Math.max(1, bw - 1), height: (k / mx) * 40, rx: 1.5, class: 'bld-bin' })));
    svg.append(s('line', { x1: X(0), x2: X(0), y1: 50, y2: 72, class: 'bld-zero' }), s('text', { x: X(0), y: 86, class: 'ax', 'text-anchor': 'middle' }, '0¢'));
    const barTip = `Bar to beat\nAcross ${plural(N, 'tested version')}, luck alone gets this far only 1 time in 20. A real edge has to clear it.`;
    // keep the label inside the chart and off the rule's marker; 7px a character covers the widest theme font (Obsidian's mono).
    // Boxed in on both sides (the bar near an edge, the marker close), it shortens to "bar to beat"; the tip keeps N.
    let label, lw, okR, okL;
    for (label of [`bar to beat after ${plural(N, 'version')}`, 'bar to beat']) {
      lw = label.length * 7 + 6;
      okR = xb + lw <= w && !(xp > xb && xp - xb < lw);
      okL = xb - lw >= 0 && !(xp < xb && xb - xp < lw);
      if (okR || okL) break;
    }
    const left = !okR && (okL || xb + lw > w);
    svg.append(s('line', { x1: xb, x2: xb, y1: 18, y2: 72, class: 'bld-bar' }), s('line', { x1: xb, x2: xb, y1: 18, y2: 72, class: 'bld-hit', 'data-tip': barTip }),
      s('text', { x: left ? xb - 6 : xb + 6, y: 22, class: 'ax', 'text-anchor': left ? 'end' : 'start', 'data-tip': barTip }, label));
    // the rule's name sits a row above the bar's label; when they would stack, it leans away from the label
    const name = `this rule ${c1(per)}`, mw = name.length * 7, lx = left ? xb - 6 - lw : xb + 6;
    let anchor = xp < 60 ? 'start' : xp > w - 60 ? 'end' : 'middle';
    const lean = lx >= xp ? 'end' : 'start', room = lean === 'end' ? xp - mw >= 0 : xp + mw <= w;
    if (anchor === 'middle' && room && xp + mw / 2 > lx && xp - mw / 2 < lx + lw) anchor = lean;
    svg.append(s('rect', { x: xp - 1.5, y: 22, width: 3, height: 50, class: 'bld-mark' }),
      s('text', { x: anchor === 'end' ? xp + 1.5 : anchor === 'start' ? xp - 1.5 : xp, y: 12, class: 'ax bld-mark-t', 'text-anchor': anchor }, name));
    return svg;
  });
}

// Round grid step for a dollar range: 1, 2, 2.5 or 5 × 10^k, giving 3 to 5 lines.
const niceStep = (span) => { const raw = (span || 1) / 5, m = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((k) => k * m).find((x) => x >= raw); };

// Running total in dollars at the rule's size over the test trades, then the held-back third as a well: its trade count
// before the check, its own line and result after. The well takes the card's spare height, so redraw on height too.
function equity(R, chk) {
  const box = h('div', { class: 'chart-box bld-eq' });
  const sh = R.rule.buy.shares, pts = [0];
  for (const t of R.trades) pts.push(pts.at(-1) + t.r * sh);
  const held = chk ? [pts.at(-1)] : null;
  if (held) for (const t of runRule(R.d.held, R.rule).trades) held.push(held.at(-1) + t.r * sh);
  const draw = (w, H) => {
    const n = pts.length - 1, nAll = n + Math.max(1, R.heldN), all = held ? pts.concat(held) : pts;
    let lo = Infinity, hi = -Infinity;
    for (const v of all) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const pad = (hi - lo) * 0.08 || 1, top = hi + pad, bot = lo - pad, gl = 52, W = w - gl - 12;
    // test trades left of hx, held-back trades right of it; the well keeps room for its text when few trades are held back
    const hx = Math.min(gl + (n / nAll) * W, gl + W - 210), X = (i) => (i <= n ? gl + (i / (n || 1)) * (hx - gl) : hx + ((i - n) / (nAll - n)) * (gl + W - hx));
    const Y = (v) => 12 + ((top - v) / (top - bot)) * (H - 44), step = niceStep(top - bot);
    const svg = s('svg', { class: 'chart', width: w, height: H, role: 'img', 'aria-label': `Running total over ${plural(n, 'test trade')}: ${money(pts.at(-1))}` });
    for (let v = Math.ceil(bot / step) * step; v <= top; v += step) {
      svg.append(s('line', { x1: gl, x2: gl + W, y1: Y(v), y2: Y(v), class: Math.abs(v) < step / 1e6 ? 'zero' : 'gl' }),
        s('text', { x: gl - 8, y: Y(v), class: 'ax', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, money(Math.abs(v) < step / 1e6 ? 0 : v, { dp: step >= 1 ? 0 : 2 })));
    }
    const path = (vals, i0, cls) => s('path', { d: `M${vals.map((v, i) => `${X(i0 + i).toFixed(1)} ${Y(v).toFixed(1)}`).join('L')}`, class: cls });
    svg.append(path(pts, 0, 'line-net'));
    const cx = (hx + gl + W) / 2, my = (H - 20) / 2, t = (y, text, cls = 'ax') => s('text', { x: cx, y, class: cls, 'text-anchor': 'middle' }, text);
    svg.append(s('rect', { x: hx, y: 8, width: Math.max(0, gl + W - hx), height: H - 36, rx: 8, class: 'bld-well' }));
    if (held) {
      // the three lines go at the top of the well, or at its bottom when the held-back line runs through the top
      const ys = held.map(Y), y0 = ys.filter((y) => y < 76).length <= ys.filter((y) => y > H - 98).length ? 32 : H - 76;
      svg.append(path(held, n, 'line-net bld-held'),
        t(y0, chk.n ? `Held back: ${c1(chk.per)} a share` : 'Held back: no trades', 'ax bld-well-t'),
        t(y0 + 18, `${plural(chk.n, 'trade')}${chk.lo != null ? ` · likely ${c1(chk.lo)} to ${c1(chk.hi)}` : ''}`), t(y0 + 32, `Checked ${date(chk.at)}`));
    } else {
      svg.append(t(my - 2, `Held back: ${num(R.heldN)} newest trade${R.heldN === 1 ? '' : 's'}`, 'ax bld-well-t'),
        t(my + 18, 'Check them once, when you\'ve'), t(my + 32, 'stopped changing the rule.'));
    }
    const d = R.d;
    svg.append(s('text', { x: gl, y: H - 10, class: 'ax' }, date(d.tune[0].start * 1000)),
      s('text', { x: hx, y: H - 10, class: 'ax', 'text-anchor': 'middle' }, date(d.held[0]?.start * 1000)),
      s('text', { x: gl + W, y: H - 10, class: 'ax', 'text-anchor': 'end' }, date(d.held.at(-1)?.start * 1000)));
    return svg;
  };
  return fit(box, draw, { height: true });
}
