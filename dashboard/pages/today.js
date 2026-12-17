// Today (#today): KPI strip (on a day without bets: the last trading day and today's rules), gross vs
// net curve, guardrails (with the Stop card when no panel is visible), today's bets, data sources only when one needs
// attention (spec C2).
import { h, card, kpi, DOT_TAGS, dotTag, TAG_LABEL, TAG_TIP, button, icon, table, bullet, pips, feedDot, segmented, empty, toneOf, limit, money, sideIcon,
  marketLabel, tagChips, trio, dayLabel, eventView, noKeyCard, engineDown, needsKey, keepFocus } from '../ui.js';
import { fit, dayStrip, lineChart } from '../charts.js';
import { dayStats, daySeries, curve, balanceAfter } from '../../engine/stats.js';
import { sinceDays } from '../data.js';
import { suggestions, useLimit } from './settings.js';

const { fmt } = globalThis;
const RANGES = [{ value: 'today', label: 'Today' }, { value: '7d', label: '7 days' }, { value: 'all', label: 'All time' }];
const REASON = /^[\p{L}\p{N}'-]{2,24}$/u;
let el = null, range = 'today', guardKey = '', why = null;

export function mount(root, ctx) {
  el = { root };
  build(ctx);
}

export function update(ctx, what) {
  if (!el?.root.isConnected || what === 'route') return;
  if (what !== 'state') return build(ctx);
  if (!el.guard) return;
  drawGuard(ctx); drawBets(ctx); drawData(ctx);
}

function build(ctx) {
  ctx.head.title.textContent = `Today · ${dayLabel(fmt.dayKey(ctx.now()))}`;
  if (needsKey(ctx)) { el.guard = null; return el.root.replaceChildren(noKeyCard(ctx)); }
  guardKey = '';
  Object.assign(el, { kpis: h('div'), caption: h('span', { class: 'caption' }), seg: h('span'), totals: h('div', { class: 'curve-totals' }), curve: h('div', { class: 'chart-box' }), tags: h('div', { class: 'legend tag-legend', 'aria-label': 'Tagged bets in this range' }), guard: h('div'), bets: h('div'), data: h('div'), betsKey: null });
  el.betsCard = card({ title: "Today's bets", span: 8, body: el.bets, actions: button({ label: 'Open journal', kind: 'link', icon: 'chevron', onClick: () => ctx.go('#journal') }) });
  el.dataCard = card({ title: 'Data', span: 4, body: el.data });
  el.root.replaceChildren(el.kpis,
    card({ title: 'Before and after fees', span: 8, cls: 'stretch', body: [el.totals, el.curve, el.tags],
      actions: [el.caption, h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'sw-dash' }), 'before fees'), h('span', {}, h('i', { class: 'sw-line' }), 'net')), el.seg] }),
    card({ title: 'Guardrails', span: 4, body: el.guard }),
    el.betsCard, el.dataCard);
  drawKpis(ctx); drawCurve(ctx); drawGuard(ctx); drawBets(ctx); drawData(ctx);
}

// ---------- KPI tiles with 7-day strips ----------
const nosign = (v) => fmt.money(v, { sign: false });
const share = (f, s) => (s ? f / s : null);
const sum = (list, k) => list.reduce((a, b) => a + (b[k] ?? 0), 0);

function drawKpis(ctx) {
  const now = ctx.now(), bets = ctx.data.bets, t = dayStats(bets, fmt.dayKey(now)), days = daySeries(bets, now, 7);
  const from30 = sinceDays(now, 30), last30 = bets.filter((b) => b.t0 >= from30);
  const labels = days.map((d) => dayLabel(d.day));
  const strip = (values, kind, opts) => fit(h('div'), (width) => dayStrip({ values, kind, labels, width, ...opts }));
  el.kpis.className = t.bets ? 'kpis k4' : 'kpis k2';
  const net = { format: (v) => `Net ${fmt.money(v)} after fees` };
  if (!t.bets) return el.kpis.replaceChildren(lastDayTile(days.at(-2), strip(days.map((d) => d.net), 'money', net)), rulesTile(ctx));
  // the loss against the daily limit is in Guardrails, so it gets no tile of its own
  el.kpis.replaceChildren(
    kpi({ label: 'Net after fees', value: fmt.money(t.net), tone: toneOf(t.net), sub: `before fees ${fmt.money(t.gross)}`, strip: strip(days.map((d) => d.net), 'money', net) }),
    kpi({ label: 'Fees', value: nosign(t.fees), sub: `of ${nosign(t.stake)} staked`, strip: strip(days.map((d) => d.fees), 'fee', { format: (v) => `${nosign(v)} in fees` }) }),
    kpi({ label: 'Bets', value: fmt.num(t.bets), sub: `${t.wins} won · ${t.losses} lost`, strip: strip(days.map((d) => d.bets), 'count', { format: (v) => `${v} ${v === 1 ? 'bet' : 'bets'}` }) }),
    kpi({ label: 'Fee share of stake', value: fmt.pct(share(t.fees, t.stake), 1), sub: `30-day ${fmt.pct(share(sum(last30, 'fees'), sum(last30, 'cost')), 1)}`,
      strip: strip(days.map((d) => share(d.fees, d.stake) ?? 0), 'fee', { format: (v) => `Fees ${fmt.pct(v, 1)} of stake` }) }));
}

// d: the newest daySeries day before today (every past day in it had bets), or undefined.
const lastDayTile = (d, strip) => (d
  ? kpi({ label: `Last trading day · ${dayLabel(d.day)}`, value: fmt.money(d.net), tone: toneOf(d.net), strip,
    sub: `${fmt.num(d.bets)} bets · fees ${nosign(d.fees)} · ${fmt.pct(share(d.fees, d.stake), 1)} of stake` })
  : kpi({ label: 'Last trading day', value: fmt.DASH, sub: 'No bets yet' }));

// The limits in force; an unset loss limit or fee budget offers its suggestion as one click (D-2), else a Set link.
// A limit switched off says so (no nudge: the user turned it off on purpose).
function rulesTile(ctx) {
  const lim = ctx.settings.limits, off = ctx.settings.off ?? {}, sug = suggestions(ctx);
  const offCell = h('span', { class: 'muted' }, 'off');
  const limitCell = (f) => (off[f] ? offCell : lim[f] != null ? h('span', { class: 'num' }, limit(lim[f]))
    : sug?.[f] != null ? button({ label: `Use ${limit(sug[f])}`, kind: 'primary sm', onClick: () => useLimit(ctx, f, sug[f]) })
      : button({ label: 'Set', kind: 'link', onClick: () => ctx.go('#settings') }));
  const row = (label, value) => h('div', {}, h('span', { class: 'muted' }, label), value);
  return h('section', { class: 'card kpi' }, h('h2', { class: 'micro' }, "Today's rules"), h('div', { class: 'rules' },
    row('Loss limit', limitCell('lossLimit')),
    row('Fee budget', limitCell('feeBudget')),
    row('Stop after', off.stopAfterLosses ? offCell.cloneNode(true) : h('span', { class: 'num' }, `${lim.stopAfterLosses} losses in a row`)),
    row('Re-entry wait', off.revengeSecs ? offCell.cloneNode(true) : h('span', { class: 'num' }, `${lim.revengeSecs}s`))));
}

// ---------- gross vs net curve ----------
const exitText = (b) => (b.closedBy === 'sold' ? fmt.cents(b.exitPx, { dp: 0 }) : b.closedBy === 'held' ? 'held to end' : b.closedBy);

function drawCurve(ctx) {
  const now = ctx.now(), bets = ctx.data.bets;
  let r = range, pts = curve(bets, r === 'all' ? 0 : sinceDays(now, r === 'today' ? 1 : 7));
  if (r === 'today' && !pts.length) { r = '7d'; pts = curve(bets, sinceDays(now, 7)); }
  if (r === '7d' && range === 'today' && !pts.length) { r = 'all'; pts = curve(bets, 0); }
  // the control shows the range drawn; a fallback never overwrites the user's choice
  keepFocus(el.seg, () => el.seg.replaceChildren(segmented({ label: 'Range', options: RANGES, value: r, onChange: (v) => { range = v; drawCurve(ctx); } })));
  el.caption.textContent = r === range ? '' : r === '7d' ? 'No bets today · showing 7 days' : 'No bets in 7 days · showing all';
  const end = pts.at(-1);
  el.totals.replaceChildren(...(end && r !== 'today' ? [trio(end.gross, end.fees, end.net, 'lead')] : [])); // today's totals are the tiles above
  if (!pts.length) return el.curve.replaceChildren(empty({ text: range === 'all' || r === 'all' ? 'No completed bets yet.' : 'No completed bets in this range.' }));
  const bySlug = new Map(bets.map((b) => [b.slug, b])), tip = h('div', { class: 'tip', hidden: true });
  const balanceAt = balanceAfter(bets, ctx.data.cash);
  for (const p of pts) p.dot = dotTag(p.auto);
  const n = Object.fromEntries(DOT_TAGS.map((t) => [t, pts.filter((p) => p.dot === t).length]));
  // hovering or focusing a legend entry fades every other tag's dots (dashboard.css [data-focus])
  const focus = (t) => (t ? el.curve.setAttribute('data-focus', t) : el.curve.removeAttribute('data-focus'));
  focus(null);
  el.tags.replaceChildren(...DOT_TAGS.filter((t) => n[t]).map((t) => h('span', { class: 'has-tip', 'data-tip': TAG_TIP[t], tabindex: 0,
    onpointerenter: () => focus(t), onpointerleave: () => focus(null), onfocus: () => focus(t), onblur: () => focus(null) },
    h('i', { class: `sw-tag tag-${t}` }), TAG_LABEL[t], h('span', { class: 'tag-n num' }, n[t]))));
  el.curve.replaceChildren(fit(h('div'), (width) => lineChart({ width, height: 320, points: pts, xUnit: r === 'today' ? 'hour' : 'day',
    onHover: (hv) => showTip(tip, hv, bySlug.get(hv?.point.slug), width, hv && balanceAt(hv.point.slug, ctx.state?.balance)) })), tip);
}

function showTip(tip, hv, b, width, balance) {
  if (!hv) return void (tip.hidden = true);
  const row = (label, value, cls) => h('div', { class: 'row' }, label, h('span', { class: ['v num', cls] }, value));
  tip.replaceChildren(...[
    h('div', { class: 't1' }, b && sideIcon(b.side), b ? `${marketLabel(b)} · ${fmt.date(b.t0)} ${fmt.clock(b.t0)}` : hv.point.slug),
    b && row('Entry → exit', `${fmt.cents(b.entry, { dp: 0 })} → ${exitText(b)}`),
    b && row('Net', fmt.money(b.pnl), toneOf(b.pnl)),
    b && row('Fees', nosign(b.fees)),
    hv.point.dot && h('div', { class: 'tag-list' }, ...DOT_TAGS.filter((t) => hv.point.auto.includes(t)).map((t) => h('span', {}, h('i', { class: `sw-tag tag-${t}` }), TAG_LABEL[t]))),
    row('Running net', fmt.money(hv.point.net), toneOf(hv.point.net)),
    balance != null && row('Balance', nosign(balance))].filter(Boolean));
  tip.hidden = false;
  const w = tip.offsetWidth;
  tip.style.left = `${hv.x + 16 + w > width ? hv.x - 16 - w : hv.x + 16}px`;
  tip.style.top = `${Math.max(0, hv.y - 48)}px`;
}

// ---------- guardrails ----------
const BAR = { loss: 'Loss', fees: 'Fees', streak: 'Losses in a row' };

function drawGuard(ctx) {
  const s = ctx.state, now = ctx.now();
  const tick = s?.brk ? Math.floor((s.brk.until - now) / 1000) : s?.stop ? Math.max(0, Math.ceil((s.stop.unlockAt - now) / 1000)) : 0;
  const key = JSON.stringify([ctx.engineDown, !!s, s?.stop, s?.panelVisible, s?.brk, s?.bars, s?.key, tick]);
  if (key === guardKey) return;
  guardKey = key;
  if (ctx.engineDown) return el.guard.replaceChildren(engineDown(ctx));
  if (!s) return el.guard.replaceChildren(h('p', { class: 'muted' }, 'Connecting…'));
  el.guard.replaceChildren(...[
    s.stop && !s.panelVisible && stopCard(ctx, s.stop),
    s.brk && h('div', { class: 'key-line', style: 'margin-bottom:var(--sp-4)' },
      h('span', { class: 'fact' }, icon('break'), s.brk.kind === 'day' ? `${s.brk.label} · until ${fmt.clock(s.brk.until)} ${fmt.ZONE}` : `${s.brk.label} · ${fmt.countdown((s.brk.until - now) / 1000)} left`),
      button({ label: 'End break', kind: 'link', onClick: () => ctx.send({ t: 'guard', action: 'endBreak' }) })),
    s.bars ? h('div', { class: 'gbars' }, s.bars.map((b) => barRow(ctx, b))) : keyLine(ctx, s.key),
    h('h3', { class: 'micro sub-head' }, "Today's events"),
    eventsList(ctx)].filter(Boolean));
}

function barRow(ctx, b) {
  const lbl = h('span', { class: 'micro' }, BAR[b.id]);
  if (b.off) { // switched off in Settings
    return h('div', { class: 'gbar' }, lbl, b.id === 'streak' ? pips({ n: 0, max: 0 }) : bullet({ value: 0, max: null }),
      h('span', { class: 'val' }, h('span', { class: 'dim' }, 'off · '), button({ label: 'Settings', kind: 'link', onClick: () => ctx.go('#settings') })));
  }
  if (b.id === 'streak') {
    return h('div', { class: 'gbar' }, lbl, pips({ n: b.value, max: b.max }),
      h('span', { class: 'val num' }, `${b.value} of ${b.max}`, b.lowered && h('span', { class: 'dim' }, '· lowered after a stop')));
  }
  if (b.max == null) {
    return h('div', { class: 'gbar' }, lbl, bullet({ value: 0, max: null }),
      h('span', { class: 'val' }, h('span', { class: 'dim' }, 'no limit · '), button({ label: 'Set', kind: 'link', onClick: () => ctx.go('#settings') })));
  }
  const main = b.value === 0 ? `$0 ${b.id === 'loss' ? 'lost' : 'paid'}` : `${nosign(b.value)} of ${limit(b.max)}`;
  const rest = b.value > b.max ? `${nosign(b.value - b.max)} over` : `${limit(Number((b.max - b.value).toFixed(2)))} left`;
  return h('div', { class: 'gbar' }, lbl, bullet(b), h('span', { class: 'val num' }, main, h('span', { class: 'dim' }, `· ${rest}`)));
}

function keyLine(ctx, key) {
  const [text, label, onClick] = key === 'bad' ? ['Your API key was rejected', 'Fix', () => ctx.go('#settings')]
    : key === 'limited' ? ['Rate limited · polling stopped', 'Resume', () => ctx.send({ t: 'resume' })]
      : ['Add your API key to track P&L and limits', 'Add key', () => ctx.go('#settings')];
  return h('div', { class: 'key-line' }, h('span', {}, text), button({ label, onClick }));
}

function eventsList(ctx) {
  const day = fmt.dayKey(ctx.now());
  const list = ctx.data.events.filter((e) => ['rule', 'ack', 'override', 'break'].includes(e.kind) && fmt.dayKey(e.ts) === day).sort((a, b) => b.ts - a.ts);
  if (!list.length) return h('p', { class: 'muted' }, dayStats(ctx.data.bets, day).bets ? 'Nothing has fired today.' : 'Quiet so far. Rules arm on your first bet.');
  return h('ul', { class: 'events' }, list.map((e) => {
    const v = eventView(e), text = v.action ? `${v.what} · ${v.action}` : v.what;
    return h('li', {}, h('span', { class: 't num' }, fmt.clock(e.ts)), h('span', { class: `t-${v.tone}` }, icon(v.icon)), h('span', { class: 'x', title: text }, text));
  }));
}

// Stop card (spec B4.1), here only while no panel is visible. The engine owns the timing; this only renders and sends.
function stopCard(ctx, st) {
  const left = Math.ceil((st.unlockAt - ctx.now()) / 1000), k = `${st.ruleId}:${st.unlockAt}`;
  if (why?.key !== k) why = { key: k, open: false, value: '', bad: false };
  const send = (action, extra) => ctx.send({ t: 'guard', action, ...extra });
  const OPT = {
    skipWindow: ['Skip this window', () => send('skipWindow')], break15: ['15 min break', () => send('break', { minutes: 15 })],
    break30: ['30 min break', () => send('break', { minutes: 30 })], doneToday: ['Done for today', () => send('doneToday')],
  };
  const value = (l) => (l.kind === 'money' ? money(l.value) : h('span', { class: 'num' }, l.kind === 'fee' ? nosign(l.value) : fmt.num(l.value)));
  let cont;
  if (left > 0) cont = button({ label: `Continue anyway (${left})`, kind: 'link', disabled: true });
  else if (!why.open) cont = button({ label: 'Continue anyway', kind: 'link', onClick: () => { why.open = true; guardKey = ''; drawGuard(ctx); el.guard.querySelector('.why input')?.focus(); } });
  else {
    const input = h('input', { type: 'text', maxlength: 24, placeholder: 'One word: why?', 'aria-label': 'One word: why?', 'aria-invalid': why.bad ? 'true' : null, autocomplete: 'off' });
    input.value = why.value;
    const go = () => {
      const reason = input.value.trim();
      if (REASON.test(reason)) return send('continue', { reason });
      why.bad = true; input.setAttribute('aria-invalid', 'true'); input.focus();
    };
    input.addEventListener('input', () => { why.value = input.value; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    cont = h('div', { class: 'why' }, input, button({ label: 'Continue', onClick: go }));
  }
  return h('div', { class: 'stopcard' },
    h('div', { class: 'headline', role: 'alert' }, icon('stop'), h('span', {}, st.headline.replace(/([−+])\$/g, '$1\u2060$'))),
    h('div', { class: 'lines' }, st.lines.map((l) => h('div', {}, h('span', {}, l.label), value(l)))),
    button({ label: OPT[st.primary][0], kind: 'primary', onClick: OPT[st.primary][1] }),
    h('div', { class: 'opts' }, st.options.filter((o) => o !== st.primary).map((o) => button({ label: OPT[o][0], onClick: OPT[o][1] }))),
    cont);
}

// ---------- today's bets (on a day without bets: the last trading day's) ----------
function drawBets(ctx) {
  const open = ctx.state?.open ?? [], key = JSON.stringify(open);
  if (key === el.betsKey) return;
  el.betsKey = key;
  const today = fmt.dayKey(ctx.now()), on = (day) => ctx.data.bets.filter((b) => fmt.dayKey(b.t0) === day).slice(0, 10);
  const list = on(today);
  if (list.length) return el.bets.replaceChildren(betTable(ctx, list, open, "Today's bets"));
  const last = ctx.data.bets.find((b) => fmt.dayKey(b.t0) < today), day = last && fmt.dayKey(last.t0); // bets are newest first
  el.bets.replaceChildren(h('p', { class: 'muted' }, 'No bets yet today.'),
    ...(last ? [h('p', { class: 'caption sub-head' }, `${dayLabel(day)} · last trading day`), betTable(ctx, on(day), open, 'Last trading day')] : []));
}

function betTable(ctx, list, open, caption) {
  const sellNow = new Map(open.map((r) => [r.slug, r.sellNow]));
  const net = (b) => (b.pnl != null ? money(b.pnl)
    : sellNow.get(b.slug) != null ? h('span', { class: ['num italic', toneOf(sellNow.get(b.slug))] }, fmt.money(sellNow.get(b.slug)))
      : h('span', { class: 'dim' }, 'open'));
  return h('div', { class: 'tbl-wrap' }, table({
    caption, rows: list, onRow: (b) => ctx.go(`#journal/${encodeURIComponent(b.slug)}`),
    columns: [
      { key: 'time', label: 'Time', render: (b) => h('span', { class: 'num' }, fmt.clock(b.t0)) },
      { key: 'market', label: 'Market', render: marketLabel },
      { key: 'side', label: 'Side', render: (b) => sideIcon(b.side) },
      { key: 'entry', label: 'Entry', num: true, render: (b) => fmt.cents(b.entry, { dp: 0 }) },
      { key: 'exit', label: 'Exit', num: true, render: exitText },
      { key: 'stake', label: 'Stake', num: true, render: (b) => nosign(b.cost) },
      { key: 'fees', label: 'Fees', num: true, render: (b) => nosign(b.fees) },
      { key: 'net', label: 'Net', num: true, render: net },
      { key: 'tags', label: 'Tags', render: tagChips },
    ],
  }));
}

// ---------- data sources: only when the engine, the key or a feed needs attention (the top bar has the rest) ----------
function drawData(ctx) {
  const s = ctx.state, show = ctx.engineDown || s?.key !== 'ok' || Object.values(s.feeds ?? {}).some((x) => x?.status === 'stale' || x?.status === 'down');
  el.dataCard.hidden = !show;
  el.betsCard.classList.replace(show ? 'span-12' : 'span-8', show ? 'span-8' : 'span-12');
  if (!show) return;
  if (ctx.engineDown) return el.data.replaceChildren(engineDown(ctx));
  if (!s) return el.data.replaceChildren(h('p', { class: 'muted' }, 'Connecting…'));
  const f = s.feeds, sep = () => h('span', { class: 'sep' }, '·');
  const live = (feed) => feed?.status === 'live' && h('span', { class: 'muted' }, 'live');
  const keyFeed = { ok: 'live', none: 'off', bad: 'down', limited: 'down' }[s.key];
  const keyText = { ok: `API key …${ctx.keyInfo?.keyIdTail ?? ''}`, none: 'No API key', bad: 'API key rejected', limited: 'API key rate limited' }[s.key];
  el.data.replaceChildren(h('div', { class: 'facts' },
    h('div', { class: 'fact' }, h('span', { class: `feed ${keyFeed}` }, h('i', { class: 'dot' })), keyText, sep(),
      s.key === 'ok' ? h('span', { class: 'muted' }, 'connected') : button({ label: s.key === 'limited' ? 'Resume' : s.key === 'bad' ? 'Fix' : 'Add key', kind: 'link',
        onClick: () => (s.key === 'limited' ? ctx.send({ t: 'resume' }) : ctx.go('#settings')) })),
    h('div', { class: 'fact' }, feedDot(f.brti, 'BTC price'), live(f.brti), sep(), feedDot(f.book, 'Share prices'), live(f.book)),
    h('div', { class: 'fact' }, feedDot(f.fills, 'Your trades'), f.fills?.ageMs != null && f.fills.status !== 'off' && h('span', { class: 'muted num' }, `${fmt.age(f.fills.ageMs)} ago`),
      s.balance != null && [sep(), h('span', { class: 'muted' }, 'balance'), h('span', { class: 'num' }, nosign(s.balance))])));
}
