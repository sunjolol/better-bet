// Display formatting (SHARED). One file for the panel, the extension pages and the engine.
// Classic-script safe on purpose (no import/export): content scripts are classic scripts.
//   content script : listed before content/panel.js in manifest content_scripts.js
//   extension page : <script src="ui/format.js"></script>, or `import '../ui/format.js'` from a module
//   node test      : await import('../ui/format.js')
// then use globalThis.fmt. Negatives use U+2212 (−). Missing values (null, undefined, NaN, ±Infinity) render as an em dash.
//
// Units (convert at the call site): clock, clockSec, clockShort, date, ago, dayKey, nextDayStart take epoch ms;
// countdown takes seconds; timeRange takes epoch seconds; age and duration take a length in ms.
// Every wall-clock time and date is shown in the computer's own time zone (TZ, labelled ZONE, e.g. "CT"), and the
// trading day turns at 6:00 AM in it. polymarket.us labels its windows in ET, so the panel can read an hour off the page.
(() => {
  const MINUS = '−';
  const DASH = '—';
  // read once per page: a long-lived engine keeps the zone it started in until the extension restarts
  let TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
  try { new Intl.DateTimeFormat('en-US', { timeZone: TZ }); } catch { TZ = 'UTC'; } // e.g. 'Etc/Unknown' when the OS zone can't be mapped
  const zoneName = (style) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: style }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
  let ZONE;
  try { ZONE = zoneName('shortGeneric'); } catch { ZONE = zoneName('short'); } // "CT"; older engines: "CST"
  if (!ZONE || ZONE.length > 5) ZONE = zoneName('short'); // outside North America shortGeneric is "Germany Time": use "GMT+1"
  const DAY_START_HOUR = 6; // the trading day runs 6:00 AM to 6:00 AM local, so a late-night session never resets at midnight
  const ok = (x) => typeof x === 'number' && Number.isFinite(x);
  const grp = (n, dp) => n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const signOf = (r, sign) => (r < 0 ? MINUS : r > 0 && sign ? '+' : '');

  // Dollars. money(1.234) "+$1.23" · money(-4.56) "−$4.56" · money(0) "$0.00" · money(1234.5) "+$1,234.50"
  // sign:false for amounts that are not P&L (stakes, fees, balances, limits): money(0.84, {sign:false}) "$0.84"
  function money(x, { sign = true, dp = 2 } = {}) {
    if (!ok(x)) return DASH;
    const r = Number(x.toFixed(dp)); // rounds first so -0.004 is "$0.00", not "−$0.00"
    return `${signOf(r, sign)}$${grp(Math.abs(r), dp)}`;
  }

  // Compact dollars for the rail (≤ 5 chars). moneyShort(1.12) "+1.1" · (-9.4) "−9.4" · (-12.3) "−12" · (-1234) "−1.2k"
  function moneyShort(x) {
    if (!ok(x)) return DASH;
    const a = Math.abs(x);
    const body = a < 9.95 ? a.toFixed(1) : a < 999.5 ? a.toFixed(0) : `${(a / 1000).toFixed(a < 9950 ? 1 : 0)}k`;
    return Number(body.replace('k', '')) === 0 ? '0' : `${x < 0 ? MINUS : '+'}${body}`;
  }

  // Index gap to the line, never signed (+/− is reserved for money): gap(41.2, 47976) "$41 above" · gap(-0.0012, 2.1) "$0.0012 below".
  // Decimals follow the asset's price level: ≥10,000 → 0 (BTC) · ≥1,000 → 1 (ETH) · ≥10 → 2 (SOL) · else 4 (XRP).
  // unit:false drops the "$": gap(62, 47976, {unit:false}) "62 above"; word:false drops the direction when a word
  // next to it carries it ("ahead $9"): gap(-8.6, 47976, {word:false}) "$9"
  function gap(x, ptb, { unit = true, word = true } = {}) {
    if (!ok(x)) return DASH;
    const dp = !ok(ptb) || ptb >= 10000 ? 0 : ptb >= 1000 ? 1 : ptb >= 10 ? 2 : 4;
    return `${unit ? '$' : ''}${grp(Math.abs(x), dp)}${word ? ` ${x >= 0 ? 'above' : 'below'}` : ''}`;
  }

  // Price or per-contract amount given in dollars, shown in cents. cents(0.55) "55¢" · (0.315) "31.5¢" · (0.01717) "1.7¢"
  // Default: whole cents print without a decimal, everything else with one. dp:0 or dp:1 fixes the decimals
  // (prices dp:0, fees and all-in prices dp:1: cents(0.02, {dp:1}) "2.0¢"). sign:true for signed amounts: cents(-0.018, {sign:true}) "−1.8¢"
  function cents(p, { sign = false, dp } = {}) {
    if (!ok(p)) return DASH;
    if (dp === 0 || dp === 1) {
      const r = Number((p * 100).toFixed(dp));
      return `${signOf(r, sign)}${Math.abs(r).toFixed(dp)}¢`;
    }
    const c = Math.round(p * 1000) / 10; // one decimal of a cent
    const whole = Math.abs(c - Math.round(c)) < 0.05;
    const body = whole ? String(Math.abs(Math.round(c))) : Math.abs(c).toFixed(1);
    return `${signOf(whole ? Math.round(c) : c, sign)}${body}¢`;
  }

  // Fraction 0..1 as a percent. pct(0.46) "46%" · pct(0.5672, 1) "56.7%" · pct(0.032, 1, {sign:true}) "+3.2%"
  function pct(x, dp = 0, { sign = false } = {}) {
    if (!ok(x)) return DASH;
    const r = Number((x * 100).toFixed(dp));
    return `${signOf(r, sign)}${Math.abs(r).toFixed(dp)}%`;
  }

  // Seconds to a clock. countdown(299.4) "4:59" · (7) "0:07" · (3723) "1:02:03" · negative "0:00"
  function countdown(sec) {
    if (!ok(sec)) return DASH;
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }

  // Distance in standard deviations. sigma(0.84) "+0.8σ" · (-1.25) "−1.3σ" · (0) "0.0σ" · beyond ±10 "≥+10σ"
  // unsigned:true when a word carries the direction ("$41 below · 0.8σ"): sigma(-0.84, {unsigned:true}) "0.8σ"
  function sigma(z, { unsigned = false } = {}) {
    if (!ok(z)) return DASH;
    if (unsigned) z = Math.abs(z);
    if (Math.abs(z) >= 9.95) return unsigned ? '≥10σ' : z > 0 ? '≥+10σ' : `≤${MINUS}10σ`;
    const r = Number(z.toFixed(1));
    return `${unsigned ? '' : signOf(r, true)}${Math.abs(r).toFixed(1)}σ`;
  }

  // A lead in words for a σ distance (the σ itself goes in tooltips): lead(0.3) "coin-flip" · (0.84) "small lead"
  // · (1.5) "solid lead" · (2.4) "big lead" · null ""
  function lead(z) {
    if (!ok(z)) return '';
    const a = Math.abs(z);
    return a < 0.5 ? 'coin-flip' : a < 1 ? 'small lead' : a < 2 ? 'solid lead' : 'big lead';
  }

  // Age of something in ms, for chips: age(9200) "9s" · (125000) "2m" · (4e6) "1h" · (2e8) "2d"
  function age(ms) {
    if (!ok(ms)) return DASH;
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  }

  // Relative time of a past timestamp: "just now" (< 5s) · "12s ago" · "3m ago" · "2h ago" · "3d ago"
  function ago(ts, now = Date.now()) {
    if (!ok(ts)) return DASH;
    return now - ts < 5000 ? 'just now' : `${age(now - ts)} ago`;
  }

  // Elapsed time for session clocks: duration(42*60e3) "42 min" · (72*60e3) "1 hr 12 min" · (30e3) "under 1 min"
  function duration(ms) {
    if (!ok(ms)) return DASH;
    const m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 1) return 'under 1 min';
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr ${m % 60} min`;
  }

  // Local wall-clock time: clock(ms) "5:10 PM". Add " " + fmt.ZONE once per surface.
  const clock = (ms) => (ok(ms) ? new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }) : DASH);
  // With seconds: clockSec(ms) "12:51:35 PM"
  const clockSec = (ms) => (ok(ms) ? new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: TZ }) : DASH);
  // Short local time without AM/PM, for dense rows: clockShort(ms) "5:10"
  const clockShort = (ms) => (ok(ms) ? clock(ms).replace(/\s?[AP]M$/, '') : DASH);

  // Window label from unix seconds: timeRange(start, end) "5:10–5:15 PM" (meridiem once when both share it)
  function timeRange(startSec, endSec) {
    if (!ok(startSec) || !ok(endSec)) return DASH;
    const a = clock(startSec * 1000), b = clock(endSec * 1000);
    const ma = a.slice(-2), mb = b.slice(-2);
    return ma === mb ? `${a.slice(0, -3)}–${b}` : `${a}–${b}`;
  }

  // Local date: date(ms) "Dec 12"; with year when not this year: "Dec 12, 2025"
  const ymd = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const partsOf = (ms) => Object.fromEntries(ymd.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  function date(ms) {
    if (!ok(ms)) return DASH;
    const sameYear = partsOf(ms).year === partsOf(Date.now()).year;
    return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: TZ, ...(sameYear ? {} : { year: 'numeric' }) });
  }

  // Trading day (not formatting, but every context must agree on it): dayKey(ms) "2026-12-12" for 6:00 AM Dec 12 up to 5:59:59 AM Dec 13.
  // From the local wall clock, not ms − 6h: on a DST Sunday 6 hours of absolute time is not 6 wall-clock hours.
  const ymdh = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' });
  function dayKey(ms) {
    if (!ok(ms)) return DASH;
    const p = Object.fromEntries(ymdh.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
    return new Date(Date.UTC(p.year, p.month - 1, p.day - (p.hour < DAY_START_HOUR ? 1 : 0))).toISOString().slice(0, 10);
  }
  // Epoch ms of the next 6:00 AM local after ms. Every zone's offset is a whole number of quarter hours, so stepping
  // whole UTC quarter hours lands on it exactly.
  function nextDayStart(ms) {
    const k = dayKey(ms);
    let t = Math.floor(ms / 900e3) * 900e3;
    while (dayKey(t) === k) t += 900e3;
    return t;
  }

  // Index level (BRTI) and other unsigned USD prices: usd(47975.654) "$47,975.65"
  const usd = (x, dp = 2) => (ok(x) ? `${x < 0 ? MINUS : ''}$${grp(Math.abs(x), dp)}` : DASH);

  // Contracts: qty(10) "10" · (10.5) "10.5" · (1040.55) "1,040.55"
  const qty = (x) => (ok(x) ? `${x < 0 ? MINUS : ''}${Math.abs(x).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : DASH);

  // Plain number with grouping: num(1234.5, 1) "1,234.5"; num(-3) "−3"
  const num = (x, dp = 0) => (ok(x) ? `${x < 0 ? MINUS : ''}${grp(Math.abs(x), dp)}` : DASH);

  // Fee coefficient: theta(0.06951) "0.0695"
  const theta = (x) => (ok(x) ? x.toFixed(4) : DASH);

  // Splits a formatted value so "$" and "¢" can be drawn smaller and dimmer (hero, KPI tiles):
  // units("+$0.79") [{text:"+",unit:false},{text:"$",unit:true},{text:"0.79",unit:false}]
  const units = (s) => String(s).split(/([$¢])/).filter(Boolean).map((text) => ({ text, unit: text === '$' || text === '¢' }));

  globalThis.fmt = Object.freeze({
    MINUS, DASH, TZ, ZONE, DAY_START_HOUR,
    money, moneyShort, gap, cents, pct, countdown, sigma, lead, age, ago, duration,
    clock, clockSec, clockShort, timeRange, date, dayKey, nextDayStart, usd, qty, num, theta, units,
  });
})();
