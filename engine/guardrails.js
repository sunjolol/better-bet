// Guardrails (spec E): rules, the per-instance state machine, verdict, bars and the Stop card. Pure functions.
// GuardState is JSON owned by this file; the engine persists whatever evaluate/applyAction return (same object = unchanged).
// A rule instance is keyed by its dedupe key: it fires (tone, log) once per key, shows while its condition holds,
// and an ack either drops it to caution styling (warnings) or clears it (reality check, fee-rate notice).
import '../ui/format.js';
import { windowStart, LEN } from '../lib/markets.js';
import { dayStats, currentSession, streakOf, costOfTilt, prevOf, endOf, isUnresolved, isLoss } from './stats.js';
import { feedsOf } from './state.js';
import { activeLimits } from '../lib/settings.js';

const EPS = 1e-9;
const RANK = { calm: 0, info: 1, caution: 2, stale: 3, warning: 4, break: 5, stop: 6 };
const ICON = { calm: 'dot', info: 'info', caution: 'caution', stale: 'stale', warning: 'warning', break: 'break', stop: 'stop' };
const STOP_DELAY_MS = 10e3;
const REASON_RE = /^[\p{L}\p{N}'-]{2,24}$/u;
const BREAK_TEXT = { timed: 'On a break', window: 'Skipping this window', day: 'Done for today' };
const ALERT_OF = { stop: ['guard_stop', 'Stop'], warning: ['guard_warning', 'Warning'] };

export function initialGuard(dayKey) {
  // stops[ruleId] = the Stop that fired today {firedAt, session, n, reason, first, brk?} (brk: closed by a break or, for a
  // streak, by the streak ending, not an override); brkSlugs = bets placed during a break
  return { v: 1, day: dayKey, inst: {}, stop: null, stops: {}, brk: null, lowered: false, brkSlugs: [] };
}

// Trading-day rollover clears instances, the Stop and the lowered N; an active break runs to its own end.
function current(g, now) {
  const day = globalThis.fmt.dayKey(now);
  if (g?.day === day) return g;
  const fresh = initialGuard(day);
  if (g?.brk && g.brk.until > now) fresh.brk = g.brk;
  return fresh;
}

function factsOf(model, g) {
  const now = model.now, lim = activeLimits(model.settings); // a switched-off limit is null here, so nothing it drives can fire
  const sess = currentSession(model.bets, now);
  return {
    now, lim, sess, ds: dayStats(model.bets, g.day), st: sess ? streakOf(sess.bets) : { n: 0, sum: 0, first: null },
    open: model.bets.filter((b) => b.market && b.status === 'open' && !isUnresolved(b, now)),
    N: lim.stopAfterLosses == null ? null : g.lowered ? Math.max(2, lim.stopAfterLosses - 1) : lim.stopAfterLosses,
    hasKey: model.key !== 'none',
  };
}

// Evidence (E2): this habit has n ≥ 20 in the history and did not lose money, so its rule is demoted one tier.
function harmless(bets, tag) {
  const t = costOfTilt(bets, tag).tagged;
  return t.n >= 20 && t.net >= 0;
}

const stopText = (ruleId, f) => ruleId === 'loss_limit'
  ? ['Daily limit hit', globalThis.fmt.money(f.ds.net)]
  : [`${f.st.n} losses in a row`, globalThis.fmt.money(f.st.sum)];

// a Stop stands only while its limit is on (switching it off closes the card at once)
const ruleOn = (ruleId, f) => (ruleId === 'loss_limit' ? f.lim.lossLimit != null : ruleId === 'streak' ? f.N != null : true);

const overrideEvent = (ruleId, reason, f) => ({ kind: 'override', ruleId, severity: 'override', reason, detail: { ruleId, net: f.ds.net, fees: f.ds.fees, streak: f.st.n } });

// Continue or an ignored card overrides every open Stop behind it (a limit Stop can stand on a streak Stop): one event each.
function overrideStops(g, reason, f) {
  return Object.entries(g.stops).filter(([, s]) => s.reason == null && !s.brk).map(([r, s]) => {
    s.reason = reason;
    if (r === 'streak' && reason === 'ignored') s.n = f.st.n - 1; // so that bet raises the streak warning now
    return overrideEvent(r, reason, f);
  });
}

// Every item that could show in the verdict right now. Condition items have no key; keyed items fire once.
function itemsOf(model, g, f, { feeds, holding }) {
  const { fmt } = globalThis, { now, lim, ds, st, sess } = f, money = fmt.money, L = lim.lossLimit, B = lim.feeBudget;
  const out = [];
  const add = (ruleId, tier, key, text, figure, x = {}) =>
    out.push({ ruleId, tier, key, text, figure, at: key ? g.inst[key]?.at ?? now : 0, ...x });

  if (g.stop && ruleOn(g.stop.ruleId, f)) add(g.stop.ruleId, 'stop', g.stop.key, ...stopText(g.stop.ruleId, f), { at: g.stop.firedAt, count: g.stop.count });
  if (g.brk && g.brk.until > now) {
    add('break', 'break', null, BREAK_TEXT[g.brk.kind], g.brk.kind === 'day' ? `until ${fmt.clock(g.brk.until)} ${fmt.ZONE}` : `${fmt.countdown((g.brk.until - now) / 1000)} left`);
  }
  const off = Math.abs(model.clockOffset || 0) >= 2000 ? Math.round(Math.abs(model.clockOffset) / 1000) : 0;
  if (model.key === 'limited' || model.gateway?.stopped) {
    add('paused', 'info', null, model.key === 'limited' ? 'Rate limited · polling stopped' : 'Index paused (rate limited)', '', { action: { kind: 'resume', label: 'Resume' } });
  }
  if (model.key === 'bad') add('badkey', 'info', null, off ? `Computer clock is off by ${off}s` : 'API key rejected', '');
  if (model.key === 'none') add('nokey', 'info', null, 'No API key: public prices', feeds.book.ageMs == null ? '' : `${fmt.age(feeds.book.ageMs)} old`);
  if (off && model.key !== 'bad') add('clock', 'info', null, `Computer clock is off by ${off}s`, '');

  if (f.hasKey) {
    const ll = g.stops.loss_limit;
    if (L != null && ds.net <= -L + EPS) {
      if (!ll) add('loss_limit', 'stop', `loss_limit:${g.day}`, ...stopText('loss_limit', f)); // never demoted
      else if (ll.reason) add('override', 'caution', null, `Override · ${ll.reason}`, money(ds.net));
    } else if (L != null && ds.net <= -0.8 * L + EPS) {
      add('loss_limit_near', 'warning', `loss_limit_near:${g.day}`, `${money(L + ds.net, { sign: false })} left before your limit`, money(ds.net));
    }
    if (B != null && ds.fees >= B - EPS) add('fee_budget', 'caution', `fee:${g.day}`, 'Fee budget used', money(ds.fees, { sign: false }));

    // the cool-down rides on the streak items, which outrank it exactly when the user is chasing
    const cd = cooldownOf(model), wait = cd ? ` · wait ${fmt.countdown((cd.until - now) / 1000)}` : '';
    if (sess && st.n >= 1 && f.N != null) {
      // a streak is named by its first loss, so a second streak in the session gets its own keys and the full ladder
      const ss = g.stops.streak?.session === sess.id && g.stops.streak.first === st.first ? g.stops.streak : null;
      const key = `streak:${sess.id}:${st.first}:${st.n}`, text = `${st.n} losses in a row`, fig = money(st.sum) + wait;
      if (ss) { // after this streak's Stop: each further loss is a warning; a Continue shows as an override
        if (st.n > ss.n) add('streak', 'warning', `${key}:after`, text, fig);
        else if (ss.reason && st.n >= f.N) add('override', 'caution', null, `Override · ${ss.reason}`, fig);
      } else if (st.n >= f.N) add('streak', harmless(model.bets, 'afterStreak') ? 'warning' : 'stop', key, text, fig);
      else if (st.n === f.N - 1) add('streak', 'warning', key, text, fig);
      else if (st.n === f.N - 2) add('streak', 'caution', key, text, fig);
    }

    for (const b of f.open) {
      const where = { pageSlug: b.market.pageSlug };
      const p = lim.revengeSecs != null && b.auto?.includes('revenge') ? prevOf(model.bets, b) : null;
      if (p) {
        add('revenge', harmless(model.bets, 'revenge') ? 'caution' : 'warning', `revenge:${b.slug}`, `Bigger bet ${Math.round((b.t0 - endOf(p)) / 1000)}s after a loss`,
          `${(b.cost / p.cost).toFixed(1)}× · after ${money(p.pnl)}`, where);
      }
      if (g.brkSlugs.includes(b.slug)) add('break_violation', 'warning', `break:${b.slug}`, 'Bet during your break', '', where);
      if (L != null && ll && g.stop?.ruleId !== 'loss_limit' && b.t0 > ll.firedAt && ds.net <= -L + EPS) add('past_limit', 'warning', `past_limit:${b.slug}`, 'Past your limit', money(ds.net), where);
    }

    if (sess && lim.realityCheckMins != null) {
      const ms = now - sess.startedAt, M = lim.realityCheckMins * 60e3;
      if (ms >= M) {
        add('reality_check', 'caution', `reality:${sess.id}:${Math.floor((ms - M) / 1800e3)}`, `${fmt.duration(ms)} session`,
          `${sess.bets.length} bets · ${money(sess.net)}`, { ack: 'Got it', ackClears: true });
      }
    }
    const th = model.theta;
    if (th?.changedFrom != null) {
      add('fee_rate', 'info', `fee_rate:${th.value}`, 'Fee rate changed', `${fmt.theta(th.changedFrom)} → ${fmt.theta(th.value)}`, { ack: 'OK', ackClears: true });
    }
    if (cd) add('cooldown', 'info', null, `Cool-down after losing ${money(-cd.after, { sign: false })}`, `wait ${fmt.countdown((cd.until - now) / 1000)}`, { icon: 'break' });
    if (L == null && !model.settings.off?.lossLimit && model.key === 'ok') { // never set; switched off on purpose stays quiet
      add('no_limit', 'info', null, 'No daily loss limit', model.suggestedLoss != null ? `suggested ${money(model.suggestedLoss, { sign: false, dp: 0 })}` : '', { action: { kind: 'setLimits', label: 'Set' } });
    }
  }

  // Stale: the feed behind the hero (book while holding, else the BTC index); without a working key also the odds once stale.
  // A stopped gateway already explains a dead BRTI, and the paused item carries the Resume button.
  const label = { brti: 'BTC price', book: 'Share prices' }; // not just "Prices": "Prices down" read as "BTC fell"
  const staleOf = (k) => (feeds[k].status === 'stale' || feeds[k].status === 'down') && !(k === 'brti' && model.gateway?.stopped)
    ? `${label[k]} ${feeds[k].status === 'down' ? 'offline' : `${fmt.age(feeds[k].ageMs)} old`}` : null;
  const note = staleOf(holding ? 'book' : 'brti') ?? (model.key !== 'ok' && feeds.book.status === 'stale' ? staleOf('book') : null);
  if (note) add('stale', 'stale', null, 'Data stale', note);
  return out;
}

// Applies acks: warnings get a "Got it"; acked warnings drop to caution styling; ack-to-clear items disappear.
function visible(items, g) {
  const out = [];
  for (const i of items) {
    const acked = i.key ? !!g.inst[i.key]?.acked : false;
    if (acked && i.ackClears) continue;
    const ack = i.ack ?? (i.tier === 'warning' ? 'Got it' : null);
    out.push(acked && i.tier === 'warning' ? { ...i, tier: 'caution', ack: null } : { ...i, ack: acked ? null : ack });
  }
  // stop > break > warning > stale > caution > info; the newest wins within a tier (stable sort keeps listing order on ties)
  return out.sort((a, b) => RANK[b.tier] - RANK[a.tier] || b.at - a.at);
}

export function evaluate(model) {
  const now = model.now, base = model.guard;
  const g = structuredClone(current(base, now)), fired = [], events = [];
  if (g.brk && g.brk.until <= now) g.brk = null;
  const f = factsOf(model, g);
  if (f.hasKey) {
    // a bet placed while the Stop shows is an override with reason 'ignored'; the card closes
    // a limit switched off closes its Stop card (no override logged) and forgets that it fired today, so switching it
    // back on while still past it shows the Stop again
    for (const r of Object.keys(g.stops)) {
      if (ruleOn(r, f)) continue;
      delete g.stops[r];
      for (const k of Object.keys(g.inst)) if (g.inst[k].ruleId === r) delete g.inst[k];
    }
    if (g.stop && !ruleOn(g.stop.ruleId, f)) g.stop = null;
    // a streak Stop ends with its streak (a bet placed before it settled as a win, or a new session began), with no
    // override: the user never bet past it. Otherwise its card read "0 losses in a row". N stays lowered for the day.
    if (g.stop?.ruleId === 'streak' && f.st.n < f.N) {
      if (g.stops.streak?.reason == null) g.stops.streak.brk ??= 'ended'; // not overridden by a later limit Continue
      g.stop = null;
    }
    if (g.stop && model.bets.some((b) => b.market && b.t0 > g.stop.firedAt)) {
      events.push(...overrideStops(g, 'ignored', f));
      g.stop = null;
    }
    if (g.brk) for (const b of model.bets) if (b.market && b.t0 >= g.brk.from && b.t0 < g.brk.until && !g.brkSlugs.includes(b.slug)) g.brkSlugs.push(b.slug);
  }
  for (const it of itemsOf(model, g, f, { feeds: feedsOf(model), holding: f.open.length > 0 })) {
    if (!it.key || g.inst[it.key]) continue;
    g.inst[it.key] = { ruleId: it.ruleId, at: now, acked: false };
    if (it.tier === 'stop') {
      // a limit Stop takes the card from a streak Stop, so its stronger options (done for today) show
      if (g.stop && (it.ruleId !== 'loss_limit' || g.stop.ruleId === 'loss_limit')) g.stop.count++;
      else g.stop = { ruleId: it.ruleId, key: it.key, firedAt: now, unlockAt: now + STOP_DELAY_MS, count: (g.stop?.count ?? 0) + 1 };
      g.stops[it.ruleId] = { firedAt: now, session: f.sess?.id ?? null, n: f.st.n, reason: null, first: f.st.first };
      if (it.ruleId === 'streak') g.lowered = true;
    }
    events.push({ kind: 'rule', ruleId: it.ruleId, severity: it.tier, detail: { key: it.key, text: it.text, figure: it.figure, net: f.ds.net, fees: f.ds.fees, streak: f.st.n } });
    const [alertId, title] = it.ruleId === 'reality_check' ? ['reality_check', 'Session check'] : ALERT_OF[it.tier] ?? [];
    if (alertId) {
      fired.push({ alertId, ruleId: it.ruleId, tier: it.tier, key: it.key, title, message: it.figure ? `${it.text} · ${it.figure}` : it.text, pageSlug: it.pageSlug ?? null });
    }
  }
  return { guard: JSON.stringify(g) === JSON.stringify(base) ? base : g, fired, events };
}

// action = a G3 guard message plus `market` (added by the engine). Returns the same guard object when nothing changed.
export function applyAction(model, action) {
  const now = model.now, base = model.guard ?? initialGuard(globalThis.fmt.dayKey(now));
  const g = structuredClone(current(base, now)), f = factsOf(model, g);
  const fail = (error) => ({ guard: base, events: [], error });
  const startBreak = (kind, until) => {
    const ruleId = g.stop?.ruleId ?? null;
    for (const s of Object.values(g.stops)) if (s.reason == null) s.brk ??= kind; // the Stops behind the card end in a break
    g.brk = { kind, until, label: BREAK_TEXT[kind], from: now, ruleId };
    g.stop = null;
    return { guard: g, events: [{ kind: 'break', ruleId, severity: 'info', detail: { kind, until } }] };
  };
  switch (action?.action) {
    case 'ack': {
      const i = g.inst[action.key];
      if (!i || i.acked) return { guard: base, events: [] };
      i.acked = true;
      return { guard: g, events: [{ kind: 'ack', ruleId: i.ruleId, severity: 'info', detail: { key: action.key } }] };
    }
    case 'skipWindow': {
      const h = action.market?.horizon, len = LEN[h] * 1000;
      if (!len) return fail('No market window to skip.');
      // the window that contained the Stop; the next one when it ends within 2 minutes
      let until = windowStart(h, (g.stop?.firedAt ?? now) / 1000) * 1000 + len;
      while (until - now < 120e3) until += len;
      return startBreak('window', until);
    }
    case 'break':
      return action.minutes === 15 || action.minutes === 30 ? startBreak('timed', now + action.minutes * 60e3) : fail('A break is 15 or 30 minutes.');
    case 'doneToday':
      return startBreak('day', Math.max(globalThis.fmt.nextDayStart(now), now + 8 * 3600e3));
    case 'endBreak': {
      if (!g.brk) return { guard: base, events: [] };
      const ruleId = g.brk.ruleId;
      g.brk = null;
      return { guard: g, events: [overrideEvent(ruleId, 'break_end', f)] };
    }
    case 'hidden':
      return { guard: base, events: g.stop ? [overrideEvent(g.stop.ruleId, 'hidden', f)] : [] };
    case 'continue': {
      if (!g.stop) return fail('There is no Stop to continue past.');
      if (now < g.stop.unlockAt) return fail('Wait for the countdown to finish.');
      const reason = String(action.reason ?? '').trim();
      if (!REASON_RE.test(reason)) return fail('Type one word, 2 to 24 letters or digits.');
      const events = overrideStops(g, reason, f);
      g.stop = null;
      return { guard: g, events };
    }
    default:
      return fail('Unknown action.');
  }
}

// No position open and the newest completed crypto bet lost within revengeSecs.
export function cooldownOf(model) {
  if (model.key === 'none') return null;
  const now = model.now;
  let last = null;
  for (const b of model.bets) {
    if (!b.market) continue;
    if (b.status === 'open' && !isUnresolved(b, now)) return null;
    if (b.pnl != null && (!last || endOf(b) > endOf(last))) last = b;
  }
  const secs = activeLimits(model.settings).revengeSecs, R = secs * 1000;
  return secs != null && last && isLoss(last) && now - endOf(last) <= R
    ? { until: endOf(last) + R, after: last.pnl, typicalSecs: model.reentrySecs ?? null, lengthSecs: secs } : null;
}

export function verdictOf(model, { holding = false, feeds = feedsOf(model) } = {}) {
  const g = current(model.guard, model.now), f = factsOf(model, g);
  const items = visible(itemsOf(model, g, f, { feeds, holding }), g), top = items[0];
  if (!top) {
    const bets = (k) => `${k} bet${k === 1 ? '' : 's'}`, { fmt } = globalThis;
    const text = f.sess ? `Session ${fmt.duration(f.now - f.sess.startedAt)} · ${bets(f.sess.bets.length)}` : f.ds.bets ? `${bets(f.ds.bets)} today` : 'No bets today';
    return { id: 'calm', tier: 'calm', icon: 'dot', text, figure: '', count: 1, ack: null, action: null, staleNote: null };
  }
  const stale = items.find((i) => i.tier === 'stale');
  return {
    id: top.ruleId, tier: top.tier, icon: top.icon ?? ICON[top.tier], text: top.text, figure: top.figure,
    count: top.count ?? items.filter((i) => i.ruleId === top.ruleId).length,
    ack: top.ack ? { key: top.key, label: top.ack } : null, action: top.action ?? null,
    staleNote: stale && RANK[top.tier] > RANK.stale ? stale.figure : null,
  };
}

export function barsOf(model) {
  if (model.key === 'none') return null;
  const g = current(model.guard, model.now), f = factsOf(model, g), { lossLimit: L, feeBudget: B } = f.lim;
  const r2 = (x) => Math.round(x * 100) / 100;
  const off = model.settings.off ?? {};
  const bar = (id, value, max, tier, lowered = false) => ({ id, value, max, frac: max ? Math.round((value / max) * 1e4) / 1e4 : 0, tier, lowered,
    ...(off[{ loss: 'lossLimit', fees: 'feeBudget', streak: 'stopAfterLosses' }[id]] ? { off: true } : {}) }); // off: switched off, not just never set
  const loss = r2(Math.max(0, -f.ds.net)), fees = r2(f.ds.fees), n = f.st.n;
  const lf = L ? loss / L : 0, ff = B ? fees / B : 0;
  return [
    bar('loss', loss, L, lf >= 1 - EPS ? 'stop' : lf >= 0.8 - EPS ? 'warning' : 'calm'),
    bar('fees', fees, B, ff >= 0.8 - EPS ? 'warning' : 'calm'),
    bar('streak', n, f.N, f.N == null ? 'calm' : n >= f.N ? 'stop' : n >= 1 && n >= f.N - 2 ? 'warning' : 'calm', g.lowered),
  ];
}

export function stopCardOf(model) {
  const g = current(model.guard, model.now), f = factsOf(model, g);
  if (!g.stop || !ruleOn(g.stop.ruleId, f)) return null;
  const { fmt } = globalThis, r = g.stop.ruleId, limit = r === 'loss_limit';
  const ev = costOfTilt(model.bets, limit ? 'afterLimit' : 'afterStreak').tagged;
  const headline = ev.n >= 20 && ev.net < 0
    ? `${limit ? 'When you kept going past this limit' : 'When you kept going after a losing streak'}: ${ev.n} bets, ${fmt.money(ev.net)} after fees.`
    : 'Would you start a new bet right now if today were flat?';
  const lines = [{ label: 'Net today', value: f.ds.net, kind: 'money' }, { label: 'Fees today', value: f.ds.fees, kind: 'fee' }];
  if (f.st.n >= 2) lines.push({ label: `Last ${f.st.n} bets`, value: f.st.sum, kind: 'money' });
  else {
    const last = model.bets.filter((b) => b.market && b.pnl != null).sort((a, b) => endOf(b) - endOf(a)).slice(0, 3);
    if (last.length) lines.push({ label: `Last ${last.length} bet${last.length === 1 ? '' : 's'}`, value: last.reduce((s, b) => s + b.pnl, 0), kind: 'money' });
  }
  return {
    ruleId: r, headline, lines, unlockAt: g.stop.unlockAt,
    options: limit ? ['doneToday', 'break30'] : ['skipWindow', 'break15', 'break30'], primary: limit ? 'doneToday' : 'skipWindow',
  };
}
