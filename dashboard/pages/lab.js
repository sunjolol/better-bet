// Market lab (#lab/base): the historical base rates from data/base-rates.json as a minutes-left × ask-price grid, plus a CELL card.
// #lab (or #lab/builder) is the Strategy builder (builder.js), the default view; a "Strategy builder | Base rates" switch
// in the page head picks the view.
// Every cell is shaded: hue = sign, depth = size (ui.js heat). How much to trust it is a separate signal (spec C2, T10):
// conf = n ≥ 100 and the 90% range clear of zero; unclear = n ≥ 100 but the range crosses zero (or too few wins or
// losses); thin = n < 100, faded with a dashed edge. Themes style the three as materials. Cells where the user has
// 5+ completed bets get a corner dot.
import { h, card, segmented, dayNoon, heat } from '../ui.js';
import { grid } from '../../engine/baserates.js';
import { get } from '../../engine/db.js';
import { mountBuilder } from './builder.js';

const { cents, pct, num, date } = globalThis.fmt;
const MIN_N = 100;
const MINE_N = 5;
const SCALE = { ev: 0.06, edge: 0.08 }; // dollars a share at full depth
const ROW_TIP = 'Minutes left\nTime left in the window at the buy, rounded down (3 = 3:00–3:59).';
const COL_TIP = 'Price paid\nThe ask (the lowest price a seller offered) at the buy, in 5¢ steps.';
const MODES = [
  { value: 'ev', label: 'Result a share', tip: 'Result a share\nAverage made or lost per share, after the fee, buying at that price and holding to the close.' },
  { value: 'edge', label: 'Win rate − price', tip: 'Win rate minus price\nHow often it won minus the price paid, before fees (won 60% at 55¢ = +5). Above 0: it won more often than the price implied.' },
  { value: 'n', label: 'Windows', tip: 'Windows\nHow many past windows each square comes from. Under 100 is too few to trust.' },
];
const TRUST = {
  conf: 'Clear: the whole likely range is on one side of 0.',
  unclear: 'Unclear: the likely range crosses 0, or too few wins or losses to tell.',
  thin: `Too few windows (under ${MIN_N}) to trust.`,
  flip: 'Unclear here: it won more often than the price suggests, but fees turn that into a loss (or the reverse).',
};

let rates = null, bets = [];
const view = { horizon: '15m', mode: 'ev', sel: null }; // survives page switches
let els = null;

const CSS = `
.lab-lead { margin-bottom: var(--sp-5); font-size: var(--fs-md); line-height: 22px; color: var(--text-2); }
.lab-lead b { color: var(--text-1); font-weight: var(--fw-semibold); }
.lab-lead b.loss { color: var(--loss); }
.lab-grid { display: grid; gap: 3px; font-size: var(--fs-sm); line-height: var(--lh-sm); }
.lab-grid .colh { font-size: var(--fs-tiny); line-height: var(--lh-tiny); color: var(--text-3); text-align: center; padding-bottom: var(--sp-1); }
.lab-grid .rowh { color: var(--text-3); text-align: right; padding-right: var(--sp-2); align-self: center; white-space: nowrap; }
.lab-grid .colh.on, .lab-grid .rowh.on { color: var(--text-1); font-weight: var(--fw-semibold); }
:where(.lab-cell) { all: unset; } /* zero specificity: the .heat shading in dashboard.css must win over the reset */
.lab-cell { box-sizing: border-box; position: relative; height: 36px; display: flex; align-items: center; justify-content: center; cursor: pointer;
  font-size: var(--fs-sm); font-weight: var(--fw-semibold); border-radius: var(--r-sm); border: 1px solid transparent; }
.lab-cell.conf { border-color: color-mix(in oklab, var(--heat-c, var(--line-strong)) 55%, var(--text-1)); }
.lab-cell.thin { border: 1px dashed var(--line-strong); color: var(--text-2); font-weight: var(--fw-regular); }
.lab-cell:hover { outline: 1px solid var(--text-2); outline-offset: 1px; z-index: 1; }
.lab-cell.sel { outline: 2px solid var(--heat-sel); outline-offset: 1px; z-index: 2; }
.lab-cell.mine::after { content: ""; position: absolute; top: 3px; right: 3px; width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: 0.85; }
.lab-cell.none { cursor: default; border: 0; background: none; }
.lab-cell.none:hover { outline: none; }
.lab-cell:focus-visible { outline: 2px solid var(--focus-color); outline-offset: 1px; } /* all: unset dropped the tokens' ring */
.lab-axis { display: flex; justify-content: space-between; margin-top: var(--sp-2); font-size: var(--fs-tiny); color: var(--text-3); }
.lab-legend { display: grid; grid-template-columns: minmax(220px, 300px) 1fr; gap: var(--sp-4) var(--sp-8); align-items: start; margin-top: var(--sp-5); }
.lab-scale .ttl { font-size: var(--fs-sm); color: var(--text-2); margin-bottom: var(--sp-2); }
.lab-scale .bar { height: 10px; border-radius: var(--r-pill); }
.lab-scale .ticks { display: flex; justify-content: space-between; margin-top: 4px; font-size: var(--fs-tiny); line-height: var(--lh-tiny); color: var(--text-3); }
.lab-keys { display: grid; grid-template-columns: repeat(2, minmax(0, max-content)); gap: var(--sp-2) var(--sp-6); font-size: var(--fs-sm); color: var(--text-2); }
.lab-keys > span { display: inline-flex; align-items: center; gap: var(--sp-2); }
.lab-keys .lab-cell { width: 34px; height: 20px; flex: none; font-size: var(--fs-tiny); cursor: default; }
.lab-keys .lab-cell:hover { outline: none; }
.lab-note { margin-top: var(--sp-4); font-size: var(--fs-body); color: var(--text-2); }
.lab-src { margin-top: var(--sp-1); font-size: var(--fs-sm); color: var(--text-3); }
.lab-actions { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; }
.lab-actions .lbl { color: var(--text-3); font-size: var(--fs-sm); }
.lab-c-title { font-size: var(--fs-md); line-height: var(--lh-md); font-weight: var(--fw-semibold); color: var(--text-1); }
.lab-c-sub { font-size: var(--fs-sm); color: var(--text-3); margin-top: 2px; }
.lab-hero { display: grid; grid-template-columns: 128px 1fr; align-items: center; gap: var(--sp-5); margin-top: var(--sp-5); }
.lab-dial { position: relative; width: 128px; height: 128px; }
.lab-dial svg { display: block; width: 100%; height: 100%; transform: rotate(-90deg); }
.lab-dial .trk { fill: none; stroke: var(--bg-3); stroke-width: 10; }
.lab-dial .arc { fill: none; stroke: var(--lab-arc, var(--text-1)); stroke-width: 10; stroke-linecap: round; }
.lab-dial .mid { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.lab-dial .v { font-size: var(--fs-lg); line-height: var(--lh-lg); font-weight: var(--fw-semibold); color: var(--text-1); }
.lab-dial .s { font-size: var(--fs-tiny); line-height: var(--lh-tiny); color: var(--text-3); text-transform: uppercase; letter-spacing: var(--ls-micro); }
.lab-res .v { font-size: var(--fs-kpi); line-height: var(--lh-kpi); font-weight: var(--fw-semibold); letter-spacing: -0.02em; margin-top: var(--sp-1); }
.lab-res .s { font-size: var(--fs-sm); color: var(--text-2); margin-top: 2px; }
.lab-sec { margin-top: var(--sp-6); }
.lab-row { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-3); }
.lab-row .v { font-size: var(--fs-body); color: var(--text-1); }
.lab-range { position: relative; height: 40px; margin-top: var(--sp-2); }
.lab-range .trk { position: absolute; left: 0; right: 0; top: 18px; height: 8px; background: var(--bg-3); border-radius: var(--r-pill); }
.lab-range .iv { position: absolute; top: 18px; height: 8px; }
.lab-range .iv.neg { background: var(--loss); } .lab-range .iv.pos { background: var(--gain); }
.lab-range .iv.l { border-radius: var(--r-pill) 0 0 var(--r-pill); } .lab-range .iv.r { border-radius: 0 var(--r-pill) var(--r-pill) 0; } .lab-range .iv.l.r { border-radius: var(--r-pill); }
.lab-range .zero { position: absolute; top: 12px; width: 2px; height: 20px; margin-left: -1px; background: var(--text-1); border-radius: 1px; }
.lab-range .avg { position: absolute; top: 0; transform: translateX(-50%); font-size: var(--fs-tiny); line-height: var(--lh-tiny); color: var(--text-1); white-space: nowrap; }
.lab-range .avg::after { content: ""; position: absolute; left: 50%; top: 13px; margin-left: -4px; border: 4px solid transparent; border-top-color: var(--text-1); }
.lab-range .ax { position: absolute; top: 30px; transform: translateX(-50%); font-size: var(--fs-tiny); line-height: var(--lh-tiny); color: var(--text-3); }
.lab-verdict { display: flex; align-items: flex-start; gap: var(--sp-2); margin-top: var(--sp-4); font-size: var(--fs-body); color: var(--text-1); }
.lab-verdict i { flex: none; width: 8px; height: 8px; margin-top: 5px; border-radius: 50%; background: var(--text-3); }
.lab-verdict.neg i { background: var(--loss); } .lab-verdict.pos i { background: var(--gain); }
.lab-touch { display: grid; grid-template-columns: 40px 1fr 40px; align-items: center; gap: var(--sp-2) var(--sp-3); margin-top: var(--sp-3); font-size: var(--fs-sm); }
.lab-touch .x { color: var(--text-2); }
.lab-touch .bar { height: 8px; background: var(--bg-3); border-radius: var(--r-pill); overflow: hidden; }
.lab-touch .bar i { display: block; height: 100%; border-radius: var(--r-pill); background: var(--lab-touch, var(--text-3)); }
.lab-touch .p { color: var(--text-1); text-align: right; }
.lab-foot { margin-top: var(--sp-4); font-size: var(--fs-sm); color: var(--text-3); }
`;
let sheet = null;
function adoptCss() {
  if (sheet) return;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

const bucket = (askLo) => `${num(askLo * 100)}–${cents(askLo + 0.05, { dp: 0 })}`; // "25–30¢"
const edgeOf = (c, askLo) => c.win - (askLo + 0.025);
const trustOf = (c) => (c.n < MIN_N ? 'thin' : !c.few && (c.hi < 0 || c.lo > 0) ? 'conf' : 'unclear');
const signed1 = (v) => cents(v, { sign: true, dp: 1 }).replace('¢', ''); // "−3.1": the unit is in the legend

let rootEl = null, shown = null, refocus = false;
export function mount(root, ctx) {
  adoptCss();
  rootEl = root;
  return show(ctx);
}

// The view from the route (#lab/base, else the builder), with the switch that changes the route.
function show(ctx) {
  const which = ctx.route.arg === 'base' ? 'base' : 'builder';
  if (which === shown && rootEl.childElementCount) return;
  shown = which;
  ctx.head.tools.replaceChildren(segmented({
    label: 'View', value: which, onChange: (v) => { refocus = true; ctx.go(v === 'base' ? '#lab/base' : '#lab'); },
    options: [{ value: 'builder', label: 'Strategy builder' }, { value: 'base', label: 'Base rates' }],
  }));
  if (refocus) ctx.head.tools.querySelector('[aria-pressed="true"]')?.focus(); // a keyboard user stays on the switch
  refocus = false;
  rootEl.replaceChildren();
  return which === 'builder' ? mountBuilder(rootEl, ctx) : mountBase(rootEl, ctx);
}

async function mountBase(root, ctx) {
  bets = ctx.data.bets;
  els = {
    lead: h('p', { class: 'lab-lead num' }),
    grid: h('div', { class: 'lab-grid', role: 'grid', 'aria-label': 'Past windows by minutes left and price paid' }),
    legend: h('div', { class: 'lab-legend' }),
    note: h('div', { class: 'lab-src num' }),
    cell: h('div', {}),
  };
  const tabs = h('div', { class: 'lab-actions' });
  root.append(
    card({
      title: 'Past windows: buy and hold', span: 8, actions: tabs, cls: 'lab-main',
      tip: 'Past BTC windows\nEach square: buy at that price (column) with that many minutes left (row), hold to the close. Click a square for details.',
      body: [
        els.lead,
        els.grid,
        els.legend,
        h('div', { class: 'lab-note' }, 'About 1 square in 20 looks good by luck alone. A clear green square is a lead to recheck on later windows.'),
        els.note,
      ],
    }),
    card({ title: 'This square', span: 4, body: els.cell, cls: 'lab-side', tip: 'This square\nThe square you clicked: how often it won, the result a share after fees, how sure that is, and how high the bid later went.' }),
  );
  try {
    // the engine's rates from the window history (engine/history.js baseRatesOf), else the shipped file (?dev: served outside the extension)
    rates ??= (await get('meta', 'baseRates').catch(() => null))?.v ?? await (await fetch(globalThis.chrome?.runtime?.getURL?.('data/base-rates.json') ?? 'data/base-rates.json')).json();
  } catch {
    els.grid.replaceChildren(h('div', { class: 'lab-note' }, 'Could not read data/base-rates.json.'));
    return;
  }
  const small = (hz) => rates[hz]?.windows < 2000; // the 5m history was short early on; the label goes once it is comparable
  tabs.append(
    segmented({
      options: ['15m', '5m'].filter((hz) => rates[hz]).map((hz) => ({ value: hz, label: `BTC ${hz}${small(hz) ? ' · small sample' : ''}` })),
      value: view.horizon,
      onChange: (v) => { view.horizon = v; view.sel = null; draw(); },
    }),
    h('span', { class: 'lbl' }, 'Show'),
    segmented({ options: MODES, value: view.mode, onChange: (v) => { view.mode = v; draw(); } }),
  );
  draw();
}

export function update(ctx, what) { // the route picks the view; otherwise only the corner dots (the user's own bets) change
  if (what === 'route') return show(ctx);
  if (what !== 'data') return;
  bets = ctx.data.bets;
  if (rates && els?.grid.isConnected) draw();
}

// The user's completed BTC bets of this horizon per cell, keyed like the grid and the panel's lookup (minutes left
// floored, at least 1; the ask paid in 5¢ buckets).
function mineOf(horizon) {
  const out = new Map();
  for (const b of bets) {
    if (b.pnl == null || b.entry == null || b.market?.asset !== 'btc' || b.market.horizon !== horizon) continue;
    const k = `${Math.max(1, Math.floor((b.market.end * 1000 - b.t0) / 60000))}|${(Math.floor(b.entry * 20 + 1e-9) * 5) / 100}`;
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

// The value a cell shows in the current mode, and its tone: {text, cls, t, deep}
function toneOf(c, askLo, maxN) {
  if (view.mode === 'n') {
    const t = Math.sqrt(c.n / maxN);
    return { text: num(c.n), cls: 'n', t: c.n < MIN_N ? t * 0.4 : t, deep: c.n >= MIN_N && t >= 0.55 };
  }
  const v = view.mode === 'ev' ? c.ev : edgeOf(c, askLo), tn = heat(v, SCALE[view.mode], 0.0005);
  return { text: signed1(v), ...tn, t: c.n < MIN_N ? tn.t * 0.4 : tn.t, deep: c.n >= MIN_N && tn.deep };
}

// "Clear" in the edge view only when the after-fee range agrees with the color shown (fees can flip a small edge).
function trustIn(c, askLo) {
  const k = trustOf(c);
  return k === 'conf' && view.mode === 'edge' && Math.sign(edgeOf(c, askLo)) !== Math.sign(c.ev) ? 'flip' : k;
}

function draw() {
  const g = grid(rates, view.horizon);
  const rows = [...g.rows].sort((a, b) => b - a), cols = [...g.cols].sort((a, b) => a - b);
  if (!rows.length) { els.grid.replaceChildren(h('div', { class: 'lab-note' }, 'No past windows for this length yet.')); els.cell.replaceChildren(); return; }
  if (!view.sel || !g.cell(view.sel.minLeft, view.sel.askLo)) view.sel = defaultSel(g, rows, cols);

  els.grid.style.gridTemplateColumns = `56px repeat(${cols.length}, minmax(0, 1fr))`;
  const mine = mineOf(view.horizon), colEls = new Map(), rowEls = new Map();
  const kids = [h('div', {}), ...cols.map((a) => { const e = h('div', { class: 'colh num', role: 'columnheader', 'data-tip': `${bucket(a)}\n${COL_TIP.split('\n')[1]}` }, cents(a, { dp: 0 })); colEls.set(a, e); return e; })];
  let maxN = 1;
  for (const ml of rows) for (const a of cols) maxN = Math.max(maxN, g.cell(ml, a)?.n ?? 0);
  let m = 0, k = 0, j = 0; // cells with n ≥ 100, of them losing on average, of them clearly positive
  for (const ml of rows) {
    const rh = h('div', { class: 'rowh num', role: 'rowheader', 'data-tip': `${ml} min left\n${ROW_TIP.split('\n')[1]}` }, `${ml} min`);
    rowEls.set(ml, rh);
    kids.push(rh);
    for (const a of cols) {
      const c = g.cell(ml, a);
      if (c?.n >= MIN_N) { m++; k += c.ev < 0; j += c.lo > 0 && !c.few; }
      kids.push(cellEl(g, c, ml, a, mine.get(`${ml}|${a}`) ?? 0, maxN));
    }
  }
  els.grid.replaceChildren(...kids);
  // hover crosshair: light the row and column labels of the square under the pointer (and the selected one)
  const light = (ml, a, on) => { rowEls.get(ml)?.classList.toggle('on', on); colEls.get(a)?.classList.toggle('on', on); };
  light(view.sel.minLeft, view.sel.askLo, true);
  els.grid.onpointerover = (e) => { const b = e.target.closest?.('.lab-cell[data-m]'); if (b) light(Number(b.dataset.m), Number(b.dataset.a), true); };
  els.grid.onpointerout = (e) => {
    const b = e.target.closest?.('.lab-cell[data-m]');
    if (b && !b.classList.contains('sel')) light(Number(b.dataset.m), Number(b.dataset.a), false);
    light(view.sel.minLeft, view.sel.askLo, true); // the selection's labels stay lit
  };

  els.lead.replaceChildren(...(m ? ['Buying and holding lost money after fees in ', h('b', { class: 'loss' }, num(k)), ' of ', h('b', {}, num(m)),
    ` squares with ${MIN_N}+ windows; `, h('b', {}, num(j)), ` ${j === 1 ? 'is' : 'are'} clearly positive`,
    j <= Math.ceil(m / 20) ? ' — about what luck alone would give.' : '.'] : []));
  els.legend.replaceChildren(...legend(maxN, [...mine.values()].some((v) => v >= MINE_N)));
  const r = rates[view.horizon];
  els.note.textContent = `${num(r.windows)} windows · ${date(dayNoon(r.from))} – ${date(dayNoon(r.to))} · after a ${pct(rates.theta, 0)} fee rate · price paid in 5¢ steps`;
  drawCell(g);
}

const style = (tn) => `--t:${tn.t.toFixed(3)}`;

function cellEl(g, c, minLeft, askLo, mine, maxN) {
  if (!c) return h('div', { class: 'lab-cell none', role: 'gridcell' });
  const sel = view.sel.minLeft === minLeft && view.sel.askLo === askLo, trust = trustIn(c, askLo), tn = toneOf(c, askLo, maxN);
  return h('button', {
    class: ['lab-cell heat num', tn.cls, tn.deep && 'deep', trust === 'flip' ? 'unclear' : trust, mine >= MINE_N && 'mine', sel && 'sel'], style: style(tn),
    role: 'gridcell', tabindex: sel ? '0' : '-1', 'aria-selected': String(sel), 'data-m': minLeft, 'data-a': askLo,
    'data-tip': `Buy ${bucket(askLo)} with ${minLeft} min left\n`
      + `${c.ev < 0 ? 'Lost' : 'Made'} ${cents(Math.abs(c.ev), { dp: 1 })} a share on average, after fees\n`
      + `Won ${pct(c.win)} of ${num(c.n)} windows · likely ${cents(c.lo, { sign: true, dp: 1 })} to ${cents(c.hi, { sign: true, dp: 1 })}\n`
      + `${TRUST[trust]}${mine ? ` You bet here ${mine}×.` : ''}`,
    'aria-label': `Buy ${bucket(askLo)} with ${minLeft} min left: ${cents(c.ev, { sign: true, dp: 1 })} a share, ${num(c.n)} windows${mine ? `, ${mine} of your bets` : ''}`,
    onclick: () => select(minLeft, askLo),
    onkeydown: (e) => move(e, g, minLeft, askLo),
  }, tn.text);
}

function select(minLeft, askLo, focus = false) {
  view.sel = { minLeft, askLo };
  draw();
  if (focus) els.grid.querySelector('.lab-cell.sel')?.focus();
}

// Arrow keys move the selection (roving tabindex), so the grid is one Tab stop; empty slots are skipped.
function move(e, g, minLeft, askLo) {
  const d = { ArrowUp: [1, 0], ArrowDown: [-1, 0], ArrowLeft: [0, -0.05], ArrowRight: [0, 0.05] }[e.key];
  if (!d) return;
  e.preventDefault();
  for (let m = minLeft + d[0], a = Math.round((askLo + d[1]) * 100) / 100; m >= 1 && m <= 60 && a >= 0 && a <= 0.95; m += d[0], a = Math.round((a + d[1]) * 100) / 100) {
    if (g.cell(m, a)) return select(m, a, true);
  }
}

function defaultSel(g, rows, cols) {
  // the user's habit (cheap side, mid-window) when it exists, else the busiest cell
  const pref = { minLeft: rows[Math.floor(rows.length / 2)], askLo: 0.25 };
  if (g.cell(pref.minLeft, pref.askLo)) return pref;
  let best = null;
  for (const m of rows) for (const a of cols) { const c = g.cell(m, a); if (c && (!best || c.n > best.n)) best = { n: c.n, minLeft: m, askLo: a }; }
  return best && { minLeft: best.minLeft, askLo: best.askLo };
}

function drawCell(g) {
  const { minLeft, askLo } = view.sel, c = g.cell(minLeft, askLo), trust = trustOf(c);
  const span = Math.max(0.08, Math.abs(c.lo), Math.abs(c.hi)) * 1.1;
  const pos = (v) => ((v + span) / (2 * span)) * 100, x = (v) => `${pos(v)}%`;
  const verdict = trust === 'thin' ? [`Too few windows to tell: fewer than ${MIN_N}.`, '']
    : c.hi < 0 && !c.few ? ['Lost money after fees: the whole likely range is below 0.', 'neg']
      : c.lo > 0 && !c.few ? ['A lead to recheck: the range is above 0, and 1 square in 20 looks this good by luck alone.', 'pos']
        : ['No clear edge: the likely range crosses 0, or too few wins or losses to tell.', ''];
  const touches = Object.entries(c.touchFloor || {}).map(([k, v]) => [Number(k), v]).filter(([k]) => k > askLo + 0.05 - 1e-9).sort((a, b) => a[0] - b[0]);
  const R = 52, C = 2 * Math.PI * R;
  // the interval split at 0: the part below is loss-colored, the part above gain-colored
  const ivs = [];
  if (c.lo < 0) ivs.push(h('div', { class: ['iv neg l', c.hi <= 0 && 'r'], style: `left:${x(c.lo)};width:${pos(Math.min(c.hi, 0)) - pos(c.lo)}%` }));
  if (c.hi > 0) ivs.push(h('div', { class: ['iv pos r', c.lo >= 0 && 'l'], style: `left:${x(Math.max(c.lo, 0))};width:${pos(c.hi) - pos(Math.max(c.lo, 0))}%` }));
  const tick = Math.round(span * 100 / 2) / 100; // a round axis tick each side of 0

  els.cell.replaceChildren(
    h('div', { class: 'lab-c-title num' }, `Buy ${bucket(askLo)} with ${minLeft} min left`),
    h('div', { class: 'lab-c-sub' }, `BTC ${view.horizon} · bought at the ask, held to the close`),
    h('div', { class: 'lab-hero' },
      h('div', { class: 'lab-dial', role: 'img', 'aria-label': `Won ${pct(c.win, 1)} of ${num(c.n)} windows` },
        svgRing(R, C, c.win),
        h('div', { class: 'mid' }, h('span', { class: 'v num' }, pct(c.win, 1)), h('span', { class: 's' }, 'won'))),
      h('div', { class: 'lab-res' },
        h('div', { class: 'micro' }, 'Result a share'),
        h('div', { class: ['v num', c.ev > 0.0005 ? 'gain' : c.ev < -0.0005 ? 'loss' : 'zero'] }, cents(c.ev, { sign: true, dp: 1 })),
        h('div', { class: 's num' }, `after fees · ${num(c.n)} windows`))),
    h('div', { class: 'lab-sec' },
      h('div', { class: 'lab-row' }, h('span', { class: 'micro has-tip', 'data-tip': 'Likely range\nWhere the true average most likely sits (90% sure). If it crosses 0¢, the data can\'t tell a winner from a loser.' }, 'Likely range'),
        h('span', { class: 'v num' }, `${cents(c.lo, { sign: true, dp: 1 })} to ${cents(c.hi, { sign: true, dp: 1 })}`)),
      h('div', { class: 'lab-range', 'aria-hidden': 'true' },
        h('div', { class: 'trk' }), ...ivs,
        h('div', { class: 'zero', style: `left:${x(0)}` }),
        h('span', { class: 'avg num', style: `left:${x(c.ev)}` }, `avg ${cents(c.ev, { sign: true, dp: 1 })}`),
        ...[-tick, 0, tick].map((v) => h('span', { class: 'ax num', style: `left:${x(v)}` }, cents(v, { sign: v !== 0, dp: 0 })))),
      h('div', { class: ['lab-verdict', verdict[1]] }, h('i'), h('span', {}, verdict[0]))),
    h('div', { class: 'lab-sec' },
      h('div', { class: 'micro has-tip', 'data-tip': 'Price later reached\nHow often the bid (the best price a buyer offered) reached each price before the close: roughly the chance a sell order there would have filled.' }, 'Price later reached, at least'),
      touches.length
        ? h('div', { class: 'lab-touch num' }, ...touches.flatMap(([k, v]) => [
            h('span', { class: 'x' }, cents(k, { dp: 0 })),
            h('span', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.min(100, v * 100)}%` })),
            h('span', { class: 'p' }, pct(v)),
          ]))
        : h('div', { class: 'lab-verdict' }, `No prices above ${cents(askLo + 0.05, { dp: 0 })} in the data.`),
      h('div', { class: 'lab-foot' }, 'Checked once a minute, so quick touches are missed: the real numbers are a bit higher.')),
  );
}

function svgRing(R, C, share) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 128 128');
  svg.setAttribute('aria-hidden', 'true');
  for (const [cls, dash] of [['trk', null], ['arc', `${Math.max(0.001, share) * C} ${C}`]]) {
    const el = document.createElementNS(NS, 'circle');
    el.setAttribute('cx', 64); el.setAttribute('cy', 64); el.setAttribute('r', R); el.setAttribute('class', cls);
    if (dash) el.setAttribute('stroke-dasharray', dash);
    svg.append(el);
  }
  return svg;
}

// Legend: the color scale drawn with the cells' own easing (so a tick's color is the color a cell of that value gets),
// then the three trust levels and the corner dot.
function legend(maxN, anyMine) {
  const n = view.mode === 'n', S = SCALE[view.mode] ?? 1;
  const mix = (c, t) => `color-mix(in oklab, ${c} ${(t * 100).toFixed(1)}%, var(--heat-0))`;
  const stops = n ? [0, 0.25, 0.5, 0.75, 1].map((p) => `${mix('var(--heat-n)', Math.sqrt(p))} ${p * 100}%`)
    : [-1, -0.75, -0.5, -0.25, -0.08, 0, 0.08, 0.25, 0.5, 0.75, 1].map((p) => `${p ? mix(p < 0 ? 'var(--heat-loss)' : 'var(--heat-gain)', Math.abs(p) ** 0.6) : 'var(--heat-0)'} ${(p + 1) * 50}%`);
  const ticks = n ? ['0', num(Math.round(maxN / 2)), num(maxN)]
    : [`≤ −${S * 100}`, `−${S * 50}`, '0', `+${S * 50}`, `≥ +${S * 100}`];
  const key = (cls, t, label, text = n ? '' : '−4.0') => h('span', {},
    h('span', { class: ['lab-cell heat num', n ? 'n' : 'neg', cls], style: `--t:${t}`, 'aria-hidden': 'true' }, text), label);
  return [
    h('div', { class: 'lab-scale' },
      h('div', { class: 'ttl' }, n ? 'Windows per square' : view.mode === 'ev' ? 'Result a share after fees, in ¢' : 'Win rate minus price, in ¢ (before fees)'),
      h('div', { class: 'bar', style: `background:linear-gradient(90deg, ${stops.join(', ')})` }),
      h('div', { class: 'ticks num' }, ...ticks.map((t) => h('span', {}, t)))),
    h('div', { class: 'lab-keys' },
      key('conf', 0.75, n ? `${MIN_N}+ windows` : 'Clear: range all on one side of 0'),
      !n && key('unclear', 0.75, 'Unclear: range crosses 0, or few wins or losses'),
      key('thin', 0.3, `Under ${MIN_N} windows`),
      anyMine ? h('span', {}, h('span', { class: 'lab-cell heat mine', style: '--t:0', 'aria-hidden': 'true' }), `You have ${MINE_N}+ completed bets here`) : null),
  ];
}
