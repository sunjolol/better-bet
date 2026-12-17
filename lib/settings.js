// Settings contract (SHARED). Stored in chrome.storage.local under the key 'settings'; only the dashboard writes it.
// The service worker relays it to the engine (offscreen documents cannot use chrome.storage).
// Every limit change and every on/off switch applies at once (the user asked for this; the old 24h raise lock is gone).
// Pure functions: the caller saves the returned settings and logs the returned event (engine/db.js logEvent).

export const SETTINGS_KEY = 'settings';
export const PANEL_KEY = 'panel'; // panel-only prefs, written by the content script: { width, collapsed, followSeries, aids }
export const DEFAULT_PANEL = Object.freeze({ width: 360, collapsed: false, followSeries: 'btc-5m', aids: { waves: true, project: true } });
export const GUARD_MIN_VOLUME = 0.3; // the Stop and Warning tones can be turned down but never off

export const THEMES = Object.freeze(['frost', 'obsidian', 'instrument', 'classic']);
export const PALETTES = Object.freeze(['default', 'pm']);
export const DEFAULT_SETTINGS = Object.freeze({
  v: 1,
  onboarded: false,
  limits: { lossLimit: null, feeBudget: null, stopAfterLosses: 4, revengeSecs: 90, realityCheckMins: 60 },
  // field -> true while its switch is off, false once switched on; the value stays in limits, so switching back on restores
  // it. The losing-streak Stop and the cool-down start off: the user's call (2026-12-16), their values are placeholders.
  off: { stopAfterLosses: true, revengeSecs: true },
  limitsSetAt: null, // ms of the last limit change or switch; quoted on the Stop card ("you set this at 9:12 AM")
  // guard_stop has no toggle in Settings and is always treated as true. final_minute and settled are off: a tone
  // every window is a slot-machine rhythm. Non-guard tones play only when no panel is visible (target_hit always plays).
  alerts: { target_hit: true, final_minute: false, settled: false, stale: true, guard_warning: true, guard_stop: true, reality_check: true, value_buy: true, whale_signal: true },
  volume: 0.6, // 0..1, multiplies every tone; guard tones use max(volume, GUARD_MIN_VOLUME)
  notifications: true,
  palette: 'default', // 'default' (Up blue / Down orange) | 'pm' (Up green / Down red): "Side colors (panel and dashboard)"
  deckPalette: 'same', // "Deck colors": 'same' (as palette) | 'default' | 'pm'
  theme: 'frost', // the dashboard's look (THEMES)
  panelTheme: 'dashboard', // the panel's look on polymarket.us: 'dashboard' (same as theme) or one of THEMES
  watchSeries: ['btc-5m'], // series the dashboard treats as "current" when no panel is open (skipWindow from the dashboard)
  record: false, // the per-second recorder keeps a signed socket open all day, so it stays off until the user turns it on
  // Value snipe (BTC only): a chime when every rule of the window's length holds. minOdds is a whole percent.
  // quiet: no value alert while a cool-down, break or stop shows (the user tilts after losses).
  value: { '5m': { on: false, minMins: 3, maxGap: 100, minOdds: 67 }, '15m': { on: true, minMins: 9, maxGap: 150, minOdds: 67 }, quiet: true },
  // Where a new position's sell target starts (engine/position.js startTarget): 'multiple' of the money put in, after every
  // fee (2×: the user's pick, 2026-12-16); 'price' in cents; 'profit' in cents a share after fees; 'none'. Each mode keeps
  // its own number, so switching back restores it. 50¢ and +10¢ start where the old fixed rule put targets.
  target: { mode: 'multiple', multiple: 2, price: 50, profit: 10 },
  // Whales (engine/whales.js): which of the four whale moves the panel's card shows and chimes for; all four made money to
  // copy in the research. quiet: no whale chime while a cool-down, break or stop shows, as for the value snipe.
  whales: { top: true, favorite: true, agree: true, fade: true, quiet: true },
});

// Sell target ranges. Prices tick from 1¢ to 99¢, so a fixed price or a per-share profit can only land in there; a
// multiple at or under 1 is no profit, and a 1¢ share sold at 99¢ is the most any share can make (about 98×).
export const TARGET_RULES = Object.freeze({
  multiple: { min: 1.01, max: 98, dp: 2 },
  price: { min: 1, max: 99, dp: 0 },
  profit: { min: 1, max: 98, dp: 0 },
});
export const TARGET_MODES = Object.freeze(['multiple', 'price', 'profit', 'none']);

// Value snipe rule ranges, per field (minMins also stays under the window's length).
export const VALUE_RULES = Object.freeze({
  minMins: { min: 1, max: 14 },
  maxGap: { min: 1, max: 5000 },
  minOdds: { min: 51, max: 99 },
});

// Per field: valid range, whether the value may be empty (a loss limit or fee budget never set), and which direction
// loosens the guardrail (only used to keep a looser suggestion from being the one-click button).
export const LIMITS = Object.freeze({
  lossLimit: { min: 1, max: 10000, step: 0.01, nullable: true, looser: 'up' },
  feeBudget: { min: 0.5, max: 1000, step: 0.01, nullable: true, looser: 'up' },
  stopAfterLosses: { min: 2, max: 10, step: 1, nullable: false, looser: 'up' },
  revengeSecs: { min: 30, max: 600, step: 1, nullable: false, looser: 'down' },
  realityCheckMins: { min: 15, max: 240, step: 1, nullable: false, looser: 'up' },
});

const clone = (x) => JSON.parse(JSON.stringify(x));

// Stored object (possibly partial or from an older version) -> complete settings.
export function withDefaults(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const d = clone(DEFAULT_SETTINGS);
  const out = { ...d, ...s, limits: { ...d.limits, ...s.limits }, off: { ...d.off, ...s.off }, alerts: { ...d.alerts, ...s.alerts, guard_stop: true } };
  out.target = { ...d.target, ...s.target };
  out.whales = { ...d.whales, ...s.whales };
  if (!TARGET_MODES.includes(out.target.mode)) out.target.mode = d.target.mode;
  for (const [f, r] of Object.entries(TARGET_RULES)) if (!(out.target[f] >= r.min && out.target[f] <= r.max)) out.target[f] = d.target[f];
  out.value = { ...d.value, ...s.value, '5m': { ...d.value['5m'], ...s.value?.['5m'] }, '15m': { ...d.value['15m'], ...s.value?.['15m'] } };
  // the 24h raise queue is gone: a change still waiting in older settings applies now, so nothing stays stuck
  for (const [f, p] of Object.entries(s.pending ?? {})) if (LIMITS[f] && p && 'value' in p) out.limits[f] = p.value;
  for (const f of Object.keys(out.off)) if (!LIMITS[f]) delete out.off[f]; else out.off[f] = !!out.off[f]; // false = switched on: kept, so a default-off limit stays on
  if (!THEMES.includes(out.theme)) out.theme = d.theme;
  if (!THEMES.includes(out.panelTheme)) out.panelTheme = d.panelTheme;
  if (!PALETTES.includes(out.palette)) out.palette = d.palette;
  if (out.deckPalette !== 'same' && !PALETTES.includes(out.deckPalette)) out.deckPalette = d.deckPalette;
  delete out.pending; delete out.alerts.window_open; delete out.recorder; // removed (older stored settings may still carry them)
  return out;
}

// The theme the panel shows, from complete settings (content/panel.js repeats this: content scripts cannot import).
export const panelThemeOf = (s) => (s.panelTheme === 'dashboard' ? s.theme : s.panelTheme);
// The deck's side colors, from complete settings (content/deck.js repeats this: content scripts cannot import).
export const deckPaletteOf = (s) => (s.deckPalette === 'same' ? s.palette : s.deckPalette);

function validate(field, value) {
  const r = LIMITS[field];
  if (!r) throw new Error(`Unknown limit: ${field}`);
  if (value === null) { if (r.nullable) return null; throw new Error('Enter a number, or turn this limit off with its switch in Settings.'); }
  const v = Number(value);
  if (!Number.isFinite(v) || v < r.min || v > r.max) throw new Error(`Enter a value from ${r.min} to ${r.max}.`);
  return r.step === 1 ? Math.round(v) : Math.round(v * 100) / 100;
}

// true when `to` is a looser guardrail than `from` (null = no limit = loosest)
export function isLooser(field, from, to) {
  if (from === to) return false;
  if (to === null) return true;
  if (from === null) return false;
  return LIMITS[field].looser === 'up' ? to > from : to < from;
}

// The limits the guardrails enforce: a switched-off limit is null, like one never set. Tilt tags keep the stored values.
export function activeLimits(settings) {
  const s = withDefaults(settings);
  return Object.fromEntries(Object.entries(s.limits).map(([f, v]) => [f, s.off[f] ? null : v]));
}

// true when the limit's switch shows On: not switched off and it has a value
export const limitOn = (settings, field) => { const s = withDefaults(settings); return !s.off[field] && s.limits[field] != null; };

// -> { settings, event } ; event is null when nothing changed. Applies at once. Throws Error with a user-facing message on bad input.
export function changeLimit(settings, field, value, now = Date.now()) {
  const s = withDefaults(settings), to = validate(field, value), from = s.limits[field];
  if (to === from) return { settings: s, event: null };
  s.limits[field] = to; s.limitsSetAt = now;
  return { settings: s, event: { kind: 'limitChange', ruleId: field, severity: isLooser(field, from, to) ? 'override' : 'info', detail: { from, to, step: 'applied' } } };
}

// The on/off switch. Off keeps the value; on needs one (a loss limit or fee budget never set has none yet).
export function setLimitOn(settings, field, on, now = Date.now()) {
  const s = withDefaults(settings);
  if (!LIMITS[field]) throw new Error(`Unknown limit: ${field}`);
  if (limitOn(s, field) === !!on) return { settings: s, event: null };
  if (on && s.limits[field] == null) throw new Error('Enter an amount first.');
  s.off[field] = !on;
  s.limitsSetAt = now;
  return { settings: s, event: { kind: 'limitChange', ruleId: field, severity: on ? 'info' : 'override', detail: { from: s.limits[field], to: s.limits[field], step: on ? 'on' : 'off' } } };
}

// The sell target's mode ('mode', one of TARGET_MODES) or one mode's number. -> settings; throws a user-facing Error.
export function setTargetRule(settings, field, value) {
  const s = withDefaults(settings);
  if (field === 'mode') {
    if (!TARGET_MODES.includes(value)) throw new Error(`Unknown sell target mode: ${value}`);
    s.target.mode = value;
    return s;
  }
  const r = TARGET_RULES[field], v = Number(value);
  if (!r) throw new Error(`Unknown sell target field: ${field}`);
  if (value === null || value === '' || !Number.isFinite(v) || v < r.min || v > r.max) throw new Error(`Enter a number from ${r.min} to ${r.max}.`);
  s.target[field] = Math.round(v * 10 ** r.dp) / 10 ** r.dp;
  return s;
}

// One value-snipe rule field or switch for a window length ('5m' | '15m'), rounded to a whole number. -> settings; throws a
// user-facing Error on bad input. field 'on' takes a boolean.
export function setValueRule(settings, hz, field, value) {
  const s = withDefaults(settings), rule = s.value[hz];
  if (!rule) throw new Error(`Unknown window length: ${hz}`);
  if (field === 'on') { rule.on = !!value; return s; }
  const r = VALUE_RULES[field];
  if (!r) throw new Error(`Unknown value rule: ${field}`);
  const max = field === 'minMins' ? Math.min(r.max, hz === '5m' ? 4 : 14) : r.max, v = Number(value);
  if (value === null || value === '' || !Number.isFinite(v) || v < r.min || v > max) throw new Error(`Enter a whole number from ${r.min} to ${max}.`);
  rule[field] = Math.round(v);
  return s;
}
