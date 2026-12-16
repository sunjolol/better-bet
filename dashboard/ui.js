// Dashboard DOM helpers (D1), shared by every dashboard page. Styling lives in dashboard.css; colors only from tokens.
const { fmt, pmhIcons } = globalThis;

const add = (el, kids) => {
  for (const k of kids.flat(Infinity)) if (k != null && k !== false && k !== true) el.append(k instanceof Node ? k : String(k));
};

// h('div', {class, style: 'css text', onclick, 'aria-label': …}, ...children). on* functions become listeners;
// false/null attributes are skipped; true sets an empty attribute.
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, children);
  return el;
}

const tpl = document.createElement('template');
export function icon(name, opts) {
  tpl.innerHTML = pmhIcons.svg(name, opts);
  return tpl.content.firstChild;
}

// Money tone from the rounded cent, so "$0.00" is never colored.
export const toneOf = (x) => (!Number.isFinite(x) ? '' : Math.round(x * 100) > 0 ? 'gain' : Math.round(x * 100) < 0 ? 'loss' : 'zero');
// Heatmap tone (dashboard.css .heat): sign → 'neg' | 'pos', size → t in 0–1, eased against `scale` so small values
// still tint (any |v| ≥ floorAt gets at least 0.12); deep cells switch to the deep text color.
export function heat(v, scale, floorAt = 0) {
  const a = Math.abs(v ?? 0), t = a < 1e-9 ? 0 : Math.max(a >= floorAt ? 0.12 : 0, Math.min(1, a / scale) ** 0.6);
  return { cls: !t ? '' : v > 0 ? 'pos' : 'neg', t, deep: t >= 0.55 };
}
// "$" and "¢" drawn as .unit (hero and KPI values); "¢" also gets .cent, which stays on the baseline.
export const units = (s) => fmt.units(s).map((p, i, a) => (p.unit ? h('span', { class: p.text === '¢' ? 'unit cent' : /[+−]$/.test(a[i - 1]?.text ?? '') ? 'unit signed' : 'unit' }, p.text) : p.text));
// Whole limits print without cents: $15, $12.50.
export const limit = (x) => fmt.money(x, { sign: false, dp: Number.isInteger(x) ? 0 : 2 });
// Side = triangle + word in the side color (the word keeps it readable at table size and for screen readers).
export const sideIcon = (side) => h('span', { class: `side ${side}` }, icon(side, { size: 14 }), side === 'up' ? 'Up' : 'Down');

// tip: a hover explanation on the title (app.js shows any [data-tip]).
export function card({ title, span = 12, actions, body, cls, tip }) {
  return h('section', { class: ['card', `span-${span}`, cls] },
    (title || actions) && h('header', { class: 'card-head' },
      title && h('h2', { class: ['micro', tip && 'has-tip'], 'data-tip': tip }, title),
      actions && h('div', { class: 'card-actions' }, actions)),
    body);
}

// tip: hover text on the label. cap: the caption under the strip (null for none).
export function kpi({ label, value, sub, strip, tone, tip, cap = strip && 'last 7 trading days' }) {
  return h('section', { class: 'card kpi' },
    h('h2', { class: ['micro', tip && 'has-tip'], 'data-tip': tip }, label),
    h('div', { class: ['kpi-value num', tone] }, units(value)),
    h('div', { class: 'kpi-sub num' }, sub),
    strip && h('div', { class: 'kpi-strip' }, strip),
    cap && h('div', { class: 'kpi-cap' }, cap));
}

// tone: 'warn' (amber dot + text), 'outline', or none (grey fill).
export const chip = (text, { tone, icon: ic, tip } = {}) => h('span', { class: ['chip', tone], 'data-tip': tip }, ic && icon(ic, { size: 12 }), text);

export function button({ label, kind, onClick, disabled, icon: ic, title, ariaLabel, type = 'button' }) {
  return h('button', { class: ['btn', kind], type, disabled: !!disabled, title, 'aria-label': ariaLabel, onclick: onClick },
    ic && icon(ic, { size: 14 }), label);
}

// A switch: role="switch", with "On"/"Off" written beside it. onChange(on).
export function toggle({ label, hideLabel, checked, onChange }) {
  const state = h('span', { class: 'switch-state', 'aria-hidden': 'true' }, checked ? 'On' : 'Off');
  const b = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(!!checked), 'aria-label': hideLabel ? label : null },
    h('span', { class: 'knob' }));
  b.addEventListener('click', () => {
    const on = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(on));
    state.textContent = on ? 'On' : 'Off';
    onChange?.(on);
  });
  return h(hideLabel ? 'span' : 'label', { class: 'switch-row' }, !hideLabel && h('span', {}, label), state, b);
}

// A redraw swaps in new controls, which drops keyboard focus to the page. keepFocus(box, draw) runs draw() and, if focus
// was inside box on a control draw() removed, focuses the new control with the same name (data-k, else its group's
// label and its own label or text), else the control now at its place (after a removed chip, the next one).
const focusables = (box) => [...box.querySelectorAll('button:not(:disabled), select, input, [tabindex="0"]')];
const focusId = (x) => x.dataset.k ?? `${x.closest('[role="group"][aria-label]')?.getAttribute('aria-label') ?? ''}|${x.getAttribute('aria-label') ?? x.textContent}`;
export function keepFocus(box, draw) {
  const a = document.activeElement, i = box.contains(a) ? focusables(box).indexOf(a) : -1, id = i >= 0 && focusId(a);
  draw();
  if (i < 0 || a.isConnected) return;
  const now = focusables(box);
  (now.find((x) => focusId(x) === id) ?? now[Math.min(i, now.length - 1)])?.focus();
}

// Pill group. Single: value = one option value. multi: value = array, any number pressed (none = no filter).
export function segmented({ options, value, onChange, multi = false, label }) {
  let cur = multi ? [...(value || [])] : value;
  const g = h('div', { class: 'seg', role: 'group', 'aria-label': label });
  const draw = () => keepFocus(g, () => g.replaceChildren(...options.map((o) => {
    const on = multi ? cur.includes(o.value) : cur === o.value;
    return h('button', {
      type: 'button', 'aria-pressed': String(on), onclick: () => {
        if (multi) cur = on ? cur.filter((v) => v !== o.value) : [...cur, o.value];
        else if (on) return;
        else cur = o.value;
        draw();
        onChange?.(multi ? [...cur] : cur);
      },
      'data-tip': o.tip,
    }, o.label);
  })));
  draw();
  return g;
}

// Loss/fee bar: 6px track, 1px tick at 80%; fill grey below, amber from warning, red at stop.
export function bullet({ value, max, tier }) {
  const frac = max ? Math.max(0, value / max) : 0;
  return h('div', { class: ['bullet', tier], role: 'img', 'aria-label': max ? `${fmt.pct(frac)} used` : 'no limit' },
    h('div', { class: 'fill', style: `width:${Math.min(1, frac) * 100}%` }),
    h('div', { class: 'tick' }));
}

// Streak pips: filled = losses; amber from max − 2, red at max.
export function pips({ n, max }) {
  const tone = n >= max ? 'stop' : n >= max - 2 ? 'warning' : '';
  return h('div', { class: ['pips', tone], role: 'img', 'aria-label': `${n} of ${max} losses` },
    Array.from({ length: max }, (_, i) => h('span', { class: i < n ? 'on' : null })));
}

// Gross before fees and the fees as one bar, each part labelled inside; a label wider than its part wraps out of
// sight (dashboard.css .stack). Journal summary and the Costs headline.
export function stackBar(gross, fees) {
  const total = Math.abs(gross) + fees || 1, part = (cls, x, text) => h('span', { class: cls, style: `width:${(x / total) * 100}%` }, h('b', {}, text));
  return h('div', { class: 'stack num', role: 'img', 'aria-label': `Before fees ${fmt.money(gross)}, fees ${fmt.money(fees, { sign: false })}` },
    part(gross >= 0 ? 'fill-gain' : 'fill-loss', Math.abs(gross), `before fees ${fmt.money(gross)}`),
    part('fee-hatch', fees, `fees ${fmt.money(fees, { sign: false })}`));
}

// Exactly one next action: action = {label, onClick} or omitted.
export const empty = ({ text, action }) => h('div', { class: 'empty' },
  h('p', {}, text), action && button({ ...action, kind: 'primary' }));

// columns: [{key, label, num, render(row) → node|string, sort(row) → comparable, cls}]
// sort: {key, dir: 'asc'|'desc'} (initial; header clicks change it and call onSort). hidden: keys to hide. selected: rowKey of the selected row.
export function table({ columns, rows, onRow, sort, onSort, hidden = [], selected, rowKey = (r) => r.slug, caption }) {
  const cols = columns.filter((c) => !hidden.includes(c.key));
  let s = sort ? { ...sort } : null;
  const body = h('tbody');
  const head = h('tr');
  const el = h('table', { class: 'tbl' }, caption && h('caption', { class: 'sr-only' }, caption), h('thead', {}, head), body);
  const drawHead = () => head.replaceChildren(...cols.map((c) => {
    const on = s?.key === c.key;
    return h('th', { class: [c.num && 'num', c.cls], scope: 'col', 'aria-sort': on ? (s.dir === 'asc' ? 'ascending' : 'descending') : null },
      c.sort ? h('button', {
        type: 'button', class: ['th-sort', on && s.dir],
        onclick: () => { s = { key: c.key, dir: on && s.dir === 'desc' ? 'asc' : 'desc' }; onSort?.(s); keepFocus(head, drawHead); drawBody(); },
      }, c.label, icon('chevron', { size: 12 })) : c.label);
  }));
  const drawBody = () => {
    const col = s && cols.find((c) => c.key === s.key);
    const list = col ? [...rows].sort((a, b) => cmp(col.sort(a), col.sort(b), s.dir === 'asc' ? 1 : -1)) : rows;
    body.replaceChildren(...list.map((r) => {
      const tr = h('tr', { 'aria-selected': selected != null ? String(rowKey(r) === selected) : null },
        cols.map((c) => h('td', { class: [c.num && 'num', c.cls] }, c.render ? c.render(r) : r[c.key])));
      if (onRow) {
        tr.tabIndex = 0;
        tr.classList.add('click');
        tr.addEventListener('click', () => onRow(r));
        tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') onRow(r); });
      }
      return tr;
    }));
  };
  drawHead(); drawBody();
  return el;
}
// nulls sort last in either direction
// Empty values (open bets' net, say) sort last in either direction.
const cmp = (a, b, dir) => (a == null ? (b == null ? 0 : 1) : b == null ? -1 : (a < b ? -1 : a > b ? 1 : 0) * dir);

// Right-side drawer under the top bar. overlay: dims the page behind it (clicking the scrim closes). Esc closes.
export function drawer({ title, body, onClose, overlay }) {
  const close = h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'Close', onclick: () => onClose() }, icon('close'));
  const panel = h('aside', { class: 'drawer', role: 'dialog', 'aria-label': typeof title === 'string' ? title : 'Details' },
    h('header', { class: 'drawer-head' }, h('div', { class: 'drawer-title' }, title), close), body);
  const el = h('div', { class: ['drawer-wrap', overlay && 'overlay'] }, overlay && h('div', { class: 'scrim', onclick: () => onClose() }), panel);
  const onKey = (e) => {
    if (!el.isConnected) return document.removeEventListener('keydown', onKey);
    if (e.key === 'Escape') onClose();
  };
  document.addEventListener('keydown', onKey);
  return el;
}

const TIER_ICON = { calm: 'dot', info: 'info', stale: 'stale', caution: 'caution', warning: 'warning', stop: 'stop', break: 'break' };
// onClick makes the chip a button (the verdict's action: Set limits, Resume).
export function verdictChip(v, onClick) {
  return h(onClick ? 'button' : 'span', { class: `verdict tier-${v.tier}`, type: onClick && 'button', onclick: onClick, title: [v.text, v.figure].filter(Boolean).join(' · ') },
    icon(v.icon || TIER_ICON[v.tier] || 'dot', { size: 14 }),
    h('span', { class: 'v-text' }, v.text, v.count > 1 && ` ×${v.count}`),
    v.figure && h('span', { class: 'v-fig num' }, v.figure));
}

const FEEDS = [['brti', 'BTC price'], ['book', 'Share prices'], ['fills', 'Your trades']];
// One feed: 6px dot (filled or ring) + label (+ age, "down" or "off"), per the feed table in spec D.
const FEED_TIP = {
  'BTC price': 'BTC price\nThe live CF Benchmarks BTC index. Windows settle on it: Up wins if its 60-second average at the close is at or above the one at the start.',
  'Share prices': 'Share prices\nThe Polymarket order book: buy and sell prices for the windows you watch. Sell-now values and chances come from it.',
  'Your trades': 'Your trades\nYour own buys and sells, read from your account with your API key. Your bets, profit and loss, and guardrails update from them.',
};
const FEED_STATE = { live: 'Live: up to date.', delayed: 'Delayed: public 1-minute odds (no working API key); last update {age} ago.', stale: 'Stale: no update for {age}; numbers that use it may be out of date.',
  down: 'Down: no data coming in. It usually recovers by itself; if not, check Settings.', off: 'Off: not running right now.' };
export function feedDot(feed, name) {
  const st = feed?.status || 'off';
  const extra = st === 'delayed' || st === 'stale' ? ` ${fmt.age(feed.ageMs)}` : st === 'down' || st === 'off' ? ` ${st}` : '';
  const tip = FEED_TIP[name] && `${FEED_TIP[name]}\n${(FEED_STATE[st] ?? '').replace('{age}', fmt.age(feed?.ageMs))}`;
  return h('span', { class: `feed ${st}`, 'data-tip': tip }, h('i', { class: 'dot' }), h('span', { class: 'feed-label num' }, name + extra));
}
export const feedDots = (feeds, { labels = true } = {}) => h('span', { class: ['feeds', !labels && 'no-labels'] },
  FEEDS.map(([k, name]) => feedDot(feeds?.[k], name)));

// ---------- bets and events (shared by the dashboard pages) ----------
export const money = (x, opts) => h('span', { class: ['num', toneOf(x)] }, fmt.money(x, opts));
// Before fees · fees · net, side by side (Journal summary and drawer, Today's curve card). cls 'lead' makes net the biggest.
export const trio = (gross, fees, net, cls) => h('div', { class: ['trio', cls] },
  h('div', {}, h('div', { class: 'micro' }, 'Before fees'), h('div', { class: ['val num', toneOf(gross)] }, fmt.money(gross))),
  h('div', {}, h('div', { class: 'micro' }, 'Fees'), h('div', { class: ['val num', toneOf(-fees)] }, fmt.money(-fees))),
  h('div', {}, h('div', { class: 'micro' }, 'Net'), h('div', { class: ['val num', toneOf(net)] }, fmt.money(net))));
export const marketLabel = (b) => (b.market ? `${b.market.asset.toUpperCase()} ${b.market.horizon}` : b.slug);
// "Sat Dec 12" from a trading-day key "2026-12-12"
// local noon of a trading-day key, for fmt.date: the right calendar day in every zone (noon UTC is not, east of UTC+11)
export const dayNoon = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d, 12).getTime(); };
export const dayLabel = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).replace(',', '');

export const TAG_LABEL = { fast: 'fast', revenge: 'revenge', afterStreak: 'after streak', afterLimit: 'past limit', cheap: 'cheap', late: 'late night', taker: 'taker', planned: 'planned', impulse: 'impulse', tilt: 'tilt' };
// What each tag means, for hovers. The rules are engine/stats.js tagBets; numbers in brackets are the Settings defaults.
export const TAG_TIP = {
  fast: 'Fast re-entry\nPlaced within your re-entry window (Settings) after your last bet ended in a loss.',
  revenge: 'Revenge bet\nA fast re-entry after a loss, staking at least 1.5× what the losing bet staked.',
  afterStreak: 'After a losing streak\nPlaced in the same session after a losing run one short of your Stop-after number (Settings). With Stop after 4: 3+ losses in a row.',
  afterLimit: 'Past your loss limit\nPlaced while that day\'s finished bets were down your daily loss limit or more, after fees.',
  cheap: 'Cheap side\nBought at 35¢ or less. At low prices the fee is the biggest share of what you stake.',
  late: `Late night\nPlaced between 11 PM and 5 AM ${fmt.ZONE}.`,
  taker: 'Taker\nAt least half of this bet\'s fills (buys and sells) took orders already on the book, so they paid the taker fee.',
  planned: 'Your tag: planned\nA bet you marked as planned ahead. Set it in the bet\'s Journal drawer.',
  impulse: 'Your tag: impulse\nA bet you marked as an impulse. Set it in the bet\'s Journal drawer.',
  tilt: 'Your tag: tilt\nA bet you marked as made on tilt. Set it in the bet\'s Journal drawer.',
};
// Tags drawn as dots on the Today chart, most serious first: a bet's dot takes the first it has (its hover lists them all).
export const DOT_TAGS = ['revenge', 'afterLimit', 'afterStreak', 'late', 'fast'];
export const dotTag = (auto) => DOT_TAGS.find((t) => auto?.includes(t)) ?? null;
// Amber tags. 'fast' stays neutral: fast re-entries alone cost little, so amber keeps its meaning.
export const WARN_TAGS = ['revenge', 'afterStreak', 'afterLimit'];
// Table tags: guardrail flags (amber dot + text), then the user's own tags.
export const tagChips = (b) => h('span', { class: 'chips' },
  (b.auto || []).filter((t) => t === 'fast' || WARN_TAGS.includes(t)).map((t) => chip(TAG_LABEL[t], { tone: WARN_TAGS.includes(t) && 'warn', tip: TAG_TIP[t] })),
  b.tags.map((t) => chip(TAG_LABEL[t] ?? t, { tip: TAG_TIP[t] })));

const RULE_LABEL = { loss_limit: 'daily limit', loss_limit_near: 'near daily limit', past_limit: 'past your limit', fee_budget: 'fee budget', streak: 'loss streak',
  revenge: 'bigger bet after a loss', break_violation: 'bet during a break', reality_check: 'reality check', fee_rate: 'fee rate' };
const FIELD = { lossLimit: 'Loss limit', feeBudget: 'Fee budget', stopAfterLosses: 'Stop after', revengeSecs: 'Re-entry window', realityCheckMins: 'Reality check' };
const fieldVal = (f, v) => (v == null ? 'off' : f === 'lossLimit' || f === 'feeBudget' ? limit(v) : f === 'stopAfterLosses' ? `${v} losses` : f === 'revengeSecs' ? `${v}s` : `${v} min`);
const at = (ms) => `${fmt.date(ms)} ${fmt.clock(ms)}`;

// One logged event (spec E5) -> {icon, tone, what, action, net} for the Today list and the Tilt log.
export function eventView(e) {
  const d = e.detail || {}, rule = RULE_LABEL[e.ruleId] ?? e.ruleId;
  if (e.kind === 'rule') return { icon: TIER_ICON[e.severity] ?? 'info', tone: e.severity, what: e.severity === 'stop' ? `Stop · ${d.text}` : d.text, action: e.severity === 'stop' ? 'Shown' : d.figure, net: d.net };
  if (e.kind === 'ack') return { icon: 'check', tone: 'calm', what: `Got it · ${rule}`, action: '' };
  if (e.kind === 'break') {
    const action = d.kind === 'window' ? 'Skipped the window' : d.kind === 'day' ? 'Done for today' : `${Math.round((d.until - e.ts) / 60e3)} min break, until ${fmt.clock(d.until)}`;
    return { icon: 'break', tone: 'calm', what: 'Break', action };
  }
  if (e.kind === 'override') {
    const r = e.reason;
    const action = r === 'ignored' ? 'Ignored (bet placed)' : r === 'hidden' ? 'Panel hidden' : r === 'break_end' ? 'Ended early' : `Continued · “${r}”`;
    return { icon: 'warning', tone: 'warning', what: r === 'break_end' ? 'Break' : `Override · ${rule}`, action, net: d.net };
  }
  if (e.kind === 'limitChange') {
    // requested / confirmed / cancelled come from the old 24h raise lock and still show for older events
    const [ask, done] = e.ruleId === 'revengeSecs' ? ['shorten', 'shortened'] : ['raise', 'raised'];
    const moved = d.from == null ? 'set' : d.to == null ? 'cleared' : d.to > d.from ? (e.ruleId === 'revengeSecs' ? 'lengthened' : 'raised') : (e.ruleId === 'revengeSecs' ? 'shortened' : 'lowered');
    const step = { requested: `${ask} requested`, confirmed: done, applied: moved, cancelled: 'change canceled', on: 'switched on', off: 'switched off' }[d.step] ?? d.step;
    const action = d.step === 'on' || d.step === 'off' ? fieldVal(e.ruleId, d.from) : `${fieldVal(e.ruleId, d.from)} → ${fieldVal(e.ruleId, d.to)}${d.step === 'requested' ? ` · ready ${at(e.ts + 864e5)}` : ''}`;
    return { icon: 'info', tone: 'calm', what: `${FIELD[e.ruleId] ?? e.ruleId} ${step}`, action };
  }
  return { icon: 'info', tone: 'calm', what: e.kind, action: '' };
}

// Page-level states shared by Today, Journal, Tilt and Costs (spec C3).
export const noKeyCard = (ctx) => card({ cls: 'blank', body: empty({ text: 'Add your API key to see your bets, fees and limits.', action: { label: 'Add key', onClick: () => ctx.go('#settings') } }) });
export const engineDown = (ctx) => empty({ text: 'Engine not running', action: { label: 'Restart', onClick: ctx.restart } });
// true when there is nothing to show and no key to fetch it with
export const needsKey = (ctx) => !ctx.data.bets.length && (ctx.state ? ctx.state.key === 'none' : !ctx.keyInfo);
