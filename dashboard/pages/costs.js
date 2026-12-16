// Costs & execution (#costs): what the fees did to the result, fee KPIs, fee share by entry price, gross vs fees by day,
// by-entry-price table (spec C2). Money figures are over completed bets, like the Journal.
import { h, card, kpi, segmented, table, money, toneOf, stackBar, marketLabel, noKeyCard, needsKey, dayNoon } from '../ui.js';
import { fit, scatter, barChart } from '../charts.js';
import { daySeries, effectiveTheta, quantile } from '../../engine/stats.js';
import { fee } from '../../lib/math.js';
import { sinceDays } from '../data.js';

const { fmt } = globalThis;
const RANGES = [{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: 'all', label: 'All time' }];
const DAYS = { '7d': 7, '30d': 30 };
// 35¢ counts as cheap and 65¢ as favorite, as in the tags; ±1e-9 because entry = cost/qty can land a hair off the cent
const E = 1e-9, BUCKETS = [[0, 0.2, '0–20¢'], [0.2, 0.35 + E, '20–35¢'], [0.35 + E, 0.65 - E, '35–65¢'], [0.65 - E, 0.8, '65–80¢'], [0.8, 1.01, '80–100¢']];
const nosign = (v) => fmt.money(v, { sign: false });
const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
let el = null, range = '30d';

export function mount(root, ctx) {
  el = { root };
  ctx.head.tools.append(segmented({ label: 'Range', options: RANGES, value: range, onChange: (v) => { range = v; build(ctx); } }));
  build(ctx);
}

export function update(ctx, what) {
  if (el?.root.isConnected && (what === 'data' || what === 'settings')) build(ctx);
}

function build(ctx) {
  if (needsKey(ctx)) return el.root.replaceChildren(noKeyCard(ctx));
  const now = ctx.now(), from = DAYS[range] ? sinceDays(now, DAYS[range]) : 0;
  const bets = ctx.data.bets.filter((b) => b.t0 >= from), fin = bets.filter((b) => b.pnl != null), done = fin.filter((b) => b.entry != null);
  const fills = ctx.data.fills.filter((x) => x.ts >= from), takers = fills.filter((x) => x.taker).length, takerShare = fills.length ? takers / fills.length : null;
  const theta = (ctx.state?.theta ?? effectiveTheta(ctx.data.fills)).value, mid = quantile(done.map((b) => b.entry), 0.5);
  const fees = sum(fin, (b) => b.fees), stake = sum(fin, (b) => b.cost);
  el.root.replaceChildren(...[
    fin.length && leakCard(sum(fin, (b) => b.gross), fees, takerShare, takers, fills.length),
    h('div', { class: 'kpis k2' }, // the total fees and the share that paid a fee are in the headline above
      kpi({ label: 'Fee share of stake', value: fmt.pct(stake ? fees / stake : null, 1), sub: `of ${nosign(stake)} staked · ${range === 'all' ? 'all time' : `last ${DAYS[range]} trading days`}` }),
      kpi({ label: 'Fee per share', value: mid == null ? fmt.DASH : fmt.cents(fee(mid, theta), { dp: 1 }), sub: `at your typical entry, ${fmt.cents(mid, { dp: 0 })} · fee rate ${fmt.pct(theta, 1)}` })),
    feeCurveCard(done, theta),
    byDayCard(bets, now),
    bucketCard(done, theta)].filter(Boolean));
}

// The headline: what the fees did to the result before fees.
function leakCard(gross, fees, takerShare, takers, fills) {
  const x = fees / -gross; // fees as a multiple of the loss before fees
  const fee = h('span', { class: 'hero-fee' }, nosign(fees)); // themes may color the fee figure
  const head = toneOf(gross) === 'loss' ? ['Fees ', fee, ' = ', h('span', { class: 'hero-x' }, `${x >= 2 ? Math.round(x) : x.toFixed(1)}×`), ' your loss before fees']
    : ['Fees ', fee, ' turned ', money(gross), ' before fees into ', money(gross - fees)];
  return card({ span: 12, body: [h('div', { class: 'hero-line num' }, head), stackBar(gross, fees),
    h('p', { class: 'card-note' }, `${fmt.pct(takerShare, 1)} of your trades (${fmt.num(takers)} of ${fmt.num(fills)}) paid the fee. Limit orders that wait on the book pay $0.`)] });
}

// fee as a share of the stake: Θ·(1−p) for one taker buy; dots add any exit fees the bet paid
function feeCurveCard(done, theta) {
  const pts = done.filter((b) => b.cost > 0).map((b) => ({ x: b.entry, y: b.fees / b.cost,
    tip: `${marketLabel(b)} · ${fmt.date(b.t0)} ${fmt.clock(b.t0)}\nBought at ${fmt.cents(b.entry, { dp: 0 })} · staked ${nosign(b.cost)}\n`
      + `Fees ${nosign(b.fees)} = ${fmt.pct(b.fees / b.cost, 1)} of the stake (${b.closedBy === 'sold' ? 'buy and sell' : b.exit === 'part sold' ? 'buy, part sold, rest held to the close' : 'buy only, held to the close'})` }));
  const at = (p) => `${fmt.cents(p, { dp: 0 })}: ${fmt.pct(theta * (1 - p), 1)}`;
  const ys = pts.map((p) => p.y).sort((a, b) => a - b), p98 = ys[Math.floor(ys.length * 0.98)] ?? 0;
  const yMax = Math.min(0.3, Math.max(0.1, Math.ceil(p98 * 50) / 50));
  return card({ title: 'What the fee costs at each price', span: 6, cls: 'stretch',
    actions: h('div', { class: 'legend' }, h('span', {}, 'line = the fee on one buy'), h('span', {}, 'dots = your bets')),
    body: fit(h('div', { class: 'chart-box' }), (width) => scatter({ width, height: 280, points: pts, curve: (x) => theta * (1 - x), yMax,
      curveTip: `Fee on one taker buy\nBuying at the ask costs this share of the stake: ${[0.3, 0.5, 0.7].map(at).join(' · ')}. Selling before the close adds a second fee, so those dots sit above the line.`,
      band: { x0: 0, x1: 0.35, label: 'your cheap-side habit', tip: 'Cheap side: 35¢ or less\nThe fee takes its biggest share of the stake at these prices.' },
      ref: { y: 0.05, label: '5% of stake', tip: '5% of the stake\nAbove this line, fees eat a large part of any edge.' } })) });
}

function byDayCard(bets, now) {
  const days = daySeries(bets, now, 60).filter((d) => d.done); // completed bets only, like every money figure on this page
  return card({ title: 'Before fees vs fees, by day', span: 6, cls: 'stretch',
    actions: h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'sw-money' }), 'before fees'), h('span', {}, h('i', { class: 'sw-fee fee-hatch' }), 'fees'), h('span', {}, h('i', { class: 'sw-net' }), 'net')),
    body: days.length ? fit(h('div', { class: 'chart-box' }), (width) => barChart({ width, height: 280, groups: days.map((d) => {
      const label = fmt.date(dayNoon(d.day)), open = d.bets - d.done;
      return { label, tick: d.net, tip: `${label} · ${fmt.num(d.done)} completed ${d.done === 1 ? 'bet' : 'bets'}${open ? ` (+${open} still open, not counted)` : ''}\nBefore fees ${fmt.money(d.gross)}\nFees ${nosign(d.feesDone)}\nNet ${fmt.money(d.net)}`,
        bars: [{ value: d.gross, kind: 'money' }, { value: -d.feesDone, kind: 'fee' }] };
    }) })) : h('p', { class: 'muted' }, 'No bets in this range.') });
}

function bucketCard(done, theta) {
  const rows = BUCKETS.map(([lo, hi, label]) => {
    const g = done.filter((b) => b.entry >= lo && b.entry < hi), stake = sum(g, (b) => b.cost), fees = sum(g, (b) => b.fees);
    return { slug: label, label, n: g.length, entry: g.length ? sum(g, (b) => b.entry) / g.length : null, stake, fees,
      share: stake ? fees / stake : null, gross: sum(g, (b) => b.gross), net: sum(g, (b) => b.pnl),
      win: g.length ? g.filter((b) => b.pnl > 0).length / g.length : null, allIn: g.length ? sum(g, (b) => b.entry + fee(b.entry, theta)) / g.length : null };
  });
  const dash = (r, v) => (r.n ? v : h('span', { class: 'dim' }, fmt.DASH));
  return card({ title: 'By entry price', span: 12, body: [h('div', { class: 'tbl-wrap' }, table({
    caption: 'Completed bets by entry price', rows,
    columns: [
      { key: 'label', label: 'Entry price', render: (r) => h('span', { class: 'num' }, r.label) },
      { key: 'n', label: 'Bets', num: true, render: (r) => fmt.num(r.n) },
      { key: 'entry', label: 'Avg entry', num: true, render: (r) => dash(r, fmt.cents(r.entry, { dp: 1 })) },
      { key: 'stake', label: 'Stake', num: true, render: (r) => dash(r, nosign(r.stake)) },
      { key: 'fees', label: 'Fees', num: true, render: (r) => dash(r, nosign(r.fees)) },
      { key: 'share', label: 'Fees % of stake', num: true, render: (r) => dash(r, fmt.pct(r.share, 1)) },
      { key: 'gross', label: 'Before fees', num: true, render: (r) => dash(r, money(r.gross)) },
      { key: 'net', label: 'Net', num: true, render: (r) => dash(r, money(r.net)) },
      { key: 'win', label: 'Made money', num: true, render: (r) => dash(r, fmt.pct(r.win)) },
      { key: 'allIn', label: 'All-in', num: true, render: (r) => dash(r, fmt.cents(r.allIn, { dp: 1 })) },
    ],
  })), h('p', { class: 'card-note' }, 'Completed bets. All-in = average entry plus the fee per share: how often a bet held to the close has to win to break even.')] });
}
