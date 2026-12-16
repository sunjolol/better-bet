// Tilt & habits (#tilt): what tilt cost, how fast the user goes back in, cost by tag, setups grid, override log (spec C2).
import { h, card, button, segmented, empty, table, icon, toneOf, heat, limit, money, units, TAG_LABEL, TAG_TIP, eventView, noKeyCard, needsKey } from '../ui.js';
import { fit, gapHist, heatmap } from '../charts.js';
import { tagBets, costOfTilt, gapStats, setupStats, suggestLimits } from '../../engine/stats.js';
import { sinceDays } from '../data.js';

const { fmt } = globalThis;
const MIN_N = 20;
const RANGES = [{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: 'all', label: 'All time' }];
const TAGS = ['afterLimit', 'afterStreak', 'revenge', 'fast', 'cheap', 'late'];
const TAG_ROW = { afterLimit: 'after limit', afterStreak: 'after streak', cheap: 'cheap (≤35¢)' };
let el = null, range = 'all', setupTab = 'btc-5m';

export function mount(root, ctx) {
  el = { root };
  ctx.head.tools.append(segmented({ label: 'Range', options: RANGES, value: range, onChange: (v) => { range = v; build(ctx); } }));
  build(ctx);
}

export function update(ctx, what) {
  if (el?.root.isConnected && (what === 'data' || what === 'settings')) build(ctx);
}

function build(ctx) {
  const bets = ctx.data.bets, done = bets.filter((b) => b.pnl != null);
  if (needsKey(ctx)) return el.root.replaceChildren(noKeyCard(ctx));
  if (done.length < MIN_N) {
    return el.root.replaceChildren(card({ cls: 'blank', body: empty({ text: `The tilt report needs ${MIN_N} bets. You have ${done.length}.`, action: { label: 'Open journal', onClick: () => ctx.go('#journal') } }) }));
  }
  const from = range === 'all' ? 0 : sinceDays(ctx.now(), range === '7d' ? 7 : 30);
  const limits = ctx.settings.limits, L = limits.lossLimit ?? suggestLimits(bets).lossLimit, N = limits.stopAfterLosses;
  // Card 1 always uses a limit: the user's, else the suggested one (spec C2)
  const tagged = L === limits.lossLimit ? bets : tagBets(bets, { ...limits, lossLimit: L });
  el.root.replaceChildren(
    afterCard(ctx, `After the day was down ${L == null ? '…' : limit(L)}`, 'Bets past the day\'s limit\nBets placed while that day\'s finished bets were down this much or more. The big number is what those bets made or lost, after fees.', L == null ? null : costOfTilt(tagged, 'afterLimit', from).tagged,
      limits.lossLimit != null ? 'What your limit would have saved' : L != null ? [`What a ${limit(L)} limit would have saved · `, setLink(ctx)] : ['Set a daily loss limit to see this · ', setLink(ctx)]),
    afterCard(ctx, `After ${N - 1}+ losses in a row`, `Bets after a losing streak\nBets placed after ${N - 1}+ losses in a row in the same session, one short of your Stop at ${N} losses. The big number is what those bets made or lost, after fees.`, costOfTilt(tagged, 'afterStreak', from).tagged, 'Within one session'),
    gapsCard(tagged.filter((b) => b.t0 >= from)),
    tagsCard(tagged, from),
    setupsCard(tagged.filter((b) => b.t0 >= from)),
    logCard(ctx, from));
}

const setLink = (ctx) => button({ label: 'Set', kind: 'link', onClick: () => ctx.go('#settings') });
const stats = (c) => `${fmt.num(c.n)} bets · ${fmt.pct(c.winRate)} won · fees ${fmt.money(c.fees, { sign: false })}`;

function afterCard(ctx, title, tip, c, foot) {
  return card({ title, tip, span: 4, cls: 'stretch', body: [
    h('div', { class: ['big num', c && toneOf(c.net)] }, c ? units(fmt.money(c.net)) : fmt.DASH),
    h('div', { class: 'kpi-sub num' }, c ? (c.n ? stats(c) : 'No bets so far') : 'No limit to measure against'),
    h('div', { class: 'kpi-foot' }, foot)] });
}

function gapsCard(bets) {
  const g = gapStats(bets), med = g.afterLoss.median, secs = (x) => (x == null ? fmt.DASH : `${fmt.num(Math.round(x))}s`);
  return card({ title: 'How fast you go back in', tip: 'Time to your next bet\nSeconds from a bet ending to your next bet in the same session, after a loss and after a win. Short waits after a loss are where revenge bets start.', span: 4, cls: 'stretch', body: [
    h('div', { class: 'big num' }, med == null ? fmt.DASH : [fmt.num(Math.round(med)), h('span', { class: 'unit cent' }, 's')]), // a trailing unit sits on the baseline, like ¢
    h('div', { class: 'kpi-sub num' }, `median wait after a loss · ${secs(g.afterWin.median)} after a win`),
    fit(h('div', { style: 'margin-top:var(--sp-4)' }), (width) => gapHist({ width, rows: [
      { label: 'after a loss', values: g.afterLoss.gaps, median: g.afterLoss.median, cls: 'bar-loss' },
      { label: 'after a win', values: g.afterWin.gaps, median: g.afterWin.median, cls: 'bar-count' }] }))] });
}

// Diverging bars: net after fees from a zero axis; losses grow left with the fees (hatched) at their outer end, a tag
// that made money grows right in neutral grey, not praised. Thin samples (n < 20) are hollow and never ranked above
// solid ones.
function tagsCard(tagged, from) {
  const manual = tagged.map((b) => ({ ...b, auto: b.tags }));
  const rows = [
    ...TAGS.map((t) => ({ t, label: TAG_ROW[t] ?? TAG_LABEL[t], c: costOfTilt(tagged, t, from).tagged })), // t: the tag, for its hover
    ...['planned', 'impulse', 'tilt'].map((t) => ({ t, label: `tagged ${t}`, c: costOfTilt(manual, t, from).tagged })),
  ].filter((r) => r.c.n > 0).sort((a, b) => (a.c.n < MIN_N) - (b.c.n < MIN_N) || a.c.net - b.c.net);
  const maxLoss = Math.max(0, ...rows.map((r) => -r.c.net)), maxGain = Math.max(0, ...rows.map((r) => r.c.net));
  const span = maxLoss + maxGain || 0.01, x0 = maxLoss / span; // zero axis, as a share of the bar column
  const head = ['Tag', 'Net after fees', '', 'Bets', 'Won', 'Fees'].map((t, i) => h('span', { class: ['micro th', i > 1 && 'num'] }, t));
  const body = rows.flatMap(({ t, label, c }) => {
    const thin = c.n < MIN_N, w = (Math.abs(c.net) / span) * 100, feePart = c.net < 0 ? Math.min(c.fees, -c.net) / -c.net : 0;
    const bar = c.net < 0
      ? h('span', { class: ['bar', thin && 'hollow'], style: `right:${(1 - x0) * 100}%;width:${w}%` }, h('span', { class: 'fee-hatch', style: `width:${feePart * 100}%` }), h('span', { class: 'rest', style: 'flex:1' }))
      : h('span', { class: ['bar pos', thin && 'hollow'], style: `left:${x0 * 100}%;width:${w}%` });
    const tip = `${label}\n${fmt.num(c.n)} bets · ${fmt.pct(c.winRate)} won\nNet after fees ${fmt.money(c.net)}${c.net < 0 ? `, fees ${fmt.money(Math.min(c.fees, -c.net), { sign: false })} of it` : ''}`
      + (thin ? `\nFewer than ${MIN_N} bets: not enough to rank` : '');
    return [
      h('span', { class: 'lbl', 'data-tip': TAG_TIP[t] }, label),
      h('span', {}, h('span', { class: 'tb', 'data-tip': tip }, bar)),
      h('span', { class: ['num', c.net < 0 ? 'loss' : 'muted'] }, fmt.money(c.net)),
      h('span', { class: 'num' }, thin ? h('span', { class: 'dim' }, `${fmt.num(c.n)} (few)`) : fmt.num(c.n)),
      h('span', { class: 'num muted' }, fmt.pct(c.winRate)),
      h('span', { class: 'num muted' }, fmt.money(c.fees, { sign: false })),
    ];
  });
  return card({ title: 'Cost of tilt by tag', span: 8, cls: 'stretch',
    actions: h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'sw-loss' }), 'net loss'), h('span', {}, h('i', { class: 'sw-fee fee-hatch' }), 'fees inside it')),
    body: [rows.length ? h('div', { class: 'tagbars', style: `--x0:${x0}` }, head, body) : h('p', { class: 'muted' }, 'No tagged bets in this range.'),
      h('p', { class: 'card-note' }, 'Ranked by net after fees, worst first. Hollow bars have fewer than 20 bets.')] });
}

// the buckets are lib/journal.js setupOf
const PRICES = [{ key: 'cheap', label: 'cheap ≤35¢', tip: 'Cheap side\nBought at 35¢ or less.' }, { key: 'coinflip', label: 'coin flip', tip: 'Coin flip\nBought between 35¢ and 65¢.' },
  { key: 'favorite', label: 'favorite ≥65¢', tip: 'Favorite\nBought at 65¢ or more.' }];
const TIMES = [{ key: 'early', label: 'early', tip: 'Early\nBought in the first third of the window: the first 1:40 of a 5m window, the first 5:00 of a 15m.' },
  { key: 'middle', label: 'middle', tip: 'Middle\nBought in the middle third of the window.' },
  { key: 'late', label: 'late', tip: 'Late\nBought in the last third of the window: the final 1:40 of a 5m window, the final 5:00 of a 15m.' }];

function setupsCard(bets) {
  const st = setupStats(bets), tabs = Object.keys(st).sort();
  if (!tabs.length) return card({ title: 'Your bets by price and timing', span: 4, cls: 'stretch', body: h('p', { class: 'muted' }, 'No crypto bets in this range.') });
  if (!tabs.includes(setupTab)) setupTab = tabs.includes('btc-5m') ? 'btc-5m' : tabs[0];
  const box = h('div', { class: 'setups-map' });
  const draw = () => {
    const grid = st[setupTab] ?? {}, max = Math.max(...Object.values(grid).map((c) => Math.abs(c.net)), 0.01);
    box.replaceChildren(fit(h('div'), (width) => heatmap({
      width, rows: PRICES, cols: TIMES, labelW: 96, cellH: 64, emptyText: 'No bets in this range',
      cell: (r, c) => {
        const v = grid[`${r.key}-${c.key}`];
        return v && { ...v, text: fmt.money(v.net), sub: `${fmt.num(v.n)} ${v.n === 1 ? 'bet' : 'bets'}`,
          tip: `${r.label} · bought ${c.label}\n${fmt.num(v.n)} ${v.n === 1 ? 'bet' : 'bets'} · net after fees ${fmt.money(v.net)}\nAbout ${fmt.money(v.net / v.n)} a bet${v.n < MIN_N ? `\nFewer than ${MIN_N} bets: too few to read much into` : ''}` };
      },
      fillOf: (v) => ({ ...heat(v.net, max, 0.005), dashed: v.n < MIN_N }),
    })));
  };
  draw();
  const label = (k) => { const [a, hz] = k.split('-'); return `${a.toUpperCase()} ${hz}`; };
  return card({ title: 'Your bets by price and timing', span: 4, cls: 'stretch',
    actions: tabs.length > 1 && segmented({ label: 'Market', options: tabs.map((k) => ({ value: k, label: label(k) })), value: setupTab, onChange: (v) => { setupTab = v; draw(); } }),
    body: [box, h('p', { class: 'card-note' }, `${tabs.length > 1 ? '' : `${label(setupTab)} · `}Net after fees by the price you paid and when in the window you bought. Deeper color = bigger win or loss; dashed outline = fewer than ${MIN_N} bets.`)] });
}

function logCard(ctx, from) {
  const rows = ctx.data.events
    .filter((e) => e.ts >= from && (e.kind === 'override' || e.kind === 'break' || e.kind === 'limitChange' || (e.kind === 'rule' && e.severity === 'stop')))
    .sort((a, b) => b.ts - a.ts).map((e) => ({ e, v: eventView(e) }));
  return card({ title: 'Overrides & guardrail log', span: 12, body: rows.length ? h('div', { class: 'tbl-wrap' }, table({
    caption: 'Overrides and guardrail log', rows, rowKey: (r) => r.e.id,
    columns: [
      { key: 'ts', label: `Time (${fmt.ZONE})`, render: ({ e }) => h('span', { class: 'num' }, `${fmt.date(e.ts)} ${fmt.clock(e.ts)}`) },
      { key: 'what', label: 'Event', render: ({ v }) => h('span', { class: 'fact' }, h('span', { class: `t-${v.tone}` }, icon(v.icon)), v.what) },
      { key: 'action', label: 'What happened', render: ({ v }) => h('span', { class: 'num' }, v.action) },
      { key: 'net', label: 'Net then', num: true, render: ({ v }) => (v.net == null ? h('span', { class: 'dim' }, fmt.DASH) : money(v.net)) },
    ],
  })) : h('p', { class: 'muted' }, 'No Stops, overrides or limit changes in this range.') });
}
