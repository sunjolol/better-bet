// Panel states with the v2 reading aids (Waves, Project), by running the shipped engine/aids.js (no network):
// - dev/aid-fixtures.json: real BTC windows from data/pm.sqlite (read-only). The gallery loads it next to fixtures.json,
//   kept apart because tests/engine.test.mjs pins fixtures.json to its 19 synthetic state names.
// - dev/fixtures.json: those 19 states get the `aids` the engine now sends, computed from each one's own chart.
// The chart, with its shared BTC range (plan §3.1), comes from engine/state.js chartOf.
// node extension/dev/make-aid-fixtures.mjs
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sigmaFrom, zScore, fee } from '../lib/math.js';
import { chartOf } from '../engine/state.js';
import { gridOf, minutePoints, sigUsd, wavesAt, projectAt, pastLibrary } from '../engine/aids.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '../..');
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const base = read(path.join(HERE, 'fixtures.json')), rec = read(path.join(HERE, '../data/aid-records.json'));
const vol = read(path.join(HERE, '../data/base-rates.json')).volByHour;
const db = new DatabaseSync(path.join(ROOT, 'data', 'pm.sqlite'), { readOnly: true });
const r2 = (v) => Math.round(v * 100) / 100, TH = 0.0695;
const spot = db.prepare("SELECT ts AS t, px FROM spot WHERE product=? AND src='brti5s' AND ts BETWEEN ? AND ? ORDER BY ts");
const odds = db.prepare("SELECT ts_ms, bid, ask FROM book WHERE slug=? AND src='hist1m' AND bid IS NOT NULL AND ask IS NOT NULL ORDER BY ts_ms");
const LEN = { '5m': 300, '15m': 900 };
// Project's past charts: the whole BTC history as a 5 s grid (each moment only matches moments that finished before it)
const T = [], X = [];
for (const { ts, px } of db.prepare("SELECT ts, px FROM spot WHERE product='BRTI-BTC' AND src='brti5s' ORDER BY ts").iterate()) { T.push(ts); X.push(px); }
const G = new Float32Array((T.at(-1) - T[0]) / 5 + 1).fill(NaN);
T.forEach((t, i) => { if ((t - T[0]) % 5 === 0) G[(t - T[0]) / 5] = X[i]; });
const lib = pastLibrary(T[0], G);

// everything the aids and the chart need at `now` (epoch s) in one window
function moment(w, now, product = 'BRTI-BTC') {
  const samples = spot.all(product, now - 3700, now), last = samples.at(-1);
  const sig = sigUsd(sigmaFrom(minutePoints(samples, now)), last.px, vol, now);
  const grid = gridOf(samples, Math.min(w.start - 180, now - 960), now), step = Math.ceil(LEN[w.horizon] / 150);
  const waves = wavesAt(grid, { start: w.start, end: w.start + LEN[w.horizon], sig, now });
  const project = projectAt({ start: w.start, end: w.end, step, grid, sig, now, live: last, lib: product === 'BRTI-BTC' ? lib : null });
  const ups = [];
  for (const o of odds.all(w.slug)) ups.push({ t: o.ts_ms / 1000, up: r2((o.bid + o.ask) / 2), bid: o.bid, ask: o.ask });
  return { samples, last, sig, waves, project, ups };
}

const record = (hz) => ({ waves: rec.waves[hz] ?? null, project: rec.project[hz] ?? null });

// a PanelState from a template fixture, moved onto window w at `now`
function state(tpl, w, now, { asset = 'btc', holding = false } = {}) {
  const s = structuredClone(base[tpl]), L = LEN[w.horizon], A = asset.toUpperCase();
  const m = moment(w, now, `BRTI-${A}`), half = w.start + L / 2, left = w.end - now;
  const phase = left <= 60 ? 'final' : 'live', page = w.slug.replace(/^cpc(eth)?-/, '');
  const ups = m.ups.length ? m.ups : [{ t: w.start, up: 0.5, bid: 0.49, ask: 0.51 }];
  const upAt = (t) => ups.findLast((u) => u.t <= t) ?? ups[0];
  // the 1-minute odds held until the next sample, so the hover has a chance at every point
  const upSeries = m.samples.filter((x) => x.t >= w.start).map((x) => ({ t: x.t, up: upAt(x.t).up }));
  const marker = holding ? [{ t: w.start + Math.round(0.3 * L), side: 'up', kind: 'buy', qty: 10, px: upAt(w.start + 0.3 * L).ask }] : [];
  marker.forEach((k) => Object.assign(k, { cost: r2(k.qty * k.px), fee: r2(fee(k.px, TH) * k.qty) }));
  const aids = asset !== 'btc' ? null : { waves: m.waves, project: m.project, record: record(w.horizon) };
  const chart = chartOf(m.samples, { ...w, asset }, phase, w.ptb, now, marker, false, upSeries, aids, m.sig);
  const gap = r2(m.last.px - w.ptb), avg = m.samples.filter((x) => x.t > now - 60).reduce((a, x, _, l) => a + x.px / l.length, 0);
  const o = upAt(now), side = (ask, bid) => ({ ...s.sides?.up, ask, bid, fee: Math.round(fee(ask, TH) * 1e4) / 1e4, allIn: ask + fee(ask, TH), feeShare: fee(ask, TH) / ask });
  Object.assign(s, {
    now: now * 1000, follow: `${asset}-${w.horizon}`, phase,
    market: { slug: w.slug, pageSlug: page, asset, horizon: w.horizon, start: w.start, end: w.end, label: `${A} ${w.horizon}`, url: `https://polymarket.us/event/${page}`, nextUrl: '#' },
    clock: { secsToStart: null, secsLeft: left, nextSecsLeft: null },
    index: { px: r2(m.last.px), ptb: w.ptb, projected: false, gap, avgGap: r2(avg - w.ptb), z: r2(zScore({ S: m.last.px, K: w.ptb, sigma: m.sig / m.last.px, tau: left })), leader: gap >= 0 ? 'up' : 'down', basis: 'spot' },
    chart, aids,
    sides: s.sides && { ...s.sides, up: side(o.ask, o.bid), down: { ...side(r2(1 - o.bid), r2(1 - o.ask)), hist: s.sides.down.hist } },
    log: s.log.map((x, k) => ({ ...x, start: w.start - k * L })),
  });
  if (holding) {
    const k = marker[0], bid = o.bid, sf = r2(fee(bid, TH) * 10), paid = r2(k.cost + k.fee), net = r2(bid * 10 - sf - paid);
    s.position = { ...s.position, side: 'up', avgEntry: k.px, paid, bid, ask: o.ask, winOdds: o.up, ifWin: r2(10 - paid), ifLose: -paid, tone: net >= 0 ? 'gain' : 'loss',
      sellNow: { ...s.position.sellNow, net, avgPx: bid, fee: sf }, rest: { px: o.ask, net: r2(o.ask * 10 - paid) }, exitBE: r2(paid / 10 + 0.01),
      target: { px: 0.4, net: r2(4 - fee(0.4, TH) * 10 - paid), restNet: r2(4 - paid), touch: r2(Math.min(1, o.up / 0.4)), hit: false } };
    s.tape = s.tape.map((r) => (r.status === 'open' ? { ...r, slug: w.slug, t0: k.t * 1000, horizon: w.horizon, side: 'up', entry: k.px, sellNow: net, fees: k.fee } : r));
    s.log[0] = { ...s.log[0], r: 'open', net, held: true };
  }
  if (phase === 'final') {
    const el = Math.floor(now - (w.end - 60)), at = (t) => m.samples.findLast((x) => x.t <= t)?.px;
    const prints = Array.from({ length: 60 }, (_, i) => (i < el ? r2(at(w.end - 60 + i) - w.ptb) : null));
    const runAvg = prints.map((_, i) => (i < el ? r2(prints.slice(0, i + 1).reduce((a, x) => a + x, 0) / (i + 1)) : null));
    s.lockIn = { ...s.lockIn, elapsed: el, n: el, prints, runAvg, lockedGap: runAvg[el - 1], leader: gap >= 0 ? 'up' : 'down' };
  }
  return s;
}

const wins = db.prepare("SELECT slug, horizon, start, end, ptb FROM windows WHERE asset='btc' AND horizon=? AND src='hist' AND ptb > 0 ORDER BY start DESC");
const find = (hz, e, ok) => wins.all(hz).find((w) => { const m = moment(w, w.start + e); return ok(m, w); });
// like the approved mock: a falling count with wave 5 under way, BTC below the price to beat, at 8:20 left
const main = find('15m', 400, (m, w) => m.waves?.wave === '5' && m.waves.pivots[1].px < m.waves.pivots[0].px
  && m.last.px - w.ptb < -30 && m.last.px - w.ptb > -90 && m.waves.target[1] < m.last.px
  && m.waves.pivots[0].t >= w.start && m.waves.pivots.at(-1).t - m.waves.pivots[0].t >= 240); // the count spread over the chart
const five = find('5m', 100, (m) => m.waves && m.project);
const none = find('15m', 400, (m, w) => !m.waves && m.project && w.slug !== main.slug);
// the cone's width against the trailing hour's: how calm or wild the last 15 minutes were (aids.js projectAt)
const width = (m, w) => (m.project.hi.at(-1) - m.project.center[0]) / (1.21 * m.sig * Math.sqrt(w.end - m.last.t));
const reach = (m) => m.project.hi.at(-1) - m.project.center[0]; // $ from BTC to the cone's edge at the close
const calm = find('15m', 400, (m, w) => m.project?.paths.length === 8 && width(m, w) < 0.85 && reach(m) < 35 && Math.abs(m.last.px - w.ptb) < 40);
const wild = find('15m', 400, (m, w) => m.project?.paths.length === 8 && width(m, w) > 1.25 && reach(m) > 120 && Math.abs(m.last.px - w.ptb) < 40);
// real windows by slug, so they stay put as the history grows and the range rule changes
const bySlug = (slug) => db.prepare("SELECT slug, horizon, start, end, ptb FROM windows WHERE slug=? AND src='hist'").get(slug);
// a 5m window 24 s before the close with the target box off the chart (plan §10: only its label, pinned to the edge);
// found as the newest such window under the old 3-move range rule
const off = bySlug('cpc-btc-updown-5m-2026-12-12-1325z');
// real windows the waves replay flagged (2026-12-15)
const nearLine = bySlug('cpc-btc-updown-15m-2026-10-21-1400z'), farBox = bySlug('cpc-btc-updown-15m-2026-12-11-2230z');
const late = bySlug('cpc-btc-updown-15m-2026-10-17-0400z');
const eth = { ...main, slug: main.slug.replace('cpc-btc', 'cpceth-eth') };
eth.ptb = r2(spot.all('BRTI-ETH', eth.start - 60, eth.start - 1).reduce((a, x, _, l) => a + x.px / l.length, 0));

const out = {
  aids15m: state('holding', main, main.start + 400, { holding: true }),
  aidsHalf: state('holding', main, main.start + 620, { holding: true }),
  aids5m: state('flat', five, five.start + 100),
  aidsNoCount: state('flat', none, none.start + 400),
  aidsCalm: state('flat', calm, calm.start + 400),
  aidsWild: state('flat', wild, wild.start + 400),
  aidsFinal: state('final', main, main.end - 40, { holding: false }),
  aidsFinal5m: state('final', off, off.end - 24),
  aidsEth: state('flat', eth, eth.start + 400, { asset: 'eth' }),
  // the reported case: 3:20 left, BTC $115 under the price to beat after a $188 wave 1, wave 2's turn 27 px under the
  // line (its label went 40 px over it, across the line), wave 3's box past the 80% reach
  aidsNearLine: state('flat', nearLine, nearLine.end - 200),
  // half-time, wave 3's box $136 past BTC, past its $82 reach (re-picked for the bigger turns): its label pinned to the edge
  aidsFarBox: state('flat', farBox, farBox.start + 450),
  // 1:30 left: wave 3's disk sits where NOW goes, the price-to-beat label at the left end
  aidsLate: state('flat', late, late.end - 90),
};
for (const [k, v] of Object.entries(out)) {
  const a = v.aids;
  console.log(k, v.market.slug, `${Math.floor(v.clock.secsLeft / 60)}:${String(v.clock.secsLeft % 60).padStart(2, '0')} left`, 'gap', v.index.gap,
    a ? `waves ${a.waves?.wave ?? 'none'} project ${a.project ? `${a.project.paths.length} lines, cone ±${Math.round(a.project.hi.at(-1) - a.project.center[0])}` : 'none'}` : 'aids null', `range ${v.chart.yMin}–${v.chart.yMax}`);
}
fs.writeFileSync(path.join(HERE, 'aid-fixtures.json'), JSON.stringify(out));

// the 19 synthetic states: aids from each one's own chart points (5m BTC; no samples before the start), volByHour σ
for (const s of Object.values(base)) {
  const c = s.chart, m = s.market, now = s.now / 1000, half = (m.start + m.end) / 2;
  if (c) c.box = false; // chartOf's flag: no box counted (set below for BTC)
  if (m.asset !== 'btc' || s.phase === 'pre' || !c) { s.aids = null; continue; }
  const pts = c.px.map((v, i) => ({ t: c.t0 + i * c.step, px: v })).filter((p) => p.px != null && p.t <= now);
  const sig = sigUsd(null, pts.at(-1).px, vol, now), grid = gridOf(pts, m.start - 180, now);
  s.aids = {
    waves: wavesAt(grid, { start: m.start, end: m.end, sig, now }),
    project: projectAt({ start: m.start, end: m.end, step: c.step, grid, sig, now, live: pts.at(-1) }),
    record: record(m.horizon),
  };
  ({ yMin: c.yMin, yMax: c.yMax, box: c.box } = chartOf(pts, m, s.phase, c.ptb, now, [], c.projected, [], s.aids, sig));
}
fs.writeFileSync(path.join(HERE, 'fixtures.json'), JSON.stringify(base));
console.log('wrote extension/dev/aid-fixtures.json and the aids in extension/dev/fixtures.json');
for (const [k, s] of Object.entries(base)) console.log(' ', k, s.aids ? `waves ${s.aids.waves?.wave ?? 'none'} project ${s.aids.project ? 'cone' : 'none'}` : 'aids null');
