// Dashboard data (D1): reads IndexedDB through engine/db.js and rebuilds bets the way the engine does.
// dashboard.html?dev reads dev/dashboard-fixture.json instead (no engine, nothing written), for screenshots.
import { buildBets } from '../lib/journal.js';
import { getAll } from '../engine/db.js';
import { tagBets, effectiveTheta, isUnresolved, dayOf, sliceKey } from '../engine/stats.js';

const { fmt } = globalThis;
export const DEV = new URLSearchParams(location.search).has('dev');
let fixture = null;
// ?dev=<variant>: the variant patches the fixture (state and settings merged; its fills, resolutions and events added)
export const devFixture = () => (fixture ??= fetch('dev/dashboard-fixture.json').then((r) => r.json()).then((fx) => {
  const v = fx.variants?.[new URLSearchParams(location.search).get('dev')] ?? {};
  return { ...fx, ...v, state: { ...fx.state, ...v.state }, settings: { ...fx.settings, ...v.settings },
    ...Object.fromEntries(['fills', 'resolutions', 'events'].map((k) => [k, [...fx[k], ...(v[k] ?? [])]])) };
}));

const lower = (s) => (s === 'Up' ? 'up' : s === 'Down' ? 'down' : s);

// 'sold' | 'held' | 'open' | 'unresolved' (a crypto bet with no result 30 min after its window ended, spec E1)
function closedByOf(b, now) {
  if (b.status === 'closed') return 'sold';
  if (b.status === 'settled') return 'held';
  return isUnresolved(b, now) ? 'unresolved' : 'open';
}

// -> {fills, resolutions, results, events, tags, snipes, cash, bets}; cash = deposits and withdrawals (lib/journal.js); snipes carry their window's upWon; bets are tagged (auto) with `limits`, sides lowercase,
// plus `tags` (manual tags from the tags store) and `closedBy`.
export async function loadData({ limits, now = Date.now() }) {
  const src = DEV ? structuredClone(await devFixture())
    : Object.fromEntries(await Promise.all(['fills', 'resolutions', 'results', 'events', 'tags', 'snipes', 'cash'].map(async (k) => [k, await getAll(k)])));
  const upWon = new Map(src.results.map((r) => [r.slug, r.upWon]));
  const manual = new Map(src.tags.map((r) => [r.slug, r.tags]));
  const bets = tagBets(buildBets(src.fills, src.resolutions, (s) => upWon.get(s) ?? null), limits).map((b) => ({
    ...b, side: lower(b.side), fills: b.fills.map((f) => ({ ...f, side: lower(f.side) })),
    tags: manual.get(b.slug) ?? [], closedBy: closedByOf(b, now),
  }));
  const snipes = (src.snipes ?? []).map((r) => ({ ...r, upWon: upWon.get(r.slug) ?? null }));
  return { fills: src.fills, resolutions: src.resolutions, results: src.results, events: src.events, tags: src.tags, snipes, cash: src.cash ?? [], bets };
}

// Fee coefficient: the engine's live value, else computed from the stored fills.
export const thetaOf = (state, fills) => state?.theta?.value ?? effectiveTheta(fills).value;

// Start (ms) of the trading day `days − 1` days before today's: 1 = today, 7 = the last 7 trading days. Counted in
// calendar days, not 24-hour steps, so a DST change in the range still starts it at 6 AM: the 6 AM after the local noon
// of the day before the first one.
export const sinceDays = (now, days) => {
  const [y, m, d] = fmt.dayKey(now).split('-').map(Number);
  return fmt.nextDayStart(new Date(y, m - 1, d - days, 12).getTime());
};
export const RANGE_DAYS = { today: 1, '7d': 7, '30d': 30, all: null };

// f: {range: 'today'|'7d'|'30d'|'all', asset: 'all'|'btc'|…|'other', horizons: [], outcomes: ['won','lost'],
// closedBy: ['sold','held'], tags: [], days: null|['2026-12-12', …], only: null|{kind, value, label}}.
// Within a group any pressed chip matches; empty groups do not filter. days (calendar trading-day keys) replaces the
// range. only is one Stats slice (kind 'hour'|'weekday'|'price'|'market', value = its slicesBy key); plain data so it
// can travel through a route.
export function filterBets(bets, f, now) {
  const from = !f.days && RANGE_DAYS[f.range] ? sinceDays(now, RANGE_DAYS[f.range]) : 0;
  const any = (list, ok) => !list?.length || list.some(ok);
  return bets.filter((b) => b.t0 >= from
    && (!f.days || f.days.includes(dayOf(b)))
    && (!f.only || sliceKey(f.only.kind, b) === f.only.value)
    && (!f.asset || f.asset === 'all' || (f.asset === 'other' ? !b.market : b.market?.asset === f.asset))
    && any(f.horizons, (hz) => b.market?.horizon === hz)
    && any(f.outcomes, (o) => (o === 'won' ? b.pnl > 0 : b.pnl < 0))
    && any(f.closedBy, (c) => b.closedBy === c)
    && any(f.tags, (t) => b.auto?.includes(t) || b.tags.includes(t)));
}

const CSV_COLS = ['time_iso', 'market_slug', 'side', 'entry', 'exit', 'qty', 'stake', 'fees', 'gross', 'net', 'status', 'exit_kind', 'auto_tags', 'tags'];
const cell = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const r6 = (x) => (x == null ? null : Math.round(x * 1e6) / 1e6);
export function toCsv(bets) {
  const rows = bets.map((b) => [new Date(b.t0).toISOString(), b.slug, b.side, r6(b.entry), r6(b.exitPx), r6(b.qty), r6(b.cost), r6(b.fees),
    r6(b.gross), r6(b.pnl), b.status, b.exit, (b.auto || []).join(';'), b.tags.join(';')]);
  return [CSV_COLS, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}

// Saves through an <a download> blob link (no downloads permission needed).
export function download(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10e3);
}
