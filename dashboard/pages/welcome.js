// First-run onboarding (#welcome): 1 Connect · 2 Limits · 3 Read the panel (spec C4).
import { h, icon, button } from '../ui.js';
import { withDefaults, panelThemeOf } from '../../lib/settings.js';
import { pageSlugOf, windowStart } from '../../lib/markets.js';
import { adoptCss as adoptSettingsCss, keyForm, limitInputs, applyLimits, commit, suggestions, paletteChoice } from './settings.js';

const STEPS = ['Connect', 'Limits', 'Read the panel'];
// The losing-streak Stop and the cool-down start switched off (lib/settings.js), so the welcome asks only for these two;
// Settings switches the others on.
const LIMIT_FIELDS = ['lossLimit', 'feeBudget'];
const CALLOUTS = [
  ['Who leads, and by how much', 'Who is ahead and how solid the lead is: coin-flip, small, solid or big.'],
  ['Time left', `Until this window closes. Times are in your computer's zone (${fmt.ZONE}); polymarket.us labels windows in ET.`],
  ['All-in price', 'The ask plus the taker fee: what one contract really costs. The fee chip turns amber at 5% of your stake.'],
  ['Sell now, after fees', 'While you hold: what you would net if you sold everything at the bids right now.'],
  ['Guardrails', "Today's loss against your limit, fees against your budget, and losses in a row."],
  ['YOU', 'Your own record at this price and time, after fees.'],
  ['Warnings and Stops', 'This strip turns amber for warnings and red for a Stop.'],
];

const CSS = `
.wel { grid-column: 1 / -1; display: flex; flex-direction: column; align-items: center; padding: var(--sp-6) 0 var(--sp-12); }
.wel-col { width: 100%; max-width: 720px; }
.wel-col.wide { max-width: 1180px; }
.wel-prog { display: flex; align-items: center; justify-content: center; gap: var(--sp-2); margin-bottom: var(--sp-8); }
.wel-prog button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: var(--sp-2); padding: 6px var(--sp-3) 6px 6px; border-radius: var(--r-pill);
  font-size: var(--fs-body); color: var(--text-3); transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out); }
.wel-prog button:focus-visible { outline: 2px solid var(--focus-color); outline-offset: 2px; } /* all: unset dropped the tokens' ring */
.wel-prog button:hover { background: var(--bg-2); color: var(--text-1); }
.wel-prog button .n { width: 22px; height: 22px; border-radius: var(--r-pill); display: inline-flex; align-items: center; justify-content: center;
  background: var(--bg-3); color: var(--text-2); font-size: var(--fs-sm); font-weight: var(--fw-semibold); }
.wel-prog button[aria-current=step] { background: var(--bg-4); color: var(--text-1); }
.wel-prog button[aria-current=step] .n { background: var(--text-1); color: var(--bg-0); }
.wel-prog .sep { width: 32px; height: 1px; background: var(--line); }
.wel-card { background: var(--bg-1); border: 1px solid var(--line); border-radius: var(--r-xl); padding: var(--sp-8); }
.wel-kick { margin-bottom: var(--sp-2); }
.wel-h { font-size: var(--fs-title); line-height: var(--lh-title); font-weight: var(--fw-semibold); color: var(--text-1); margin: 0; }
.wel-lead { font-size: var(--fs-body); line-height: 20px; color: var(--text-2); margin: var(--sp-2) 0 0; max-width: 60ch; }
.wel-acts { display: flex; align-items: center; gap: var(--sp-4); margin-top: var(--sp-8); }
.wel-acts .grow { flex: 1; }
.wel-acts.sticky { position: sticky; bottom: 0; z-index: 3; margin: var(--sp-8) calc(-1 * var(--sp-8)) 0; padding: var(--sp-4) var(--sp-8);
  background: var(--bg-1); border-top: 1px solid var(--line-subtle); border-radius: 0 0 var(--r-xl) var(--r-xl); }
.wel-wait { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-body); color: var(--text-2); margin-top: var(--sp-5); }
.wel-wait .ic { color: var(--text-3); }
.wel-lims { margin-top: var(--sp-6); }
.wel .set-limits { grid-template-columns: minmax(0, 1fr) 160px minmax(0, 1fr); }
.wel-note { font-size: var(--fs-body); color: var(--text-2); margin-top: var(--sp-5); display: flex; gap: var(--sp-2); align-items: center; }
.wel-note .ic { color: var(--text-3); flex: none; }
.wel-demo { display: grid; grid-template-columns: 376px 376px minmax(260px, 1fr); gap: var(--sp-6); margin-top: var(--sp-6); align-items: start; }
.wel-pcol .micro { margin-bottom: var(--sp-2); display: block; }
.wel-pcol { position: relative; }
/* 376 = the panel's 360px layout + its scrollbar; the tape is hidden in the preview (loadPanels) */
.wel-pbox { position: relative; width: 376px; height: 672px; border: 1px solid var(--line); border-radius: var(--r-lg); overflow: hidden; background: var(--bg-0); }
.wel-pbox > .host { position: absolute; inset: 0; }
.wel-co { position: absolute; z-index: 2; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: var(--r-pill); background: var(--text-1); color: var(--bg-0);
  font-size: var(--fs-sm); font-weight: var(--fw-semibold); display: flex; align-items: center; justify-content: center; box-shadow: 0 0 0 3px var(--bg-1); pointer-events: none; }
.wel-ld { position: absolute; z-index: 2; height: 1px; background: var(--line-strong); pointer-events: none; }
.wel-legend { list-style: none; margin: 26px 0 0; padding: 0; display: grid; gap: var(--sp-5); }
.wel-legend li { display: grid; grid-template-columns: 22px 1fr; gap: var(--sp-3); }
.wel-legend .n { width: 22px; height: 22px; border-radius: var(--r-pill); background: var(--text-1); color: var(--bg-0); font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  display: flex; align-items: center; justify-content: center; }
.wel-legend b { display: block; font-size: var(--fs-body); font-weight: var(--fw-semibold); color: var(--text-1); }
.wel-legend span { font-size: var(--fs-body); line-height: 20px; color: var(--text-2); }
.wel-pal { display: flex; align-items: center; gap: var(--sp-4); margin-top: var(--sp-8); flex-wrap: wrap; }
.wel-pal > div { flex: 1; max-width: 640px; }
.wel-miss { font-size: var(--fs-body); color: var(--text-2); padding: var(--sp-6); }
@media (max-width: 1279px) { .wel-demo { grid-template-columns: 376px 376px; } .wel-legend { grid-column: 1 / -1; grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 0; } }
`;
let sheet = null;
function adoptCss() {
  adoptSettingsCss();
  if (sheet) return;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

let W = null; // page state

export function mount(root, ctx) {
  adoptCss();
  W?.panels?.forEach((p) => p.destroy());
  W = { ctx, step: stepOf(ctx), keySaved: false, panels: [], wait: null };
  W.prog = h('nav', { class: 'wel-prog', 'aria-label': 'Setup steps' });
  W.col = h('div', { class: 'wel-col' });
  root.append(h('div', { class: 'wel' }, W.prog, W.col));
  draw();
}

const stepOf = (ctx) => Math.min(2, Math.max(0, (Number(ctx.route?.arg) || 1) - 1)); // #welcome/3 opens "Read the panel"

export function update(ctx, what) {
  if (!W) return;
  W.ctx = ctx;
  if (!W.col.isConnected) { W.panels.forEach((p) => p.destroy()); W.panels = []; return; }
  if (what === 'route') return go(stepOf(ctx));
  if (W.step === 1 && what === 'data' && W.wait) { clearTimeout(W.wait); W.wait = null; draw(); }
  if (W.step === 2 && what === 'settings') W.panels.forEach((p) => { const s = withDefaults(ctx.settings); p.setPalette(s.palette); p.setTheme(panelThemeOf(s)); });
}

function go(step) {
  W.panels.forEach((p) => p.destroy());
  W.panels = [];
  W.step = step;
  // after a new key, wait up to 10s for the engine's first history load (unless it already landed)
  if (step === 1 && W.keySaved && !W.waited && (W.ctx.state?.dataVersion ?? null) === W.dv) {
    W.waited = true;
    W.wait = setTimeout(() => { W.wait = null; if (W.step === 1) draw(); }, 10000);
  }
  draw();
  document.scrollingElement?.scrollTo(0, 0);
}

function draw() {
  W.prog.replaceChildren(...STEPS.flatMap((s, i) => [
    ...(i ? [h('span', { class: 'sep', 'aria-hidden': 'true' })] : []),
    h('button', { type: 'button', 'aria-current': i === W.step ? 'step' : 'false', onclick: () => go(i) }, h('span', { class: 'n num' }, String(i + 1)), s),
  ]));
  W.col.className = `wel-col${W.step === 2 ? ' wide' : ''}`;
  W.col.replaceChildren([connect, limits, readPanel][W.step]());
}

const head = (i, title, lead) => [
  h('div', { class: 'micro wel-kick' }, `Step ${i + 1} of 3`),
  h('h1', { class: 'wel-h' }, title),
  lead ? h('p', { class: 'wel-lead' }, lead) : null,
];
const skip = (label, onClick) => button({ label, kind: 'link', onClick });

// ----- 1 Connect -----
function connect() {
  const { ctx } = W, info = ctx.keyInfo;
  const next = button({ label: 'Next: limits', kind: 'primary', onClick: () => go(1) });
  if (info && !W.replacing) {
    return h('section', { class: 'wel-card' },
      ...head(0, 'Connect your account', 'Optional. With a key the panel shows your live book, fills, P&L and guardrails.'),
      h('div', { class: 'set-status num', style: 'margin-top:var(--sp-6)' }, icon('check', { size: 16 }), h('span', {}, 'Key saved'),
        h('span', { class: 'sep' }, '·'), h('span', { class: 'dim' }, `key …${info.keyIdTail}`)),
      h('div', { class: 'wel-acts' }, next, skip('Use a different key', () => { W.replacing = true; draw(); })));
  }
  const form = keyForm(ctx, {
    onDone: (r) => { // called only once the key is stored
      W.keySaved = true;
      W.dv = ctx.state?.dataVersion ?? null;
      if (r.ok) acts.replaceChildren(next);
    },
  });
  const acts = h('div', { class: 'wel-acts' }, skip('Skip: public data only', () => go(1)));
  return h('section', { class: 'wel-card' },
    ...head(0, 'Connect your account (optional)', 'Without a key the panel still runs on public data: the index and 1-minute odds. A key adds your live book, fills, P&L and guardrails. The helper is read-only: it never places, changes or cancels orders.'),
    form, acts);
}

// ----- 2 Limits -----
function limits() {
  const { ctx } = W, s = withDefaults(ctx.settings);
  if (W.wait) {
    return h('section', { class: 'wel-card' }, ...head(1, 'Set your limits while you are calm'),
      h('div', { class: 'wel-wait', role: 'status' }, icon('stale', { size: 16 }), 'Reading your history…'),
      h('div', { class: 'wel-acts' }, skip('Skip for now', () => go(2))));
  }
  const sug = suggestions(ctx);
  const values = {
    lossLimit: s.limits.lossLimit ?? sug?.lossLimit ?? null,
    feeBudget: s.limits.feeBudget ?? sug?.feeBudget ?? null,
  };
  const lim = limitInputs(LIMIT_FIELDS, values, { sug });
  const save = button({
    label: 'Save limits', kind: 'primary',
    onClick: async () => {
      const r = applyLimits(ctx.settings, lim.read());
      if (r.error) { lim.setErr(r.error.field, r.error.text); lim.inputs[r.error.field].focus(); return; }
      await commit(ctx, r.settings, r.events);
      go(2);
    },
  });
  return h('section', { class: 'wel-card' },
    ...head(1, 'Set your limits while you are calm', sug && s.limits.lossLimit === null ? 'Prefilled from your own history. Leave a field empty for no limit.' : 'Pick numbers you would stop at on a bad day. Leave a field empty for no limit.'),
    h('div', { class: 'wel-lims' }, lim.el),
    h('div', { class: 'wel-note' }, icon('info', { size: 16 }), 'You can change these, switch one off, or switch on a losing-streak Stop and a cool-down after a loss, in Settings at any time.'),
    h('div', { class: 'wel-note' }, icon('stop', { size: 16 }), 'At your limit a Stop card appears. You can still place orders.'),
    h('div', { class: 'wel-acts' }, save, skip('Skip for now', () => go(2))));
}

// ----- 3 Read the panel -----
function readPanel() {
  const { ctx } = W, palette = withDefaults(ctx.settings).palette;
  const boxes = ['flat', 'holding'].map((name) => {
    const host = h('div', { class: 'host' });
    return { name, host, box: h('div', { class: 'wel-pbox' }, host) };
  });
  const pal = h('div', {});
  const pick = (v) => { W.panels.forEach((p) => p.setPalette(v)); pal.replaceChildren(paletteChoice(v, pick)); ctx.saveSettings({ ...withDefaults(ctx.settings), palette: v }); };
  pal.replaceChildren(paletteChoice(palette, pick));

  const el = h('section', { class: 'wel-card' },
    ...head(2, 'Read the panel', 'The panel docks beside the market page. Two real panels below: one watching a window, one holding a position.'),
    h('div', { class: 'wel-demo' },
      ...boxes.map((b) => h('div', { class: 'wel-pcol' }, h('span', { class: 'micro' }, b.name === 'flat' ? 'Watching a window' : 'Holding a position'), b.box)),
      h('ol', { class: 'wel-legend' }, ...CALLOUTS.map(([t, d], i) => h('li', {}, h('span', { class: 'n num' }, String(i + 1)), h('div', {}, h('b', {}, t), h('span', {}, d)))))),
    h('div', { class: 'wel-pal' }, h('span', { class: 'set-lbl' }, 'Side colors (panel and dashboard)'), pal),
    h('div', { class: 'wel-acts sticky' },
      button({ label: 'Open a BTC 5m market', kind: 'primary', icon: 'external', onClick: openMarket }),
      button({ label: 'Finish', onClick: finish })));

  loadPanels(boxes, palette);
  return el;
}

let fixtures = null;
async function loadPanels(boxes, palette) {
  try {
    fixtures ??= await (await fetch(chrome.runtime.getURL('dev/fixtures.json'))).json();
  } catch { fixtures = null; }
  if (W.step !== 2) return;
  for (const b of boxes) {
    if (!fixtures?.[b.name] || !globalThis.pmhPanel) { b.host.replaceChildren(h('div', { class: 'wel-miss' }, 'Panel preview unavailable.')); continue; }
    const p = globalThis.pmhPanel.create(b.host, { embedded: true });
    b.host.shadowRoot.append(h('style', {}, '.tape{display:none}')); // here only: the gallery embeds the panel too
    p.setPalette(palette);
    p.setTheme(panelThemeOf(withDefaults(W.ctx.settings)));
    p.render(fixtures[b.name]);
    W.panels.push(p);
  }
  // place the markers once the panels' own stylesheets have loaded and laid them out
  const links = boxes.flatMap((b) => [...(b.host.shadowRoot?.querySelectorAll('link') ?? [])]);
  await Promise.all(links.map((l) => l.sheet || new Promise((r) => { l.addEventListener('load', r, { once: true }); l.addEventListener('error', r, { once: true }); })));
  requestAnimationFrame(() => { if (W.step === 2) placeCallouts(boxes); });
}

// Numbered markers just outside a panel's left ('l') or right ('r') edge, each with a 1px leader to the element it
// explains, level with its middle (the embedded panel's shadow root is open). Selectors are the panel's own class names
// (content/panel.js); the first .sc-all is the Up card. A target scrolled out of the preview gets no marker.
const SPOTS = [[0, '.hv', 'l'], [0, '.h-cd', 'r'], [0, '.sc-all', 'l'], [1, '.hv', 'l'], [0, '.bars', 'l'], [0, '.row.you', 'l'], [0, '.vd', 'l']];
function placeCallouts(boxes) {
  SPOTS.forEach(([i, sel, side], n) => {
    const { box, host } = boxes[i], t = host.shadowRoot?.querySelector(sel), col = box.parentElement;
    if (!t) return;
    const c = col.getBoundingClientRect(), b = box.getBoundingClientRect(), r = t.getBoundingClientRect(), y = r.top + r.height / 2;
    if (y < b.top || y > b.bottom) return;
    const [x, x1, x2] = side === 'l' ? [b.left - 12, b.left - 1, r.left] : [b.right + 12, r.right, b.right + 1];
    col.append(
      h('span', { class: 'wel-ld', style: `left:${x1 - c.left}px;top:${y - c.top}px;width:${Math.max(0, x2 - x1)}px`, 'aria-hidden': 'true' }),
      h('span', { class: 'wel-co num', style: `left:${x - c.left}px;top:${y - c.top}px`, 'aria-hidden': 'true' }, String(n + 1)));
  });
}

async function done() {
  await W.ctx.saveSettings({ ...withDefaults(W.ctx.settings), onboarded: true });
}
async function openMarket() {
  const now = Date.now() / 1000;
  window.open(`https://polymarket.us/event/${pageSlugOf('btc', '5m', windowStart('5m', now))}`, '_blank', 'noopener');
  await done();
  W.ctx.go('#today');
}
async function finish() {
  await done();
  W.ctx.go('#today');
}
