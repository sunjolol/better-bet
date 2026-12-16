// Journal (#journal, #journal/<slug>): filters, P&L calendar, gross/fees/net summary, sortable bet table, drawer with
// fills and tags, CSV/JSON export (spec C2).
import { h, card, button, chip, table, drawer, segmented, keepFocus, empty, toneOf, money, sideIcon, marketLabel, tagChips, trio, heat, icon, dayLabel, TAG_LABEL, TAG_TIP, WARN_TAGS, noKeyCard, needsKey } from '../ui.js';
import { put } from '../../engine/db.js';
import { fee } from '../../lib/math.js';
import { dayOf, dayStats } from '../../engine/stats.js';
import { DEV, filterBets, toCsv, download, thetaOf } from '../data.js';

const { fmt } = globalThis;
// days/daysLabel: a calendar day or week (or a Stats drop) in place of the range; only: one Stats bar (data.js filterBets)
const f = { range: '30d', asset: 'all', horizons: [], outcomes: [], closedBy: [], tags: [], days: null, daysLabel: null, only: null };
// month 'YYYY-MM' (null = this month); sel = the clicked day key or 'w' + its week's first day key
const cal = { month: null, sel: null, folded: false };
let el = null, sort = { key: 'time', dir: 'desc' };
const nosign = (v) => fmt.money(v, { sign: false });
const nBets = (n) => `${fmt.num(n)} ${n === 1 ? 'bet' : 'bets'}`;
const RANGES = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']];
const SCOPE = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', all: 'All time' };
const HZ = { '5m': '5 min', '15m': '15 min', '1h': '1 hr' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Stats click-throughs: set range/only/days before going to #journal; the calendar shows the last selected day's month.
// Every other filter is cleared, so the Journal lists exactly the clicked bar's bets (not a leftover "Lost" subset).
export function setFilter(patch) {
  Object.assign(f, { asset: 'all', horizons: [], outcomes: [], closedBy: [], tags: [], days: null, daysLabel: null, only: null }, patch);
  cal.sel = null;
  if (f.days?.length) cal.month = f.days.at(-1).slice(0, 7);
}
// Stats slices count crypto bets only, so a slice opened from Stats lists the same bets as its bar.
const betsOf = (ctx, ff, now) => filterBets(ctx.data.bets, ff, now).filter((b) => !ff.only || b.market);
const CLOSED = { sold: 'Sold', held: 'Held', open: 'Open', unresolved: 'Unresolved' };
const MANUAL = ['planned', 'impulse', 'tilt'];

export function mount(root, ctx) {
  el = { root };
  build(ctx);
}

export function update(ctx, what) {
  if (!el?.root.isConnected || what === 'state') return;
  if (what === 'route') { drawResults(ctx); return reveal(); }
  build(ctx);
}

function build(ctx) {
  if (needsKey(ctx)) return el.root.replaceChildren(noKeyCard(ctx));
  if (!ctx.data.bets.length) return el.root.replaceChildren(card({ cls: 'blank', body: empty({ text: 'No bets yet. Trades show up here within 30 seconds.' }) }));
  el.summary = h('div');
  el.table = h('div', { class: 'tbl-wrap' });
  el.drawer = h('div');
  el.drawerSlug = null;
  el.filters = filters(ctx);
  el.cal = card({ cls: 'cal' });
  el.root.replaceChildren(el.filters, el.cal, card({ body: el.summary }), card({ body: el.table }), el.drawer);
  drawCal(ctx);
  drawResults(ctx);
  reveal();
}

// A filter changed: the calendar and the results follow (not on 'route': opening the drawer keeps the calendar).
const redraw = (ctx) => { drawCal(ctx); drawResults(ctx); };
// The range box changed (range picked, day or week selected, a chip removed): rebuild the filter row too.
const refilter = (ctx) => keepFocus(el.root, () => { el.filters.replaceWith((el.filters = filters(ctx))); redraw(ctx); });
const removable = (label, onClose) => h('button', { type: 'button', class: 'chip rm', 'aria-label': `Remove filter: ${label}`, onclick: onClose }, label, icon('close', { size: 12 }));

// A deep link (#journal/slug) opens with its row in view; a row already on screen does not move.
const reveal = () => el.table?.querySelector('tr[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });

function filters(ctx) {
  const bets = ctx.data.bets, redraw1 = () => redraw(ctx);
  const assets = [...new Set(bets.map((b) => b.market?.asset ?? 'other'))].sort((a, b) => (a === 'other') - (b === 'other') || a.localeCompare(b));
  const horizons = ['5m', '15m', '1h'].filter((hz) => bets.some((b) => b.market?.horizon === hz));
  const tags = Object.keys(TAG_LABEL).filter((t) => t !== 'taker' && bets.some((b) => b.auto?.includes(t) || b.tags.includes(t)));
  const multi = (key, options) => segmented({ multi: true, label: key, options, value: f[key], onChange: (v) => { f[key] = v; redraw1(); } });
  const sel = h('select', { class: 'sel', 'aria-label': 'Asset', onchange: (e) => { f.asset = e.target.value; redraw1(); } },
    [['all', 'All assets'], ...assets.map((a) => [a, a === 'other' ? 'Other markets' : a.toUpperCase()])].map(([v, label]) => h('option', { value: v, selected: f.asset === v }, label)));
  const group = (label, ctl) => h('div', { class: 'filter' }, h('span', { class: 'micro' }, label), ctl);
  return h('div', { class: 'filters' },
    // a selected day or week replaces the range: no pill pressed, the selection as a removable chip beside them
    group('Range', h('span', { class: 'range-box' },
      segmented({ label: 'Range', options: RANGES.map(([value, label]) => ({ value, label })), value: f.days ? null : f.range,
        onChange: (v) => { Object.assign(f, { range: v, days: null, daysLabel: null }); cal.sel = null; refilter(ctx); } }),
      f.days && removable(f.daysLabel, () => { Object.assign(f, { days: null, daysLabel: null }); cal.sel = null; refilter(ctx); }))),
    f.only && group('From Stats', removable(f.only.label, () => { f.only = null; refilter(ctx); })),
    group('Asset', sel),
    horizons.length > 1 && group('Window', multi('horizons', horizons.map((hz) => ({ value: hz, label: HZ[hz] ?? hz })))),
    group('Outcome', multi('outcomes', [{ value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }])),
    group('Closed by', multi('closedBy', [{ value: 'sold', label: 'Sold', tip: 'Sold\nSold out before the window closed. A sale can add a second fee.' },
      { value: 'held', label: 'Held', tip: 'Held\nKept to the close, even if part was sold first. Settled at $1 or $0 a share, with no fee at the close.' }])),
    tags.length > 0 && group('Tags', multi('tags', tags.map((t) => ({ value: t, label: TAG_LABEL[t], tip: TAG_TIP[t] })))));
}

function drawResults(ctx) {
  if (!el.table) return;
  const now = ctx.now(), list = betsOf(ctx, f, now), done = list.filter((b) => b.pnl != null), theta = thetaOf(ctx.state, ctx.data.fills);
  const sel = ctx.route.page === 'journal' ? ctx.route.arg : null, open = sel && ctx.data.bets.find((b) => b.slug === sel);
  drawSummary(ctx, list, done);
  el.table.replaceChildren(list.length ? table({
    caption: 'Bets', rows: list, sort, onSort: (s) => { sort = s; }, selected: open ? sel : null,
    hidden: open ? ['qty', 'gross', 'closedBy'] : [], onRow: (b) => ctx.go(`#journal/${encodeURIComponent(b.slug)}`),
    columns: [
      { key: 'time', label: `Time (${fmt.ZONE})`, cls: 'c-time', sort: (b) => b.t0, render: (b) => h('span', { class: 'num' }, `${fmt.date(b.t0)} ${fmt.clock(b.t0)}`) },
      { key: 'market', label: 'Market', cls: 'c-market', sort: marketLabel, render: (b) => h('span', { class: 'clip', title: marketLabel(b) }, marketLabel(b)) },
      { key: 'side', label: 'Side', cls: 'c-side', sort: (b) => b.side, render: (b) => sideIcon(b.side) },
      { key: 'entry', label: 'Entry', num: true, sort: (b) => b.entry, render: (b) => fmt.cents(b.entry, { dp: 0 }) },
      { key: 'exit', label: 'Exit', num: true, sort: (b) => b.exitPx, render: (b) => fmt.cents(b.exitPx, { dp: 0 }) },
      { key: 'qty', label: 'Qty', num: true, sort: (b) => b.qty, render: (b) => fmt.qty(b.qty) },
      { key: 'stake', label: 'Stake', num: true, sort: (b) => b.cost, render: (b) => nosign(b.cost) },
      { key: 'fees', label: 'Fees', num: true, sort: (b) => b.fees, render: (b) => nosign(b.fees) },
      { key: 'gross', label: 'Before fees', num: true, sort: (b) => b.gross, render: (b) => money(b.gross) },
      { key: 'net', label: 'Net', num: true, sort: (b) => b.pnl, render: (b) => money(b.pnl) },
      { key: 'closedBy', label: 'Closed by', sort: (b) => b.closedBy, render: (b) => h('span', { class: b.closedBy === 'unresolved' ? 'dim' : null }, CLOSED[b.closedBy]) },
      { key: 'tags', label: 'Tags', render: tagChips },
    ],
  }) : h('p', { class: 'muted', style: 'padding:0 var(--sp-5)' }, 'No bets match these filters.'));
  if (el.drawerSlug !== sel || !open) el.drawer.replaceChildren(open ? betDrawer(ctx, open, theta) : '');
  el.drawerSlug = open ? sel : null;
}

// P&L calendar (dashboard.md §3): one month, weeks from Sunday, a week column; each trading day (6 AM to 6 AM) shaded by
// its net after fees over the bets that match every filter but the range and the day selection. Stop icon = the day
// the daily loss limit stopped you (logged guardrail events, since limits change over time).
function drawCal(ctx) {
  if (!el.cal) return;
  const now = ctx.now(), today = fmt.dayKey(now), month = cal.month ?? today.slice(0, 7);
  const byDay = Map.groupBy(betsOf(ctx, { ...f, range: 'all', days: null }, now), dayOf);
  const stops = new Map();
  for (const e of ctx.data.events) {
    if (e.kind !== 'rule' || e.ruleId !== 'loss_limit' || e.severity !== 'stop') continue;
    const k = fmt.dayKey(e.ts);
    if (!stops.has(k) || e.ts < stops.get(k)) stops.set(k, e.ts);
  }
  const [y, mo] = month.split('-').map(Number), mName = MONTHS[mo - 1], mShort = mName.slice(0, 3);
  const first = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay(), nDays = new Date(Date.UTC(y, mo, 0)).getUTCDate(), prevDays = new Date(Date.UTC(y, mo - 1, 0)).getUTCDate();
  const keyOf = (d) => `${month}-${String(d).padStart(2, '0')}`;
  const days = new Map();
  for (let d = 1; d <= nDays; d++) { const k = keyOf(d), xs = byDay.get(k); if (xs) days.set(k, dayStats(xs, k)); }
  const dv = [...days.values()], mNet = dv.reduce((a, d) => a + d.net, 0);
  const ups = dv.filter((d) => toneOf(d.net) === 'gain').length, downs = dv.filter((d) => toneOf(d.net) === 'loss').length;
  const stopN = [...stops.keys()].filter((k) => k.startsWith(month)).length;
  const abs = dv.map((d) => Math.abs(d.net)).sort((a, b) => a - b), S = Math.max(2, Math.round(abs[Math.floor(abs.length * 0.9)] ?? 2));
  const months = [...new Set([...byDay.keys()].map((k) => k.slice(0, 7)))].concat(today.slice(0, 7)).sort();
  const prev = months.filter((m) => m < month).at(-1), next = months.find((m) => m > month);
  const go = (m) => { cal.month = m; keepFocus(el.cal, () => drawCal(ctx)); };
  const chev = (deg, flip) => h('span', { style: `display:inline-flex;transform:${flip ? 'scaleX(-1)' : `rotate(${deg}deg)`}` }, icon('chevron', { size: 14 }));
  const plural = (n, w) => `${n} ${n === 1 ? w : `${w}s`}`;
  const facts = dv.length ? `${plural(dv.length, 'day')} traded: ${ups} made money, ${downs} lost.${stopN ? ` ${plural(stopN, 'day')} hit your daily loss limit.` : ''}` : 'No days traded.';
  const head = h('div', { class: 'cal-head' },
    h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'Previous month', disabled: !prev, onclick: () => go(prev) }, chev(0, true)),
    h('span', { class: 'mo' }, `${mName} ${y}`),
    h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'Next month', disabled: !next, onclick: () => go(next) }, chev(0)),
    h('span', { class: ['mnet num', toneOf(mNet)], 'data-tip': `${mName}\nNet after fees for the bets that match your filters.` }, fmt.money(mNet)),
    h('span', { class: 'cal-facts num' }, facts),
    dv.length > 0 && h('span', { class: 'lgd num', 'data-tip': 'Day color\nA deeper shade means a bigger win or loss that day, after fees.' }, fmt.money(-S, { dp: 0 }), h('i'), fmt.money(S, { dp: 0 })),
    h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': cal.folded ? 'Show the whole month' : 'Fold to one row', 'aria-expanded': String(!cal.folded), 'data-k': 'fold',
      onclick: () => { cal.folded = !cal.folded; keepFocus(el.cal, () => drawCal(ctx)); } }, chev(cal.folded ? 90 : -90)));

  const pick = (id, label, keys, on = cal.sel === id) => {
    if (on) { cal.sel = null; Object.assign(f, { days: null, daysLabel: null }); } else { cal.sel = id; Object.assign(f, { days: keys, daysLabel: label }); }
    refilter(ctx);
  };
  const sel = new Set(f.days ?? []);
  const said = (tip) => tip.replace('\n', ': ').replaceAll('\n', ' '); // a tip as the button's accessible name
  const weeks = [];
  for (let w = 0; w < Math.ceil((first + nDays) / 7); w++) {
    const cells = [], keys = [];
    let wNet = 0, wBets = 0, wDays = 0;
    for (let c = 0; c < 7; c++) {
      const dn = w * 7 + c - first + 1, k = keyOf(dn), d = days.get(k), stop = stops.get(k);
      const top = (...x) => h('div', { class: 't num' }, dn, k === today && h('i', { class: 'td', role: 'img', 'aria-label': 'today' }), stop && icon('stop', { size: 12 }), ...x);
      if (dn < 1 || dn > nDays) { cells.push(h('div', { class: 'cd out' }, h('div', { class: 't num' }, dn < 1 ? prevDays + dn : dn - nDays))); continue; }
      if (k > today) { cells.push(h('div', { class: 'cd fut' }, top())); continue; }
      keys.push(k);
      const stopT = stop ? `\nHit your daily loss limit at ${fmt.clock(stop)}.` : '';
      if (!d) { cells.push(h('div', { class: 'cd emp', 'data-tip': `${dayLabel(k)}\nNo bets.${stopT}` }, top())); continue; }
      wNet += d.net; wBets += d.bets; wDays++;
      // a day whose bets are all still open has no result yet: say so, not "$0.00"
      // pressed: picked here, or one of the days a Stats click-through selected (no calendar pick then)
      const none = d.open === d.bets, ht = heat(d.net, S, 0.005), on = cal.sel === k || (!cal.sel && sel.has(k));
      const tip = `${dayLabel(k)}\n${none ? `${nBets(d.bets)}, not finished yet.` : `Net ${fmt.money(d.net)} after ${nosign(d.feesDone)} in fees · ${nBets(d.bets)}, ${d.wins} made money.`}${stopT}`;
      cells.push(h('button', {
        type: 'button', class: ['cd bet heat', ht.cls, ht.deep && 'deep', sel.has(k) && 'sel'], style: `--t:${ht.t.toFixed(3)}`, 'aria-pressed': String(on),
        'data-tip': tip, 'aria-label': said(tip),
        onclick: () => pick(k, dayLabel(k), [k], on),
      }, top(), h('div', { class: 'b' }, h('b', { class: 'num' }, none ? 'Open' : fmt.money(d.net)), h('span', { class: 'num' }, nBets(d.bets)))));
    }
    const lo = Math.max(1, w * 7 - first + 1), hi = Math.min(nDays, w * 7 - first + 7), label = `${mShort} ${lo}${hi > lo ? `–${hi}` : ''}`, wid = `w${keyOf(lo)}`;
    const now1 = keys.includes(today), wTip = wDays ? `Week of ${label}\nNet ${fmt.money(wNet)} · ${plural(wDays, 'day')}, ${nBets(wBets)}.` : `Week of ${label}\nNo bets.`;
    const wk = !keys.length ? h('div') // a week still to come
      : h(wDays ? 'button' : 'div', {
        type: wDays ? 'button' : null, class: ['wk', cal.sel === wid && 'sel'], 'aria-pressed': wDays ? String(cal.sel === wid) : null,
        'data-tip': wTip, 'aria-label': wDays ? said(wTip) : null,
        onclick: wDays ? () => pick(wid, label, keys) : null,
      }, h('div', { class: 't num' }, wDays ? `${plural(wDays, 'day')} · ${nBets(wBets)}${now1 ? ' so far' : ''}` : ''), wDays ? h('b', { class: ['num', toneOf(wNet)] }, fmt.money(wNet)) : '');
    weeks.push({ cells, wk, keys, wDays });
  }
  // folded: the selected week, else this week, else the last week with bets
  const shown = !cal.folded ? weeks : [weeks.find((x) => x.keys.some((k) => sel.has(k))) ?? weeks.find((x) => x.keys.includes(today)) ?? weeks.findLast((x) => x.wDays) ?? weeks[0]];
  el.cal.replaceChildren(head, h('div', { class: ['cal-grid', shown.some((x) => x.keys.some((k) => sel.has(k))) && 'has-sel'], role: 'group', 'aria-label': `${mName} ${y}, net after fees by day` },
    [...WD, 'Week'].map((w) => h('span', { class: 'wd' }, w)), shown.map((x) => [x.cells, x.wk])));
}

// "won" would count profitable sells against a hold-to-close break-even, so the line says "profitable" and puts the
// fees beside the loss instead (all-in stays in the drawer).
function drawSummary(ctx, list, done) {
  const gross = done.reduce((a, b) => a + b.gross, 0), fees = done.reduce((a, b) => a + b.fees, 0), net = gross - fees, n = done.length;
  const won = done.filter((b) => b.pnl > 0).length;
  const today = fmt.dayKey(ctx.now());
  const exportJson = () => download(`betterbet-journal-${today}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), bets: list, fills: ctx.data.fills,
    resolutions: ctx.data.resolutions, results: ctx.data.results, events: ctx.data.events, tags: ctx.data.tags, snipes: ctx.data.snipes }, null, 1), 'application/json');
  const scope = [f.days ? f.daysLabel : SCOPE[f.range], f.only?.label].filter(Boolean).join(' · ');
  el.summary.replaceChildren(
    h('div', { class: 'summary' },
      trio(gross, fees, net, 'lead'),
      h('span', { class: 'scope num' }, h('b', {}, scope), ` · ${nBets(n)}${n ? ` · ${fmt.pct(won / n)} made money` : ''}`,
        list.length > n && h('span', { class: 'dim' }, ` · ${list.length - n} open`)),
      h('div', { class: 'exports' },
        button({ label: 'Export CSV', onClick: () => download(`betterbet-journal-${today}.csv`, toCsv(list), 'text/csv') }),
        button({ label: 'Export JSON', onClick: exportJson }))));
}

function betDrawer(ctx, b, theta) {
  const m = b.market;
  const result = b.pnl == null ? h('span', { class: 'muted' }, CLOSED[b.closedBy])
    : h('span', { class: toneOf(b.pnl) }, `${{ loss: 'lost', gain: 'won', zero: 'even' }[toneOf(b.pnl)]} ${fmt.money(b.pnl)}`);
  const buys = b.fills.filter((x) => x.action === 'buy' && x.side === b.side), bq = buys.reduce((a, x) => a + x.qty, 0);
  const feePer = bq ? buys.reduce((a, x) => a + x.fee, 0) / bq : fee(b.entry, theta);
  const title = [
    h('div', { class: 't1' }, m ? `${marketLabel(b)} · ${fmt.timeRange(m.start, m.end)} ${fmt.ZONE}` : b.slug),
    h('div', { class: 't2' }, m && h('span', { class: 'muted' }, `${fmt.date(m.start * 1000)} ·`), sideIcon(b.side), result),
  ];
  const saveTags = async (tags) => {
    const row = { slug: b.slug, tags, note: ctx.data.tags.find((t) => t.slug === b.slug)?.note ?? '' };
    if (!DEV) await put('tags', row);
    ctx.data.tags = [...ctx.data.tags.filter((t) => t.slug !== b.slug), row];
    b.tags = tags;
    drawResults(ctx);
  };
  const auto = (b.auto || []).filter((t) => TAG_LABEL[t]);
  return drawer({
    title, overlay: true, onClose: () => ctx.go('#journal'),
    body: [
      h('p', { class: 'entry-line num' }, 'Entry ', h('b', {}, fmt.cents(b.entry, { dp: 0 })), ' · fee ', h('b', {}, fmt.cents(feePer, { dp: 1 })),
        ' · ', h('span', { class: 'has-tip', 'data-tip': 'All-in price\nPrice plus fee, per share. Held to the close, a bet must win this often to break even: 57¢ all-in = 57% of the time.' }, 'all-in'),
        ' ', h('b', {}, fmt.cents(b.entry + feePer, { dp: 1 }))),
      h('h3', { class: 'micro sub-head' }, `Fills · ${b.fills.length}`),
      h('div', { class: 'tbl-wrap' }, table({
        caption: 'Fills', rows: b.fills, rowKey: (x) => x.ts,
        columns: [
          { key: 'ts', label: 'Time', render: (x) => h('span', { class: 'num' }, fmt.clock(x.ts)) },
          { key: 'side', label: 'Side', render: (x) => sideIcon(x.side) },
          { key: 'action', label: 'Action', render: (x) => (x.action === 'buy' ? 'Buy' : 'Sell') },
          { key: 'price', label: 'Price', num: true, render: (x) => fmt.cents(x.price) },
          { key: 'qty', label: 'Qty', num: true, render: (x) => fmt.qty(x.qty) },
          { key: 'fee', label: 'Fee', num: true, render: (x) => nosign(x.fee) },
          { key: 'taker', label: 'Type', render: (x) => (x.taker ? 'Taker' : 'Maker') },
        ],
      })),
      b.pnl != null ? trio(b.gross, b.fees, b.pnl) : h('p', { class: 'muted', style: 'margin-top:var(--sp-5)' }, `Open · fees so far ${nosign(b.fees)}`),
      h('h3', { class: 'micro sub-head' }, 'Auto tags'),
      auto.length ? h('div', { class: 'chips' }, auto.map((t) => chip(TAG_LABEL[t], { tone: WARN_TAGS.includes(t) && 'warn', tip: TAG_TIP[t] }))) : h('p', { class: 'muted' }, 'None'),
      h('h3', { class: 'micro sub-head' }, 'Your tags'),
      segmented({ multi: true, label: 'Your tags', options: MANUAL.map((t) => ({ value: t, label: TAG_LABEL[t], tip: TAG_TIP[t] })), value: b.tags, onChange: saveTags }),
    ],
  });
}
