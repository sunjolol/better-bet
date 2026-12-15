// Journal (#journal, #journal/<slug>): filters, gross/fees/net summary, sortable bet table, drawer with fills and tags,
// CSV/JSON export (spec C2).
import { h, card, button, chip, table, drawer, segmented, empty, toneOf, money, sideIcon, marketLabel, tagChips, trio, TAG_LABEL, TAG_TIP, WARN_TAGS, noKeyCard, needsKey } from '../ui.js';
import { put } from '../../engine/db.js';
import { fee } from '../../lib/math.js';
import { DEV, filterBets, toCsv, download, thetaOf } from '../data.js';

const { fmt } = globalThis;
const f = { range: '30d', asset: 'all', horizons: [], outcomes: [], closedBy: [], tags: [] };
let el = null, sort = { key: 'time', dir: 'desc' };
const nosign = (v) => fmt.money(v, { sign: false });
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
  el.root.replaceChildren(filters(ctx), card({ body: el.summary }), card({ body: el.table }), el.drawer);
  drawResults(ctx);
  reveal();
}

// A deep link (#journal/slug) opens with its row in view; a row already on screen does not move.
const reveal = () => el.table?.querySelector('tr[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });

function filters(ctx) {
  const bets = ctx.data.bets, redraw = () => drawResults(ctx);
  const assets = [...new Set(bets.map((b) => b.market?.asset ?? 'other'))].sort((a, b) => (a === 'other') - (b === 'other') || a.localeCompare(b));
  const horizons = ['5m', '15m', '1h'].filter((hz) => bets.some((b) => b.market?.horizon === hz));
  const tags = Object.keys(TAG_LABEL).filter((t) => t !== 'taker' && bets.some((b) => b.auto?.includes(t) || b.tags.includes(t)));
  const multi = (key, options) => segmented({ multi: true, label: key, options, value: f[key], onChange: (v) => { f[key] = v; redraw(); } });
  const sel = h('select', { class: 'sel', 'aria-label': 'Asset', onchange: (e) => { f.asset = e.target.value; redraw(); } },
    [['all', 'All assets'], ...assets.map((a) => [a, a === 'other' ? 'Other markets' : a.toUpperCase()])].map(([v, label]) => h('option', { value: v, selected: f.asset === v }, label)));
  const group = (label, ctl) => h('div', { class: 'filter' }, h('span', { class: 'micro' }, label), ctl);
  return h('div', { class: 'filters' },
    group('Range', segmented({ label: 'Range', options: [['today', 'Today'], ['7d', '7d'], ['30d', '30d'], ['all', 'All']].map(([value, label]) => ({ value, label })), value: f.range, onChange: (v) => { f.range = v; redraw(); } })),
    group('Asset', sel),
    horizons.length > 1 && group('Window', multi('horizons', horizons.map((hz) => ({ value: hz, label: hz })))),
    group('Outcome', multi('outcomes', [{ value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }])),
    group('Closed by', multi('closedBy', [{ value: 'sold', label: 'Sold', tip: 'Sold\nSold out before the window closed. A sale can add a second fee.' },
      { value: 'held', label: 'Held', tip: 'Held\nKept to the close, even if part was sold first. Settled at $1 or $0 a share, with no fee at the close.' }])),
    tags.length > 0 && group('Tags', multi('tags', tags.map((t) => ({ value: t, label: TAG_LABEL[t], tip: TAG_TIP[t] })))));
}

function drawResults(ctx) {
  if (!el.table) return;
  const now = ctx.now(), list = filterBets(ctx.data.bets, f, now), done = list.filter((b) => b.pnl != null), theta = thetaOf(ctx.state, ctx.data.fills);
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

// "won" would count profitable sells against a hold-to-close break-even, so the line says "profitable" and puts the
// fees beside the loss instead (all-in stays in the drawer).
function drawSummary(ctx, list, done) {
  const gross = done.reduce((a, b) => a + b.gross, 0), fees = done.reduce((a, b) => a + b.fees, 0), net = gross - fees, n = done.length;
  const won = done.filter((b) => b.pnl > 0).length;
  const today = fmt.dayKey(ctx.now());
  const exportJson = () => download(`updown-journal-${today}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), bets: list, fills: ctx.data.fills,
    resolutions: ctx.data.resolutions, results: ctx.data.results, events: ctx.data.events, tags: ctx.data.tags, snipes: ctx.data.snipes }, null, 1), 'application/json');
  el.summary.replaceChildren(
    h('div', { class: 'summary' },
      trio(gross, fees, net),
      h('span', { class: 'facts-line num' }, `${fmt.num(n)} bets · ${fmt.pct(n ? won / n : null)} made money`,
        list.length > n && h('span', { class: 'dim' }, ` · ${list.length - n} open`)),
      h('div', { class: 'exports' },
        button({ label: 'Export CSV', onClick: () => download(`updown-journal-${today}.csv`, toCsv(list), 'text/csv') }),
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
