// Alerts (spec F): the tone table, non-guard alert detection, dispatch rules and WebAudio tones.
// Guard alerts come from guardrails.evaluate; both kinds go through dispatch.
import '../ui/format.js';
import { GUARD_MIN_VOLUME, withDefaults } from '../lib/settings.js';
import { positionOf } from './position.js';
import { currentSession, isUnresolved } from './stats.js';
import { feedsOf, marketFor, valueFor } from './state.js';
import { stopCardOf, cooldownOf } from './guardrails.js';
import { FRESH_S } from './whales.js';

// notes: { hz, at (ms from start), ms (length) }. plays: 'always', or 'hidden' = only when no panel is visible.
export const ALERTS = Object.freeze({
  target_hit: { label: 'Target hit', trigger: 'Your bid reaches your exit target', wave: 'sine', peak: 0.24, plays: 'always',
    notes: [{ hz: 660, at: 0, ms: 90 }, { hz: 880, at: 90, ms: 90 }] },
  final_minute: { label: 'Final minute', trigger: 'One minute left while you hold a position', wave: 'triangle', peak: 0.24, plays: 'hidden',
    notes: [{ hz: 880, at: 0, ms: 70 }] },
  settled: { label: 'Window settled', trigger: 'A window you held settles', wave: 'sine', peak: 0.24, plays: 'hidden',
    notes: [{ hz: 523, at: 0, ms: 160 }] },
  stale: { label: 'Data stale', trigger: 'The order book goes stale while you hold a position', wave: 'square', peak: 0.12, plays: 'hidden',
    notes: [{ hz: 220, at: 0, ms: 80 }, { hz: 220, at: 160, ms: 80 }] },
  guard_warning: { label: 'Warning', trigger: 'A guardrail warning fires', wave: 'triangle', peak: 0.28, plays: 'always', guard: true,
    notes: [{ hz: 600, at: 0, ms: 120 }, { hz: 450, at: 120, ms: 180 }] },
  guard_stop: { label: 'Stop', trigger: 'Daily limit or losing streak; always on', wave: 'triangle', peak: 0.36, plays: 'always', guard: true,
    notes: [0, 1080].flatMap((t) => [784, 622, 494].map((hz, i) => ({ hz, at: t + i * 160, ms: 160 }))) }, // repeated after a 600 ms pause
  reality_check: { label: 'Reality check', trigger: 'Your session passes your check-in time', wave: 'sine', peak: 0.2, plays: 'always', attackMs: 40,
    notes: [{ hz: 740, at: 0, ms: 220 }] },
  value_buy: { label: 'Value buy', trigger: 'Every value snipe rule holds in a window a panel shows', wave: 'sine', peak: 0.24, plays: 'always',
    notes: [{ hz: 784, at: 0, ms: 90 }, { hz: 988, at: 90, ms: 90 }, { hz: 1319, at: 180, ms: 160 }] },
  // two low-high pairs on a brighter wave, so it is told apart from the value buy's rising run while in another tab
  whale_signal: { label: 'Whale signal', trigger: 'A whale signal to buy appears in a window you have open', wave: 'triangle', peak: 0.3, plays: 'always',
    notes: [{ hz: 587, at: 0, ms: 110 }, { hz: 880, at: 120, ms: 110 }, { hz: 587, at: 300, ms: 110 }, { hz: 880, at: 420, ms: 220 }] },
});

// Per-model memory, so a fresh model (a test, an engine restart) starts clean.
const mem = new WeakMap();
const memOf = (model) => mem.get(model) ?? mem.set(model, { targets: new Set(), final: new Set(), held: new Set(), stale: false, warned: new Set(), value: new Map(), whale: new Set() }).get(model);

const VALUE_GAP_MS = 60e3; // value buy: at most one chime a minute per window
const labelOf = (m) => `${m.asset.toUpperCase()} ${m.horizon}`;
const fire = (alertId, tier, key, title, message, pageSlug = null) => ({ alertId, ruleId: alertId, tier, key, title, message, pageSlug });
// Each window is judged by its own book, as its panel shows it: the worst of every watched book (e.g. the next window's
// quiet pre-open book in the last 90 s) used to silence a target the panel already showed as hit.
const bookOf = (model, market) => feedsOf(model, market).book;
const usable = (model, bk) => model.key === 'ok' && (bk.status === 'live' || bk.status === 'stale');

export function detect(model) {
  if (model.key === 'none') return [];
  const { fmt } = globalThis, m = memOf(model), now = model.now, nowSec = now / 1000, out = [];
  let worst = null; // the least fresh book among the held windows that trade
  for (const b of model.bets) {
    if (!b.market) continue;
    if (b.status === 'open' && !isUnresolved(b, now)) {
      m.held.add(b.slug);
      const bk = bookOf(model, b.market), bookLive = usable(model, bk);
      if (bk.status === 'down' || (bk.status === 'stale' && worst?.status !== 'down')) worst = bk;
      const pos = positionOf(b, model.books[b.slug], model.theta.value, { bookLive, targetPx: model.targets?.[b.slug], targetRule: model.settings?.target });
      if (!pos) continue;
      const sell = pos.sellNow ? fmt.money(pos.sellNow.net) : fmt.DASH, tk = `${b.slug}:${pos.target.px}`;
      if (bookLive && pos.target.hit && !m.targets.has(tk)) {
        m.targets.add(tk);
        out.push(fire('target_hit', 'info', `target_hit:${tk}`, `${labelOf(b.market)} · target ${fmt.cents(pos.target.px, { dp: 0 })}`,
          `Bid ${fmt.cents(pos.bid, { dp: 0 })} · sell now ${sell}`, b.market.pageSlug));
      }
      const left = b.market.end - nowSec;
      if (left > 0 && left <= 60 && !m.final.has(b.slug)) {
        m.final.add(b.slug);
        out.push(fire('final_minute', 'info', `final_minute:${b.slug}`, `${labelOf(b.market)} · 1 min left`, `Sell now ${sell}`, b.market.pageSlug));
      }
    } else if (m.held.delete(b.slug) && b.status === 'settled') {
      const upWon = (b.side.toLowerCase() === 'up') === b.sideWon;
      out.push(fire('settled', 'info', `settled:${b.slug}`, `${labelOf(b.market)} ${fmt.clock(b.market.start * 1000)} ${fmt.ZONE}`,
        `${upWon ? 'Up' : 'Down'} won · you ${fmt.money(b.pnl)}`, b.market.pageSlug));
    }
  }
  const bad = model.key === 'ok' && worst != null;
  if (bad && !m.stale) {
    const what = worst.status === 'down' || worst.ageMs == null ? 'Share prices offline' : `Share prices ${fmt.age(worst.ageMs)} old`;
    out.push(fire('stale', 'stale', `stale:${now}`, 'Data stale', `${what} while you hold a bet`));
  }
  m.stale = bad;
  // value buy: for the windows the panels show, on the live book only (never the delayed public odds), unless muted by a
  // cool-down, break or stop. It fires on entering the rule and again each time it drops out and comes back, at most once a
  // minute per window: a re-entry inside the minute chimes when the minute is up, if the rule still holds.
  const shown = new Map(model.ports.filter((p) => p.role === 'panel').map((p) => { const mk = marketFor(p, nowSec).market; return [mk.slug, mk]; }));
  for (const mk of shown.values()) {
    const v = valueFor(model, mk), st = m.value.get(mk.slug) ?? m.value.set(mk.slug, { at: -Infinity, armed: true }).get(mk.slug);
    if (!usable(model, bookOf(model, mk)) || !v?.hit || v.quiet) { st.armed = true; continue; }
    if (!st.armed || now - st.at < VALUE_GAP_MS) continue;
    Object.assign(st, { at: now, armed: false });
    const k = `${mk.slug}:${v.side}`; // a repeat replaces its notification rather than stacking another
    out.push(fire('value_buy', 'info', `value_buy:${k}`, `${labelOf(mk)} · value buy`,
      `${v.side === 'up' ? 'Up' : 'Down'} ${fmt.pct(v.odds)} · ${fmt.countdown(v.secsLeft)} left · BTC ${fmt.gap(v.gap)} the price to beat`, mk.pageSlug));
  }
  // whale signal: once per window and side while it can still be copied as tested (FRESH_S from the whale's bet), and
  // again when a second kind agrees; never for two kinds pointing opposite ways. Quiet like the value buy, if so set.
  const WQ = withDefaults(model.settings).whales, wq = WQ.quiet && (stopCardOf(model) || model.guard?.brk?.until > now || cooldownOf(model));
  for (const mk of shown.values()) {
    const W = model.whale?.[mk.slug], A = W?.sig;
    if (!A || W.other || wq || nowSec - A.at > FRESH_S) continue;
    const k = `${mk.slug}:${A.side}:${A.rec.two ? 2 : 1}`;
    if (m.whale.has(k)) continue;
    m.whale.add(k);
    const S = A.side === 'up' ? 'Up' : 'Down', at = A.ask == null ? '' : ` at ${fmt.cents(A.ask, { dp: 0 })}`;
    out.push(fire('whale_signal', 'info', `whale_signal:${mk.slug}`, `${labelOf(mk)} · ${A.rec.two ? 'two whale signals agree' : 'whale signal'}`,
      `Buy ${S} now${at} and hold it until the window ends. ${A.also ? `${A.short}. ${A.also}` : A.what}`, mk.pageSlug));
  }
  return out;
}

export function toneGain(alertId, settings) {
  const a = ALERTS[alertId];
  if (!a) return 0;
  const v = Math.min(1, Math.max(0, settings?.volume ?? 0.6));
  return a.peak * (a.guard ? Math.max(v, GUARD_MIN_VOLUME) : v);
}

// io = { notify({id, title, message, sticky, pageSlug}), flash(alertId, tier), play(alertId, gain), anyPanelVisible }
export function dispatch(fired, model, io) {
  const s = model.settings ?? {}, m = memOf(model), hidden = !io.anyPanelVisible;
  for (const f of fired) {
    const a = ALERTS[f.alertId], stop = f.alertId === 'guard_stop';
    if (!a || (!stop && s.alerts?.[f.alertId] === false)) continue;
    if (a.plays === 'always' || hidden) io.play(f.alertId, toneGain(f.alertId, s));
    if (stop || (hidden && s.notifications !== false)) {
      // warning notifications: at most one per rule per session (the tone and the strip still fire every time)
      const cap = f.alertId === 'guard_warning' ? `${f.ruleId}:${currentSession(model.bets, model.now)?.id ?? globalThis.fmt.dayKey(model.now)}` : null;
      if (!cap || !m.warned.has(cap)) {
        if (cap) m.warned.add(cap);
        io.notify({ id: f.key ?? f.alertId, title: f.title, message: f.message, sticky: stop, pageSlug: f.pageSlug ?? null });
      }
    }
    io.flash(f.alertId, f.tier);
  }
}

// Schedules the alert's notes on an AudioContext the caller owns (and has resumed).
export function playTone(ctx, alertId, gain) {
  const a = ALERTS[alertId];
  if (!a || !(gain > 0)) return;
  const t = ctx.currentTime + 0.01, attack = (a.attackMs ?? 5) / 1000;
  for (const n of a.notes) {
    const start = t + n.at / 1000, dur = n.ms / 1000, osc = ctx.createOscillator(), env = ctx.createGain();
    osc.type = a.wave;
    osc.frequency.value = n.hz;
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(gain, start + attack);
    env.gain.setValueAtTime(gain, start + dur * 0.6);
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur); // release over the last 40%
    osc.connect(env).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }
}

const SAMPLE = {
  target_hit: ['BTC 5m · target 50¢', 'Bid 50¢ · sell now +$1.68'],
  final_minute: ['BTC 5m · 1 min left', 'Sell now +$0.79'],
  settled: [`BTC 5m 5:10 PM ${globalThis.fmt.ZONE}`, 'Up won · you +$1.68'],
  stale: ['Data stale', 'Share prices 12s old while you hold a bet'],
  guard_warning: ['Warning', '3 losses in a row · −$7.40'],
  guard_stop: ['Stop', 'Daily limit hit · −$15.20'],
  reality_check: ['Session check', '1 hr 0 min session · 9 bets · −$3.20'],
  value_buy: ['BTC 15m · value buy', 'Up 68% · 10:52 left · BTC $118 above the price to beat'],
  whale_signal: ['BTC 15m · whale signal', 'Buy Up now at 63¢ and hold it until the window ends. A top bettor (made 31% on $12,400 staked) bought $340 of Up at 61¢.'],
};

// Settings → Test: plays now and notifies now, whatever the visibility and toggles.
export function test(alertId, model, io) {
  if (!ALERTS[alertId]) return;
  io.play(alertId, toneGain(alertId, model.settings));
  const [title, message] = SAMPLE[alertId];
  io.notify({ id: `test:${alertId}`, title, message: `${message} (test)`, sticky: false, pageSlug: null });
}
