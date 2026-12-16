// Stats (#stats): what your finished crypto bets did, overall and by hour, weekday, entry price and market (specs §6).
// Every bar and row opens its bets in the Journal (journal.js setFilter with a plain-data `only` or `days`).
import { h, card, kpi, segmented, empty, toneOf, noKeyCard, needsKey, dayNoon } from '../ui.js';
import { fit, sliceBars, underwater } from '../charts.js';
import { betStats, slicesBy, PRICE_BUCKETS, dayOf } from '../../engine/stats.js';
import { filterBets } from '../data.js';
import { setFilter } from './journal.js';

const { fmt } = globalThis;
const M = (x, o) => fmt.money(x, o), P = (x, dp = 0, o) => fmt.pct(x, dp, o);
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const hl = (i) => `${i % 12 || 12} ${i < 12 ? 'AM' : 'PM'}`, hName = (i) => `${hl(i)} – ${hl((i + 1) % 24)}`;
const bets = (n) => `${n} ${n === 1 ? 'bet' : 'bets'}`; // no break between the count and its word
const MIN_N = 20;
let range = 'all', el = null; // range survives page switches

const CSS = `
.mm { position: relative; height: 6px; margin-top: 11px; border-radius: 3px; background: var(--bg-3); }
.mm i { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; background: var(--text-3); }
.mm b { position: absolute; top: -5px; width: 2px; height: 16px; margin-left: -1px; border-radius: 1px; background: var(--text-1); }
.mm-l { position: relative; height: 14px; margin-top: 4px; font-size: 10px; line-height: 14px; color: var(--text-3); }
.mm-l span { position: absolute; white-space: nowrap; }
.st-kpis .kpi-sub { white-space: normal; }
.mk { display: grid; grid-template-columns: max-content minmax(48px, 1fr) repeat(3, max-content); column-gap: 14px; align-items: center; }
.mk > span, .mk-row > span { height: 36px; display: flex; align-items: center; white-space: nowrap; }
.mk .num { justify-content: flex-end; }
.mk .th { height: 22px; }
.mk-row { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; align-items: center; cursor: pointer; border-radius: var(--r-sm); }
.mk-row:hover .lbl { text-decoration: underline; text-underline-offset: 3px; }
.mk .tb .bar.thin { opacity: 0.3; }
`;
const sheet = new CSSStyleSheet();
sheet.replaceSync(CSS);

export function mount(root, ctx) {
  if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  el = { root };
  ctx.head.tools.replaceChildren(segmented({ label: 'Range', options: [['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']].map(([value, label]) => ({ value, label })),
    value: range, onChange: (v) => { range = v; draw(ctx); } }));
  draw(ctx);
}

export function update(ctx, what) {
  if (!el?.root.isConnected || what === 'state' || what === 'route') return;
  draw(ctx);
}

// "The average bet is likely −$1.12 to −$0.27." Only for slices with 20+ bets.
const rangeText = (sl) => `The average bet is likely ${M(sl.lo)} to ${M(sl.hi)}${sl.hi < 0 || sl.lo > 0 ? '.' : ', so this could be luck.'}`;
const sliceTip = (head, sl, extra = '') => (sl.n
  ? `${head} · ${bets(sl.n)}\nNet ${M(sl.net)} after ${M(sl.fees, { sign: false })} in fees, ${M(sl.per)} a bet.\n${sl.n < MIN_N ? `Fewer than ${MIN_N} bets: too few to read.` : rangeText(sl)}${extra}`
  : `${head}\nNo bets.`);

// net after fees (gain and loss swatches) and the striped part lost to fees
const legend = () => h('div', { class: 'legend slice-key' },
  h('span', {}, h('i', { class: 'sw-gain' }), h('i', { class: 'sw-loss' }), 'net after fees'),
  h('span', {}, h('i', { class: 'sw-feepart' }), 'part lost to fees'));

function draw(ctx) {
  if (needsKey(ctx)) return el.root.replaceChildren(noKeyCard(ctx));
  const now = ctx.now(), list = filterBets(ctx.data.bets, { range }, now).filter((b) => b.market); // crypto bets only
  const S = betStats(list);
  if (!S.n) return el.root.replaceChildren(card({ cls: 'blank', body: empty({ text: range === 'all' ? 'No finished bets yet. Stats fill in once your first bet ends.' : 'No finished bets in this range.' }) }));
  // a click opens exactly this bar's bets in the Journal, over the same range
  const open = (only) => { setFilter({ range, only }); ctx.go('#journal'); };
  const box = (draw1) => fit(h('div', { class: 'chart-box', style: 'height:240px' }), draw1);
  const bars = (kind, labels, head, extra) => {
    const sl = slicesBy(list, kind);
    return box((width) => sliceBars({ width, slices: sl, labels, tips: sl.map((x, i) => sliceTip(head(i), x, extra)),
      onSlice: (i) => open({ kind, value: sl[i].key, label: head(i) }) }));
  };

  const made = S.made ?? 0, needed = S.needed, left = needed != null ? made < needed : made > 0.5;
  const meter = h('div', {}, h('div', { class: 'mm', role: 'img', 'aria-label': `${P(S.made)} made money; break-even ${P(needed)}` },
    h('i', { style: `width:${made * 100}%` }), needed != null && h('b', { style: `left:${needed * 100}%` })),
  h('div', { class: 'mm-l num', 'aria-hidden': 'true' },
    h('span', { style: `left:${made * 100}%;transform:translateX(${left ? 'calc(-100% - 5px)' : '5px'})` }, 'you'),
    needed != null && h('span', { style: `left:${needed * 100}%;transform:translateX(${left ? '5px' : 'calc(-100% - 5px)'})` }, 'break-even')));
  // the drop's trading days, for its click-through
  const ddDays = S.ddFrom == null ? null : [...new Set(list.filter((b) => b.pnl != null).map(dayOf))].filter((d) => d >= fmt.dayKey(S.ddFrom) && d <= fmt.dayKey(S.ddTo)).sort();
  const dday = (ms) => fmt.date(dayNoon(fmt.dayKey(ms))); // by trading day, as the days it opens and the calendar
  const ddLabel = S.ddFrom == null ? '' : dday(S.ddFrom) === dday(S.ddTo) ? dday(S.ddFrom) : `${dday(S.ddFrom)} – ${dday(S.ddTo)}`;
  const openDrop = () => { setFilter({ range, days: ddDays, daysLabel: ddLabel }); ctx.go('#journal'); };
  const uw = S.uw.length > 1 || S.dd < 0 ? fit(h('div', {
    style: 'height:28px', class: ddDays && 'click', 'data-tip': ddDays && `Biggest drop · ${ddLabel}\nClick to open those days in the Journal.`,
    role: ddDays && 'button', tabindex: ddDays && 0, 'aria-label': ddDays && `Open the biggest drop, ${ddLabel}, in the Journal`,
    onclick: ddDays && openDrop, onkeydown: ddDays && ((e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDrop(); } }),
  }), (width) => underwater({ width, values: S.uw })) : null;

  const kpis = h('div', { class: 'kpis k4 st-kpis' },
    kpi({ label: 'Net after fees', value: M(S.net), tone: toneOf(S.net), sub: `${P(S.staked ? S.net / S.staked : null, 1, { sign: true })} of ${M(S.staked, { sign: false, dp: 0 })} staked`,
      tip: 'Net after fees\nWhat you won minus what you lost, after all fees. The % under it is that net divided by all you staked.' }),
    kpi({ label: 'Per bet', value: M(S.mean), tone: toneOf(S.mean), sub: S.lo == null ? bets(S.n) : `average likely ${M(S.lo)} to ${M(S.hi)} · ${bets(S.n)}`,
      tip: 'Per bet, after fees\nYour average result per bet. The range is where the long-run average likely sits, 90% sure.' }),
    kpi({ label: 'Made money', value: P(S.made), sub: `break-even ${P(needed)} · average win ${M(S.avgWin)}, loss ${M(S.avgLoss)}`, strip: meter, cap: null,
      tip: 'Made money vs break-even\nThe share of your bets that made money, against the share you need to come out even, given your average win and loss.' }),
    kpi({ label: 'Biggest drop', value: M(S.dd), tone: toneOf(S.dd), strip: uw, cap: null,
      sub: S.ddFrom == null ? 'Never below your best total' : `${ddLabel} · ${S.nowBelow > 0.005 ? `now ${M(S.nowBelow, { sign: false, dp: S.nowBelow < 1 ? 2 : 0 })} below your best total` : 'now at your best total'}`,
      tip: 'Biggest drop\nThe deepest fall of your running total from its best, after fees. The strip shows how far below that best you were each day.' }));

  // all 24 hours across the full width, so every hour has room for its label, value and bet count
  const hour = card({ title: `By hour (${fmt.ZONE})`, span: 12, actions: legend(), body: bars('hour', Array.from({ length: 24 }, (_, i) => hl(i)), hName) });
  const weekday = card({ title: 'By weekday', span: 4, actions: legend(), body: bars('weekday', WD, (i) => WEEKDAY[i]) });
  const price = card({ title: 'By entry price', span: 4, actions: legend(),
    body: bars('price', PRICE_BUCKETS.map((b) => b[2]), (i) => `Bought at ${PRICE_BUCKETS[i][2]}`, '\nSee the Costs page for fees at these prices.') });

  // markets: a diverging bar from the zero axis (losses left, gains right), as on Tilt
  const mk = slicesBy(list, 'market'), maxLoss = Math.max(0, ...mk.map((x) => -x.net)), maxGain = Math.max(0, ...mk.map((x) => x.net));
  const span = maxLoss + maxGain || 0.01, x0 = maxLoss / span;
  const grid = h('div', { class: 'mk', style: `--x0:${x0}` },
    ['Market', '', 'Net', 'Bets', 'Per bet'].map((t, i) => h('span', { class: ['micro th', i > 1 && 'num'] }, t)),
    mk.map((x) => {
      const w = (Math.abs(x.net) / span) * 100, thin = x.n < MIN_N && 'thin';
      const bar = x.net < 0 ? h('span', { class: ['bar fill-loss', thin], style: `right:${(1 - x0) * 100}%;width:${w}%` })
        : h('span', { class: ['bar fill-gain', thin], style: `left:${x0 * 100}%;width:${w}%` });
      const go = () => open({ kind: 'market', value: x.key, label: x.key });
      return h('div', { class: 'mk-row', role: 'button', tabindex: 0, 'aria-label': `${x.key}: ${M(x.net)}, ${bets(x.n)}`, onclick: go, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } } },
        h('span', { class: 'lbl' }, x.key),
        h('span', { 'data-tip': sliceTip(x.key, x) }, h('span', { class: 'tb' }, bar)),
        h('span', { class: ['num', toneOf(x.net)] }, M(x.net)), h('span', { class: 'num' }, x.n), h('span', { class: 'num muted' }, M(x.per)));
    }));
  const market = card({ title: 'By market', span: 4, cls: 'stretch', body: [grid, h('p', { class: 'card-note' }, 'Click a row to see its bets in the Journal.')] });

  el.root.replaceChildren(kpis, hour, weekday, price, market,
    h('p', { class: 'card-note full' }, `About 1 bar in 20 looks good by luck alone. Faded bars have fewer than ${MIN_N} bets. Click a bar to open those bets in the Journal.`));
}
