// node extension/tests/shared.test.mjs  (Node 22+; no dependencies). Covers the SHARED files: ui/format.js, lib/settings.js, lib/auth.js additions.
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import { importSecret, signerFor, makeSigner } from '../lib/auth.js';
import { DEFAULT_SETTINGS, DEFAULT_PANEL, withDefaults, changeLimit, setLimitOn, setTargetRule, activeLimits, limitOn, isLooser, panelThemeOf, deckPaletteOf } from '../lib/settings.js';
await import('../ui/format.js');
const { fmt } = globalThis;
const M = '−';

// format
assert.equal(fmt.money(1.234), '+$1.23');
assert.equal(fmt.money(-4.56), `${M}$4.56`);
assert.equal(fmt.money(0), '$0.00');
assert.equal(fmt.money(-0.004), '$0.00');
assert.equal(fmt.money(1234.5), '+$1,234.50');
assert.equal(fmt.money(0.84, { sign: false }), '$0.84');
assert.equal(fmt.money(-3, { sign: false }), `${M}$3.00`);
assert.equal(fmt.money(null), '—');
assert.equal(fmt.money(NaN), '—');
assert.equal(fmt.moneyShort(1.12), '+1.1');
assert.equal(fmt.moneyShort(-9.4), `${M}9.4`);
assert.equal(fmt.moneyShort(-12.3), `${M}12`);
assert.equal(fmt.moneyShort(-1234), `${M}1.2k`);
assert.equal(fmt.moneyShort(0.01), '0');
assert.equal(fmt.cents(0.55), '55¢');
assert.equal(fmt.cents(0.315), '31.5¢');
assert.equal(fmt.cents(0.01717), '1.7¢');
assert.equal(fmt.cents(0.004), '0.4¢');
assert.equal(fmt.cents(-0.018, { sign: true }), `${M}1.8¢`);
assert.equal(fmt.cents(0.02, { sign: true }), '+2¢');
assert.equal(fmt.pct(0.46), '46%');
assert.equal(fmt.pct(0.5672, 1), '56.7%');
assert.equal(fmt.pct(0.032, 1, { sign: true }), '+3.2%');
assert.equal(fmt.pct(-0.032, 1, { sign: true }), `${M}3.2%`);
assert.equal(fmt.countdown(299.4), '4:59');
assert.equal(fmt.countdown(7), '0:07');
assert.equal(fmt.countdown(3723), '1:02:03');
assert.equal(fmt.countdown(-5), '0:00');
assert.equal(fmt.sigma(0.84), '+0.8σ');
assert.equal(fmt.sigma(-1.25), `${M}1.3σ`);
assert.equal(fmt.sigma(0.01), '0.0σ');
assert.equal(fmt.sigma(12), '≥+10σ');
assert.equal(fmt.age(9200), '9s');
assert.equal(fmt.age(125000), '2m');
assert.equal(fmt.ago(1000, 3000), 'just now');
assert.equal(fmt.ago(0, 12000), '12s ago');
assert.equal(fmt.duration(42 * 60e3), '42 min');
assert.equal(fmt.duration(72 * 60e3), '1 hr 12 min');
assert.equal(fmt.duration(60 * 60e3), '1 hr 0 min');
assert.equal(fmt.duration(30e3), 'under 1 min');
assert.equal(fmt.usd(47975.654), '$47,975.65');
assert.equal(fmt.qty(1040.55), '1,040.55');
assert.equal(fmt.qty(10), '10');
assert.equal(fmt.theta(0.06951), '0.0695');
// wall-clock labels follow the computer's zone; tz-et.mjs pins these tests to Eastern
assert.deepEqual([fmt.TZ, fmt.ZONE], ['America/New_York', 'ET']);
{ // a Central computer: CT labels, and the trading day turns at 6:00 AM CT (12:00 UTC in December)
  const { execFileSync } = await import('node:child_process');
  const code = 'await import(process.argv[1]); const f = globalThis.fmt; console.log(JSON.stringify([f.ZONE, f.clock(Date.UTC(2026, 11, 12, 22, 10)), f.dayKey(Date.UTC(2026, 11, 12, 11, 59)), f.dayKey(Date.UTC(2026, 11, 12, 12, 0)), f.nextDayStart(Date.UTC(2026, 11, 12, 22, 10))]))';
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code, new URL('../ui/format.js', import.meta.url).href], { env: { ...process.env, TZ: 'America/Chicago' } });
  assert.deepEqual(JSON.parse(out), ['CT', '4:10 PM', '2026-12-11', '2026-12-12', Date.UTC(2026, 11, 13, 12, 0)]);
}
assert.equal(fmt.timeRange(Date.UTC(2026, 11, 12, 22, 10) / 1000, Date.UTC(2026, 11, 12, 22, 15) / 1000), '5:10–5:15 PM');
assert.equal(fmt.clockShort(Date.UTC(2026, 11, 12, 22, 10)), '5:10');
assert.equal(fmt.clockSec(Date.UTC(2026, 11, 12, 17, 51, 35)), '12:51:35 PM');
assert.equal(fmt.clockSec(null), '—');
assert.equal(fmt.date(Date.UTC(2026, 11, 13, 3, 0)), 'Dec 12');
// trading day = 6:00 AM to 6:00 AM ET (winter and summer)
assert.equal(fmt.dayKey(Date.UTC(2026, 11, 12, 10, 59)), '2026-12-11');
assert.equal(fmt.dayKey(Date.UTC(2026, 11, 12, 11, 0)), '2026-12-12');
assert.equal(fmt.nextDayStart(Date.UTC(2026, 11, 12, 22, 10)), Date.UTC(2026, 11, 13, 11, 0));
assert.equal(fmt.nextDayStart(Date.UTC(2026, 6, 12, 22, 10)), Date.UTC(2026, 6, 13, 10, 0));
// the day still turns at 6:00 AM on the DST change days (the clocks move at 2 AM, inside the previous trading day)
assert.equal(fmt.dayKey(Date.UTC(2027, 2, 14, 9, 59)), '2027-03-13'); // 5:59 EDT
assert.equal(fmt.dayKey(Date.UTC(2027, 2, 14, 10, 0)), '2027-03-14'); // 6:00 EDT
assert.equal(fmt.dayKey(Date.UTC(2026, 10, 1, 10, 0)), '2026-10-31'); // 5:00 EST
assert.equal(fmt.dayKey(Date.UTC(2026, 10, 1, 11, 0)), '2026-11-01'); // 6:00 EST
assert.equal(fmt.nextDayStart(Date.UTC(2027, 2, 13, 22, 0)), Date.UTC(2027, 2, 14, 10, 0));
// index gap: unsigned, a word carries the direction, decimals follow the price level
assert.equal(fmt.gap(41.2, 47976), '$41 above');
assert.equal(fmt.gap(-41.2, 47976), '$41 below');
assert.equal(fmt.gap(3.456, 2400), '$3.5 above');
assert.equal(fmt.gap(0.456, 140), '$0.46 above');
assert.equal(fmt.gap(-0.0012, 2.1), '$0.0012 below');
assert.equal(fmt.gap(62, 47976, { unit: false }), '62 above');
assert.equal(fmt.gap(null, 47976), '—');
assert.equal(fmt.cents(0.0172, { dp: 1 }), '1.7¢');
assert.equal(fmt.cents(0.02, { dp: 1 }), '2.0¢');
assert.equal(fmt.cents(0.5672, { dp: 1 }), '56.7¢');
assert.equal(fmt.cents(0.55, { dp: 0 }), '55¢');
assert.equal(fmt.sigma(-0.84, { unsigned: true }), '0.8σ');
assert.deepEqual(fmt.units('+$0.79'), [{ text: '+', unit: false }, { text: '$', unit: true }, { text: '0.79', unit: false }]);

// tokens: every text/background pair the spec uses reaches 4.5:1 (WCAG AA), in both side palettes
{
  const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const css = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../ui/tokens.css'), 'utf8');
  const block = (sel) => Object.fromEntries([...css.slice(css.indexOf(sel)).split('}')[0].matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2]]));
  const base = block(':root,'), pm = { ...base, ...block(':root[data-palette="pm"]') };
  const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const PAIRS = [
    ...['--text-1', '--text-2', '--text-3'].flatMap((t) => ['--bg-0', '--bg-1', '--bg-2'].map((b) => [t, b])),
    ['--text-1', '--bg-3'], ['--text-2', '--bg-3'], ['--text-1', '--bg-4'], ['--text-2', '--bg-4'],
    ...['--up-text', '--down-text', '--gain', '--loss', '--warn'].flatMap((t) => ['--bg-0', '--bg-1', '--bg-2'].map((b) => [t, b])),
    ['--warn', '--warn-fill'], ['--text-1', '--warn-fill'], ['--bad-text', '--bad-fill'], ['--text-1', '--bad-fill'], ['--text-2', '--bad-fill'],
    ['--on-strong', '--bad-strong'], ['--text-1', '--up-fill'], ['--text-1', '--down-fill'], ['--gain', '--gain-fill'], ['--loss', '--loss-fill'],
    ['--feed-live', '--bg-0'], ['--feed-stale', '--bg-0'],
  ];
  for (const [name, pal] of [['default', base], ['pm', pm]]) for (const [t, b] of PAIRS) {
    assert.ok(pal[t] && pal[b], `token missing: ${t} or ${b}`);
    assert.ok(ratio(pal[t], pal[b]) >= 4.5, `${name}: ${t} on ${b} is ${ratio(pal[t], pal[b]).toFixed(2)}:1`);
  }

// dashboard themes: the same pairs per theme and side palette, plus every heatmap shade (Market lab, Tilt setups):
// cell text on color-mix(in oklab, --heat-loss|gain|n t%, --heat-0) for t in 0–1, deep text from 0.55 (ui.js heat),
// and the --text-2 of thin cells (under 100 windows, drawn at 0.4× depth).
{
  const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = (css) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim().replace(/\s+/g, ' '), Object.fromEntries([...m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);?/g)].map((d) => [d[1], d[2].trim()]))]);
  const vars = (css, sel) => Object.assign({}, ...blocks(css).filter(([s]) => s.split(',').map((x) => x.trim()).includes(sel)).map(([, v]) => v));
  const tokens = read('ui/tokens.css'), dash = read('dashboard/dashboard.css');
  const resolve = (map, v, depth = 0) => { const m = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(v ?? ''); return m && depth < 10 ? resolve(map, map[m[1]] ?? m[2], depth + 1) : v; };
  const hex = (map, k) => { const v = resolve(map, map[k]); assert.ok(/^#[0-9a-f]{6}$/i.test(v ?? ''), `${map.__name}: ${k} must resolve to a 6-digit hex, got ${v}`); return v; };
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  const toLab = (h) => { const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(h.slice(i, i + 2), 16) / 255));
    const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]; };
  const toHex = ([L, A, B]) => { const [l, m, s] = [L + 0.3963377774 * A + 0.2158037573 * B, L - 0.1055613458 * A - 0.0638541728 * B, L - 0.0894841775 * A - 1.291485548 * B].map((x) => x ** 3);
    return `#${[4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
      .map((c) => Math.round(Math.min(1, Math.max(0, gam(Math.min(1, Math.max(0, c))))) * 255).toString(16).padStart(2, '0')).join('')}`; };
  const mix = (a, b, t) => { const [x, y] = [toLab(a), toLab(b)]; return toHex(x.map((v, i) => v * t + y[i] * (1 - t))); };
  const themes = ['classic', ...fs.readdirSync(path.join(dir, 'dashboard/themes')).filter((f) => f.endsWith('.css')).map((f) => f.slice(0, -4))];
  for (const th of themes) for (const pal of ['default', 'pm']) {
    const css = th === 'classic' ? '' : read(`dashboard/themes/${th}.css`), T = `:root[data-theme="${th}"]`;
    const map = { ...vars(tokens, ':root'), ...(pal === 'pm' ? vars(tokens, ':root[data-palette="pm"]') : {}), ...vars(dash, ':root'),
      ...vars(css, T), ...(pal === 'pm' ? vars(css, `${T}[data-palette="pm"]`) : {}), __name: `${th}/${pal}` };
    for (const [t, b] of PAIRS) { const r = ratio(hex(map, t), hex(map, b)); assert.ok(r >= 4.5, `${map.__name}: ${t} on ${b} is ${r.toFixed(2)}:1`); }
    const h0 = hex(map, '--heat-0'), txt = hex(map, '--heat-text'), thin = hex(map, '--text-2');
    for (const [k, dk] of [['--heat-loss', '--heat-text-deep-neg'], ['--heat-gain', '--heat-text-deep-pos'], ['--heat-n', '--heat-text-deep-n']]) {
      const c = hex(map, k), deep = hex(map, map[dk] ? dk : '--heat-text-deep'); // per-hue deep text, else the shared one
      for (let i = 0; i <= 50; i++) {
        const t = i / 50, bg = mix(c, h0, t), fg = t >= 0.55 ? deep : txt;
        assert.ok(ratio(fg, bg) >= 4.5, `${map.__name}: heat text on ${k} at ${t.toFixed(2)} (${bg}) is ${ratio(fg, bg).toFixed(2)}:1`);
        if (t <= 0.4) assert.ok(ratio(thin, bg) >= 4.5, `${map.__name}: thin-cell --text-2 on ${k} at ${t.toFixed(2)} (${bg}) is ${ratio(thin, bg).toFixed(2)}:1`);
      }
    }
  }
}
}

// settings: defaults, instant limit changes and the on/off switches
const s0 = withDefaults(undefined);
assert.deepEqual(s0.limits, DEFAULT_SETTINGS.limits); assert.deepEqual(s0.off, { stopAfterLosses: true, revengeSecs: true }); // these two start off
assert.equal(withDefaults({ limits: { lossLimit: 15 } }).limits.stopAfterLosses, 4);
assert.ok(isLooser('lossLimit', 15, 20) && isLooser('lossLimit', 15, null) && !isLooser('lossLimit', null, 15));
assert.ok(isLooser('revengeSecs', 90, 60) && !isLooser('revengeSecs', 90, 120));
const t = 1_000_000;
let r = changeLimit(s0, 'lossLimit', 15, t); // first set applies now
assert.equal(r.settings.limits.lossLimit, 15); assert.equal(r.event.severity, 'info'); assert.equal(r.settings.limitsSetAt, t);
r = changeLimit(r.settings, 'lossLimit', 10, t + 1); // lower: instant
assert.equal(r.settings.limits.lossLimit, 10);
r = changeLimit(r.settings, 'lossLimit', 30, t + 2); // raise: also instant now (no 24h wait), logged as an override
assert.equal(r.settings.limits.lossLimit, 30); assert.equal(r.event.severity, 'override'); assert.equal(r.event.detail.step, 'applied');
assert.equal(r.settings.pending, undefined);
assert.equal(changeLimit(r.settings, 'lossLimit', 30, t + 3).event, null); // the current value is no change
assert.equal(changeLimit(s0, 'revengeSecs', 30).settings.limits.revengeSecs, 30); // a shorter re-entry window (looser) applies at once too
assert.throws(() => changeLimit(s0, 'stopAfterLosses', null), /its switch in Settings/);
assert.throws(() => changeLimit(s0, 'stopAfterLosses', 1), /from 2 to 10/);
assert.equal(changeLimit(s0, 'stopAfterLosses', 3).settings.limits.stopAfterLosses, 3);
// a change still pending from the old 24h lock applies on load, so nothing stays stuck
const old = withDefaults({ limits: { stopAfterLosses: 4 }, pending: { stopAfterLosses: { value: 5, requestedAt: t, effectiveAt: t + 864e5 } } });
assert.equal(old.limits.stopAfterLosses, 5); assert.equal(old.pending, undefined);
// every limit has a switch: off keeps the value, the guardrails see null, switching on restores it
for (const f of Object.keys(DEFAULT_SETTINGS.limits)) {
  const base = setLimitOn(changeLimit(s0, f, f === 'lossLimit' ? 20 : f === 'feeBudget' ? 5 : s0.limits[f] ?? 1, t).settings, f, true, t).settings;
  const off = setLimitOn(base, f, false, t + 1);
  assert.equal(off.settings.off[f], true); assert.equal(off.settings.limits[f], base.limits[f]); assert.equal(off.event.detail.step, 'off');
  assert.equal(activeLimits(off.settings)[f], null); assert.equal(limitOn(off.settings, f), false);
  assert.equal(setLimitOn(off.settings, f, false).event, null); // already off
  const on = setLimitOn(off.settings, f, true, t + 2);
  assert.equal(activeLimits(on.settings)[f], base.limits[f]); assert.equal(on.settings.off[f], false); assert.equal(on.event.detail.step, 'on');
}
// sell target rule: 2Ã— by default; each mode keeps its number; bad values are refused or fall back
assert.deepEqual(s0.target, { mode: 'multiple', multiple: 2, price: 50, profit: 10 });
assert.deepEqual(setTargetRule(setTargetRule(s0, 'mode', 'price'), 'price', 61).target, { mode: 'price', multiple: 2, price: 61, profit: 10 });
assert.equal(setTargetRule(s0, 'multiple', '2.555').target.multiple, 2.56);
assert.throws(() => setTargetRule(s0, 'multiple', 1), /from 1.01 to 98/); assert.throws(() => setTargetRule(s0, 'price', 100), /from 1 to 99/); assert.throws(() => setTargetRule(s0, 'mode', 'x'), /Unknown/);
assert.deepEqual(withDefaults({ target: { mode: 'bogus', price: 500 } }).target, s0.target);
assert.throws(() => setLimitOn(s0, 'lossLimit', true), /Enter an amount/); // never set: on needs a value
assert.equal(limitOn(s0, 'lossLimit'), false); assert.equal(limitOn(s0, 'stopAfterLosses'), false); assert.equal(limitOn(s0, 'revengeSecs'), false);
assert.equal(limitOn(withDefaults(JSON.parse(JSON.stringify(setLimitOn(s0, 'stopAfterLosses', true).settings))), 'stopAfterLosses'), true); // switched on stays on after a save and reload
assert.deepEqual(withDefaults({ off: { revengeSecs: true, bogus: true, feeBudget: false } }).off, { stopAfterLosses: true, revengeSecs: true, feeBudget: false });
assert.equal(withDefaults({ alerts: { guard_stop: false, window_open: true }, recorder: true }).alerts.guard_stop, true); // the Stop tone cannot be switched off
assert.equal(withDefaults({ recorder: true }).recorder, undefined);
// panel theme: follows the dashboard by default, or keeps its own; anything unknown falls back to following
assert.equal(panelThemeOf(withDefaults({})), 'frost');
assert.equal(panelThemeOf(withDefaults({ theme: 'obsidian' })), 'obsidian');
assert.equal(panelThemeOf(withDefaults({ theme: 'obsidian', panelTheme: 'instrument' })), 'instrument');
assert.equal(panelThemeOf(withDefaults({ theme: 'classic', panelTheme: 'bogus' })), 'classic');
assert.equal(withDefaults({ panelTheme: 'bogus' }).panelTheme, 'dashboard');
assert.equal(withDefaults({}).record, false); // the recorder ships off (it keeps a signed socket open all day)
assert.equal(withDefaults({ recorder: true }).record, false); // a stale `recorder: true` never switches it on
// side colors: 'default' (blue/orange) or 'pm' (green/red); the deck follows them unless set on its own
assert.deepEqual([withDefaults({}).palette, withDefaults({}).deckPalette], ['default', 'same']);
assert.deepEqual([withDefaults({ palette: 'bogus' }).palette, withDefaults({ deckPalette: 'bogus' }).deckPalette], ['default', 'same']);
assert.equal(deckPaletteOf(withDefaults({ palette: 'pm' })), 'pm');
assert.equal(deckPaletteOf(withDefaults({ palette: 'pm', deckPalette: 'default' })), 'default');
assert.equal(deckPaletteOf(withDefaults({ deckPalette: 'pm' })), 'pm');
assert.deepEqual(DEFAULT_PANEL.aids, { waves: true, project: true }); // both aids show until the panel's keys turn them off

// icons: every name renders, decorative by default, labelled on request
await import('../ui/icons.js');
for (const n of globalThis.pmhIcons.NAMES) assert.match(globalThis.pmhIcons.svg(n), /^<svg class="ic ic-[a-z]+" [^>]*aria-hidden="true"/);
assert.match(globalThis.pmhIcons.svg('up', { label: 'Up' }), /role="img" aria-label="Up"/);
assert.throws(() => globalThis.pmhIcons.svg('nope'));

// auth: the stored key is non-extractable and signs like makeSigner
const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(64))));
const key = await importSecret(secret);
assert.equal(key.extractable, false);
const h = await signerFor('kid', key)('GET', '/v1/account/balances?x=1');
assert.equal(h['X-PM-Access-Key'], 'kid'); assert.ok(h['X-PM-Signature'].length > 80);
// the engine stamps requests with its server-corrected clock
assert.equal((await signerFor('kid', key, () => 1765577000123.6)('GET', '/v1/x'))['X-PM-Timestamp'], '1765577000124');
await assert.rejects(importSecret('not base64!'), /does not look right/);
await assert.rejects(makeSigner('', secret), /does not look right/);
assert.throws(() => signerFor('', key), /does not look right/);

// read-only guarantee: shipped code (everything outside tests/) never names an order endpoint or sends a write method
const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'tests' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
for (const f of walk(EXT).filter((f) => /\.(m?js|html)$/.test(f))) {
  const src = fs.readFileSync(f, 'utf8');
  assert.ok(!/\/v1\/orders?\b|\/orders?\//i.test(src), `order endpoint in ${f}`);
  assert.ok(!/method\s*:\s*['"`](POST|PUT|PATCH|DELETE)/i.test(src), `write method in ${f}`);
}
console.log('shared ok');

// bundled theme fonts: every face dashboard/fonts.css declares exists and is a real woff2 (a missing file would fall
// back to system fonts silently), and each theme's first font has a face
{
  const fs = await import('node:fs'), path = await import('node:path'), { fileURLToPath } = await import('node:url');
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), css = fs.readFileSync(path.join(dir, 'dashboard/fonts.css'), 'utf8');
  const faces = [...css.matchAll(/font-family:\s*"([^"]+)"[^}]*url\("\.\.\/(fonts\/[^"]+)"\)/g)];
  assert.ok(faces.length >= 3, 'fonts.css declares faces');
  for (const [, fam, file] of faces) {
    const p = path.join(dir, file);
    assert.ok(fs.existsSync(p), `${fam}: ${file} missing`);
    assert.equal(fs.readFileSync(p).subarray(0, 4).toString('latin1'), 'wOF2', `${file} is not woff2`);
  }
  const declared = new Set(faces.map((f) => f[1]));
  for (const th of fs.readdirSync(path.join(dir, 'dashboard/themes'))) {
    for (const [, first] of fs.readFileSync(path.join(dir, 'dashboard/themes', th), 'utf8').matchAll(/--(?:font-[\w-]+|ob-mono):\s*"([^"]+)"/g)) {
      if (!/^Segoe/.test(first)) assert.ok(declared.has(first), `${th}: "${first}" has no @font-face in fonts.css`);
    }
  }
}
