// Settings (#settings): API key, limits (each with an on/off switch; every change applies at once), alerts with Test, appearance, recorder, data.
// Also exports keyForm, limitInputs and adoptCss for the onboarding page (welcome.js), and suggestions + useLimit for the
// one-click "Use $15" on Today and in the top bar.
import { h, card, icon, button, toggle, segmented } from '../ui.js';
import { saveKey, loadSigner, keyInfo, removeKey, signedFetch } from '../../engine/keystore.js';
import { LIMITS, GUARD_MIN_VOLUME, THEMES, withDefaults, changeLimit, setLimitOn, limitOn, isLooser, setValueRule, setTargetRule, TARGET_RULES } from '../../lib/settings.js';
import { startTarget } from '../../engine/position.js';
import { fee } from '../../lib/math.js';
import { suggestLimits, DEFAULT_THETA } from '../../engine/stats.js';
import { get, getAll } from '../../engine/db.js';
import { recSummary, exportRecording } from '../../engine/recorder.js';
import { DEV, devFixture, download } from '../data.js';
import { KINDS, KIND_NAME, KIND_HINT, BASE, recordOf } from '../../engine/whales.js';

const { money, clock, date, ago, duration, ZONE } = globalThis.fmt;

// ---------- shared styles (settings + welcome) ----------
const CSS = `
.set-wrap { grid-column: 1 / span 8; display: flex; flex-direction: column; gap: var(--dash-gutter); min-width: 0; }
.set-nav { grid-column: 9 / span 4; align-self: start; position: sticky; top: calc(var(--topbar-h) + var(--sp-6)); display: flex; flex-direction: column; gap: 2px; }
.set-nav button { all: unset; box-sizing: border-box; cursor: pointer; padding: 6px var(--sp-3); border-radius: var(--r-md); font-size: var(--fs-body); color: var(--text-3);
  border-left: 2px solid transparent; transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
.set-nav button:hover { color: var(--text-1); background: var(--bg-2); }
.set-nav button.on { color: var(--text-1); border-left-color: var(--text-2); border-radius: 0 var(--r-md) var(--r-md) 0; }
.set-wrap > * { scroll-margin-top: calc(var(--topbar-h) + var(--sp-6)); }
@media (max-width: 1099px) { .set-wrap { grid-column: 1 / -1; } .set-nav { display: none; } }

.set-row { display: flex; align-items: center; gap: var(--sp-3); min-height: 32px; }
.set-row + .set-row { margin-top: var(--sp-3); }
.set-status { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-body); color: var(--text-1); flex-wrap: wrap; }
.set-status .ic { color: var(--text-2); flex: none; }
.set-status .sep { color: var(--text-3); }
.set-status .dim { color: var(--text-2); }
.set-warn { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border-left: 3px solid var(--warn);
  background: var(--bg-0); border-radius: 0 var(--r-md) var(--r-md) 0; color: var(--warn); font-size: var(--fs-body); margin-top: var(--sp-3); }
.set-warn > span { flex: 1; min-width: 0; }
.set-msg { font-size: var(--fs-sm); color: var(--text-2); margin-top: var(--sp-2); min-height: 16px; display: flex; align-items: center; gap: var(--sp-2); }
.set-msg.bad { color: var(--warn); }
.set-msg:empty { display: none; }
.set-nav button:focus-visible, .set-opt:focus-visible { outline: 2px solid var(--focus-color); outline-offset: 2px; } /* all: unset dropped the tokens' ring */
.set-msg .ic { flex: none; }
.set-p { font-size: var(--fs-body); line-height: var(--lh-body); color: var(--text-2); margin: 0; max-width: 72ch; }
.set-p.small { font-size: var(--fs-sm); color: var(--text-3); }

.set-steps { list-style: none; margin: var(--sp-4) 0 0; padding: 0; display: grid; gap: var(--sp-2); counter-reset: st; }
.set-steps li { counter-increment: st; display: grid; grid-template-columns: 24px 1fr; gap: var(--sp-3); align-items: start; font-size: var(--fs-body); line-height: 20px; color: var(--text-1); }
.set-steps li::before { content: counter(st); width: 20px; height: 20px; border-radius: var(--r-pill); background: var(--bg-3); color: var(--text-2);
  font-size: var(--fs-micro); font-weight: var(--fw-semibold); display: flex; align-items: center; justify-content: center; }
.set-steps a { color: var(--text-1); text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
.set-steps a:hover { text-decoration-color: var(--text-2); }
.set-steps a .ic { display: inline-block; vertical-align: -2px; margin-left: 3px; color: var(--text-3); }
.set-steps b { font-weight: var(--fw-semibold); }

.set-form { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: var(--sp-3); align-items: end; margin-top: var(--sp-5); }
.set-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.set-field > label, .set-lbl { font-size: var(--fs-sm); color: var(--text-2); font-weight: var(--fw-medium); }
.set-in { box-sizing: border-box; height: 32px; padding: 0 var(--sp-3); background: var(--bg-2); color: var(--text-1); border: 1px solid var(--line-strong);
  border-radius: var(--r-md); font: inherit; font-size: var(--fs-body); min-width: 0; width: 100%; transition: border-color var(--dur-fast) var(--ease-out); }
.set-in:hover { border-color: var(--text-3); }
.set-in:focus-visible { outline-offset: 0; }
.set-in::placeholder { color: var(--text-3); }
.set-in.err { border-color: var(--warn); }
.set-lock { display: flex; gap: var(--sp-2); align-items: flex-start; margin-top: var(--sp-4); font-size: var(--fs-sm); color: var(--text-3); line-height: var(--lh-sm); }
.set-lock .ic { flex: none; color: var(--text-3); margin-top: 0; }

.set-limits { display: grid; grid-template-columns: minmax(180px, 1fr) auto minmax(0, 1.2fr); gap: var(--sp-3) var(--sp-5); align-items: center; }
.set-limits.sw { grid-template-columns: minmax(180px, 1fr) auto auto minmax(0, 1.2fr); }
.set-limits .lim-sw { min-width: 72px; }
.set-limits .off, .set-limits .off .set-unit .post, .set-limits .off .set-unit .pre { color: var(--text-3); }
.set-unit .set-in:disabled { opacity: 0.45; cursor: not-allowed; }
.set-limits .name { font-size: var(--fs-body); color: var(--text-1); }
.set-limits .name small { display: block; font-size: var(--fs-sm); color: var(--text-3); margin-top: 2px; }
.set-unit { position: relative; display: flex; align-items: center; gap: var(--sp-2); }
.set-unit .pre { position: absolute; left: var(--sp-3); font-size: var(--fs-body); color: var(--text-3); pointer-events: none; }
.set-unit .post { font-size: var(--fs-body); color: var(--text-3); white-space: nowrap; }
.set-unit .set-in { text-align: right; width: 104px; flex: none; }
.set-unit.has-pre .set-in { padding-left: 24px; }
.set-unit input::-webkit-inner-spin-button { display: none; }
.set-why { margin-top: 4px; font-size: var(--fs-sm); color: var(--text-3); }
.set-why:empty { display: none; }
.set-side { font-size: var(--fs-sm); color: var(--text-3); min-width: 0; }
.set-side .err { color: var(--warn); }
.set-side .btn.link { white-space: normal; text-align: left; justify-content: flex-start; }
.set-pending { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-2) var(--sp-3); margin-top: var(--sp-4); background: var(--bg-2); border-radius: var(--r-md); font-size: var(--fs-body); }
.set-pending > span { flex: 1; min-width: 0; color: var(--text-1); }
.set-pending .micro { margin-right: var(--sp-2); }
.set-pending .dim { color: var(--text-2); }
.set-foot { display: flex; align-items: center; gap: var(--sp-3); margin-top: var(--sp-5); padding-top: var(--sp-4); border-top: 1px solid var(--line-subtle); }
.set-foot .set-msg { margin: 0; }

.set-alerts { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 0 var(--sp-4); align-items: center; }
.set-alerts > * { min-height: 48px; display: flex; align-items: center; border-top: 1px solid var(--line-subtle); }
.set-alerts .name { flex-direction: column; align-items: flex-start; justify-content: center; font-size: var(--fs-body); color: var(--text-1); }
.set-alerts .name small { font-size: var(--fs-sm); color: var(--text-3); margin-top: 2px; }
.set-alerts .always { font-size: var(--fs-sm); color: var(--text-3); }
.set-vol { display: flex; align-items: center; gap: var(--sp-4); flex-wrap: wrap; margin-bottom: var(--sp-4); }
.set-vol input[type=range] { width: 200px; accent-color: var(--text-2); }
.set-vol .v { width: 40px; font-size: var(--fs-body); color: var(--text-1); }

.set-pal { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-3); }
.set-pal.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.set-pal.panel-themes { grid-template-columns: minmax(0, 1.6fr) repeat(4, minmax(0, 1fr)); margin-bottom: var(--sp-6); }
.set-opt { all: unset; box-sizing: border-box; cursor: pointer; display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-3); border: 1px solid var(--line); border-radius: var(--r-lg);
  font-size: var(--fs-body); color: var(--text-2); transition: border-color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
.set-opt:hover { background: var(--bg-2); }
.set-opt[aria-checked=true] { border-color: var(--text-2); color: var(--text-1); background: var(--bg-2); }
.set-opt .radio { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid var(--line-strong); flex: none; box-sizing: border-box; }
.set-opt[aria-checked=true] .radio { border: 4px solid var(--text-1); }
.set-themes { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--sp-3); margin-bottom: var(--sp-6); }
.set-theme { all: unset; box-sizing: border-box; cursor: pointer; display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-2) var(--sp-2) var(--sp-3);
  border: 1px solid var(--line); border-radius: var(--r-lg); font-size: var(--fs-body); color: var(--text-2); }
.set-theme:hover { background: var(--bg-2); }
.set-theme[aria-checked=true] { border-color: var(--text-1); color: var(--text-1); box-shadow: 0 0 0 1px var(--text-1); }
.set-theme:focus-visible { outline: 2px solid var(--focus-color); outline-offset: 2px; }
.set-theme .nm { display: flex; align-items: center; gap: var(--sp-2); padding: 0 var(--sp-1); font-weight: var(--fw-semibold); }
.set-theme .nm .radio { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid var(--line-strong); flex: none; box-sizing: border-box; }
.set-theme[aria-checked=true] .nm .radio { border: 4px solid var(--text-1); }
.set-theme .ds { padding: 0 var(--sp-1); font-size: var(--fs-sm); color: var(--text-3); }
.set-theme .mini { height: 74px; border-radius: var(--r-md); padding: 8px; display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: auto 1fr; gap: 5px; overflow: hidden; }
.set-theme .mini i { display: block; border-radius: 3px; }
.set-theme .mini .bar { grid-column: 1 / -1; height: 7px; }
.set-prev { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-2); margin-top: var(--sp-4); max-width: 400px; }
.set-sc { background: var(--bg-0); border-radius: var(--r-lg); padding: 10px; border-left: 3px solid; }
.set-sc.up { border-left-color: var(--up-solid); } .set-sc.down { border-left-color: var(--down-solid); }
.set-sc .hd { display: flex; align-items: center; gap: 4px; font-size: var(--fs-sm); font-weight: var(--fw-semibold); }
.set-sc .hd .bid { margin-left: auto; color: var(--text-3); font-weight: var(--fw-medium); }
.set-sc .px { font-size: var(--fs-lg); line-height: var(--lh-lg); font-weight: var(--fw-semibold); color: var(--text-1); margin-top: 6px; }
.set-sc .sub { font-size: var(--fs-sm); color: var(--text-3); }
.set-sc .sub .gain, .set-sc .sub .loss { font-weight: var(--fw-semibold); }
`;
let sheet = null;
export function adoptCss() {
  if (sheet) return;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

const ic = (name, size = 16) => icon(name, { size });
// true when el already shows `deps`; otherwise records them. Redrawing only on change keeps keyboard focus on buttons.
const same = (el, deps) => { const sig = JSON.stringify(deps); if (el.dataset.sig === sig) return true; el.dataset.sig = sig; return false; };
// Replaces el's content and puts keyboard focus back on the control at the same position (a toggle redraws the card).
function redraw(el, ...kids) {
  const ctrls = () => [...el.querySelectorAll('button, input')], i = ctrls().indexOf(document.activeElement);
  el.replaceChildren(...kids);
  if (i >= 0) ctrls()[i]?.focus();
}
const stamp = (ms) => `${date(ms)}, ${clock(ms)} ${ZONE}`;
const clockOff = (state) => (Math.abs(state?.clockOffsetMs ?? 0) >= 2000 ? Math.round(Math.abs(state.clockOffsetMs) / 1000) : 0);
const balanceOf = (json) => { const b = json?.balances?.[0]; const v = Number(b?.currentBalance?.value ?? b?.currentBalance); return Number.isFinite(v) ? v : null; };

// Signed GET /v1/account/balances with the stored key -> {ok, balance, status, text}
export async function testKey(state) {
  const signer = await loadSigner();
  if (!signer) return { ok: false, status: 0, text: 'No key saved.' };
  const r = await signedFetch(signer.sign, '/v1/account/balances');
  if (r.status === 200) return { ok: true, status: 200, balance: balanceOf(r.json) };
  const off = clockOff(state);
  const text = r.status === 401 ? (off ? `Polymarket rejected the signature. Your computer clock is off by ${off}s; fix it in Windows Settings, Time.` : 'Polymarket rejected this key. Check that you copied the whole Key ID and Secret.')
    : r.status === 429 ? 'Polymarket rate-limited this key. Wait a minute, then press Test.'
    : r.status === 0 ? 'Could not reach api.polymarket.us. Check your connection, then press Test.'
    : `Polymarket answered with HTTP ${r.status}.`;
  return { ok: false, status: r.status, text };
}

const msgEl = () => h('div', { class: 'set-msg', role: 'status' });
function showMsg(el, text, bad = false, iconName = null) {
  el.className = `set-msg${bad ? ' bad' : ''}`;
  el.replaceChildren(...(iconName ? [ic(iconName)] : []), h('span', {}, text));
}

// Plain-word steps + Key ID / Secret fields + Save & test. onDone({ok, balance}) after a save attempt that stored the key.
export function keyForm(ctx, { onDone, cancel } = {}) {
  const id = h('input', { class: 'set-in', id: 'set-key-id', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Key ID' });
  const secret = h('input', { class: 'set-in', id: 'set-key-secret', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'Secret' });
  const msg = msgEl();
  const save = button({ label: 'Save & test', kind: 'primary', onClick: submit });
  const enter = (e) => { if (e.key === 'Enter') submit(); };
  id.addEventListener('keydown', enter);
  secret.addEventListener('keydown', enter);

  async function submit() {
    const keyId = id.value.trim(), sec = secret.value.trim();
    if (!keyId || !sec) { showMsg(msg, 'Paste both the Key ID and the Secret.', true, 'caution'); (keyId ? secret : id).focus(); return; }
    save.disabled = true;
    showMsg(msg, 'Saving and testing…');
    try {
      await saveKey(keyId, sec);
      ctx.keyInfo = await keyInfo().catch(() => null);
    } catch (e) {
      save.disabled = false;
      showMsg(msg, e.message, true, 'caution');
      return;
    } finally {
      secret.value = ''; // the text is thrown away whatever happened; only the locked CryptoKey is kept
    }
    id.value = '';
    const r = await testKey(ctx.state);
    save.disabled = false;
    ctx.send({ t: 'keyChanged', limited: r.status === 429 }); // limited: load the new key but make no signed call until Resume (stop at the first rate limit)
    if (r.ok) showMsg(msg, `Connected · balance ${money(r.balance, { sign: false })}`, false, 'check');
    else showMsg(msg, `Key saved. ${r.text}`, true, 'caution');
    onDone?.(r);
  }

  return h('div', {},
    h('ol', { class: 'set-steps' },
      h('li', {}, h('span', {}, 'Sign in on polymarket.us and open ',
        h('a', { href: 'https://polymarket.us/developer', target: '_blank', rel: 'noopener' }, 'polymarket.us/developer', ic('external', 14)), '.')),
      h('li', {}, h('span', {}, 'Press ', h('b', {}, 'Create API key'), '. If it offers a read-only key, choose that.')),
      h('li', {}, h('span', {}, 'Copy the ', h('b', {}, 'Key ID'), ' and the ', h('b', {}, 'Secret'), '.')),
      h('li', {}, h('span', {}, 'Paste both below and press ', h('b', {}, 'Save & test'), '.'))),
    h('div', { class: 'set-form' },
      h('div', { class: 'set-field' }, h('label', { for: 'set-key-id' }, 'Key ID'), id),
      h('div', { class: 'set-field' }, h('label', { for: 'set-key-secret' }, 'Secret'), secret),
      h('div', { class: 'set-row' }, save, cancel ? button({ label: 'Cancel', onClick: cancel }) : null)),
    msg,
    h('div', { class: 'set-lock' }, ic('info'),
      h('span', {}, 'Your secret becomes a locked signing key inside this browser and the text is thrown away. It is never shown again or synced, and it only ever signs read requests to api.polymarket.us.')));
}

// ---------- limits ----------
const FIELDS = {
  lossLimit: { label: 'Daily loss limit', hint: "Stop card when today's net after fees reaches this loss", pre: '$', money: true },
  feeBudget: { label: 'Daily fee budget', hint: "Caution when today's fees reach this", pre: '$', money: true },
  stopAfterLosses: { label: 'Stop after losses in a row', hint: 'Within one session', post: 'losses' },
  revengeSecs: { label: 'Re-entry window', hint: 'Also the cool-down after a loss', post: 's' },
  realityCheckMins: { label: 'Reality check every', hint: 'Session length between checks', post: 'min' },
};
const isWhole = (v) => Math.abs(v - Math.round(v)) < 1e-9;
const valText = (f, v) => (v === null || v === undefined ? '' : FIELDS[f].money && !isWhole(v) ? v.toFixed(2) : String(v));
const show = (f, v) => (v === null ? 'off' : FIELDS[f].money ? money(v, { sign: false, dp: isWhole(v) ? 0 : 2 }) : `${v}${FIELDS[f].post === 's' ? 's' : FIELDS[f].post === 'min' ? ' min' : ''}`);
const parse = (s) => (s.trim() === '' ? null : Number(s));

// Suggestions from history (stats.suggestLimits); null fields stay empty.
export function suggestions(ctx) {
  try { return ctx.data?.bets?.length ? suggestLimits(ctx.data.bets) : null; } catch { return null; }
}
const reasonOf = (f, sug) => {
  const b = sug?.basis || {};
  return f === 'lossLimit' && Number.isFinite(b.medianLosingDay) ? `median losing day ${money(b.medianLosingDay).replace(/^([−+])/, '$1\u2060')}`
    : f === 'feeBudget' && Number.isFinite(b.p75Fees) ? '3 in 4 trading days stay under' : '';
};
function suggestText(f, sug) {
  const v = sug?.[f];
  if (v === null || v === undefined || (f !== 'lossLimit' && f !== 'feeBudget')) return '';
  const why = reasonOf(f, sug);
  return `suggested ${show(f, v)}${why ? ` · ${why}` : ''}`;
}

// Applies one suggested limit now. Callers make it the one-click button only when it is not looser.
// -> {settings, events} | {error: {field, text}}
export async function useLimit(ctx, f, v) {
  const r = applyLimits(ctx.settings, { [f]: v });
  if (!r.error) await commit(ctx, r.settings, r.events);
  return r;
}

// One labelled input per field. A suggestion that differs from the value in force is a fill-in link; with onUse(f, v)
// one that is not looser is a primary "Use $15" button beside the input instead, with its reason under the field.
// With onSwitch(f, on) each row gets an on/off switch; `off` greys out and locks the value until it is switched on.
// -> {el, inputs: {field: input}, read() -> {field: value|null}, setErr(field, text), setSug(field, sug, cur), setOn(field, on, locked)}
export function limitInputs(fields, values, { sug = null, onInput, onUse, onSwitch, on = {}, off = {} } = {}) {
  const inputs = {}, sides = {}, uses = {}, whys = {}, sws = {}, names = {}, units = {};
  const rows = fields.flatMap((f) => {
    const F = FIELDS[f], L = LIMITS[f];
    const inp = h('input', {
      class: 'set-in num', id: `set-lim-${f}`, type: 'number', inputmode: L.step === 1 ? 'numeric' : 'decimal',
      min: L.min, max: L.max, step: L.step === 1 ? 1 : 'any', placeholder: L.nullable ? 'no limit' : '', value: valText(f, values[f]),
    });
    inp.addEventListener('input', () => { inp.classList.remove('err'); onInput?.(f); });
    inputs[f] = inp;
    sides[f] = h('div', { class: 'set-side' });
    uses[f] = h('span', { style: 'display:contents' });
    whys[f] = h('div', { class: 'set-why' });
    names[f] = h('label', { class: 'name', for: inp.id }, F.label, h('small', {}, F.hint));
    units[f] = h('div', {}, h('div', { class: `set-unit${F.pre ? ' has-pre' : ''}${F.post ? ' has-post' : ''}` },
      F.pre ? h('span', { class: 'pre' }, F.pre) : null, inp, F.post ? h('span', { class: 'post' }, F.post) : null, uses[f]), whys[f]);
    if (onSwitch) sws[f] = h('div', { class: 'lim-sw' }, toggle({ label: `${F.label} on or off`, hideLabel: true, checked: !!on[f], onChange: (v) => onSwitch(f, v) }));
    return [names[f], ...(onSwitch ? [sws[f]] : []), units[f], sides[f]];
  });
  const api = {
    el: h('div', { class: `set-limits${onSwitch ? ' sw' : ''}` }, ...rows),
    inputs,
    read: () => Object.fromEntries(fields.map((f) => [f, parse(inputs[f].value)])),
    setErr(f, text) { inputs[f].classList.toggle('err', !!text); if (text) sides[f].replaceChildren(h('span', { class: 'err' }, text)); },
    setOn(f, isOn, locked) { // the switch, and whether the value is greyed out and locked (switched off)
      const b = sws[f]?.querySelector('[role=switch]');
      if (b) { b.setAttribute('aria-checked', String(!!isOn)); b.parentElement.querySelector('.switch-state').textContent = isOn ? 'On' : 'Off'; }
      inputs[f].disabled = !!locked;
      for (const el of [names[f], units[f]]) el.classList.toggle('off', !!locked);
    },
    setSug(f, s, cur) {
      const v = s?.[f], text = suggestText(f, s), differs = v != null && v !== cur && !inputs[f].disabled, use = onUse && differs && !isLooser(f, cur, v);
      uses[f].replaceChildren(use ? button({ label: `Use ${show(f, v)}`, kind: 'primary', onClick: () => onUse(f, v) }) : '');
      whys[f].textContent = use ? reasonOf(f, s) : '';
      sides[f].replaceChildren(use ? '' : text && differs
        ? button({ label: text, kind: 'link', onClick: () => { inputs[f].value = valText(f, v); inputs[f].dispatchEvent(new Event('input')); } })
        : text);
    },
  };
  for (const f of fields) { api.setOn(f, on[f], off[f]); api.setSug(f, sug, values[f]); }
  return api;
}

// Runs changeLimit for every changed field on one settings object. -> {settings, events} or {error: {field, text}}
export function applyLimits(settings, values, now = Date.now()) {
  let s = withDefaults(settings);
  const events = [];
  for (const [f, v] of Object.entries(values)) {
    if (v === s.limits[f]) continue;
    if (v !== null && !Number.isFinite(v)) return { error: { field: f, text: 'Enter a number.' } };
    try {
      const r = changeLimit(s, f, v, now);
      s = r.settings;
      if (r.event) events.push(r.event);
    } catch (e) { return { error: { field: f, text: e.message } }; }
  }
  return { settings: s, events };
}

export async function commit(ctx, settings, events) {
  await ctx.saveSettings(settings);
  for (const ev of events) await ctx.logEvent(ev);
}

// ---------- page ----------
const ALERT_ROWS = [
  ['target_hit', 'Target hit', 'Your bid reaches the exit target you set'],
  ['final_minute', 'Final minute', 'A window you hold has 60 seconds left'],
  ['settled', 'Window settled', 'A window you held settles; one neutral tone, win or lose'],
  ['stale', 'Data stale', 'The live book is stale for 10 seconds while you hold'],
  ['guard_warning', 'Warning', 'Near your limit, a losing streak, a bigger bet after a loss'],
  ['reality_check', 'Reality check', 'Every so often during a long session'],
  ['guard_stop', 'Stop', 'Daily loss limit or losing streak reached'],
];
const SECTIONS = [['key', 'API key'], ['limits', 'Limits'], ['alerts', 'Alerts'], ['value', 'Value snipe'], ['whales', 'Whales'], ['target', 'Sell target'], ['appearance', 'Appearance'], ['recorder', 'Recorder'], ['data', 'Data']];

let P = null; // this page's live elements and local state

export function mount(root, ctx) {
  adoptCss();
  P = { ctx, info: ctx.keyInfo, mode: ctx.keyInfo ? 'view' : 'form', test: null, confirmRemove: false, dirty: new Set() };
  P.key = h('div', {});
  P.keyMsg = msgEl();
  const s0 = withDefaults(ctx.settings);
  P.lim = limitInputs(Object.keys(FIELDS), s0.limits, {
    sug: suggestions(ctx), onInput: (f) => { P.dirty.add(f); syncSave(); }, onSwitch: flipLimit,
    on: Object.fromEntries(Object.keys(FIELDS).map((f) => [f, limitOn(s0, f)])), off: s0.off,
    onUse: async (f, v) => {
      P.dirty.delete(f); // the field shows the value in force once it is saved
      const r = await useLimit(P.ctx, f, v);
      if (r.error) return P.lim.setErr(r.error.field, r.error.text);
      showMsg(P.limMsg, `${FIELDS[f].label} is now ${show(f, v)}.`, false, 'check');
    },
  });
  P.limMsg = msgEl();
  P.save = button({ label: 'Save changes', kind: 'primary', onClick: saveLimits });
  P.alerts = h('div', {});
  P.audio = h('div', {});
  P.value = h('div', {});
  P.valueMsg = msgEl();
  P.whales = h('div', {});
  P.whalesMsg = msgEl();
  P.target = h('div', {});
  P.targetMsg = msgEl();
  P.pal = h('div', {});
  P.dataInfo = h('div', { class: 'set-p small num' });
  P.recToggle = h('span');
  P.recStatus = h('div', { class: 'set-row' });
  P.recStored = h('p', { class: 'set-p num' });
  P.recCaution = h('div');
  P.recMsg = msgEl();
  P.recBtns = [button({ label: 'Export new', kind: 'primary', onClick: () => exportRec(P.recBtns[0], true) }), button({ label: 'Export all', onClick: () => exportRec(P.recBtns[1], false) })];
  P.recBtns[0].dataset.rec = 'export';
  P.recBtns[1].dataset.rec = 'export-all';

  const cards = {
    key: card({ title: 'API key', span: 8, body: [P.key] }),
    limits: card({
      title: 'Limits', span: 8, actions: h('span', { class: 'set-p small' }, 'Every change and switch applies right away'),
      body: [P.lim.el, h('div', { class: 'set-foot' }, P.save, P.limMsg)],
    }),
    alerts: card({ title: 'Alerts', span: 8, body: [P.alerts, P.audio] }),
    value: card({ title: 'Value snipe', span: 8, actions: h('span', { class: 'set-p small' }, 'BTC windows · every change applies right away'), body: [P.value, P.valueMsg] }),
    whales: card({ title: 'Whales', span: 8, actions: h('span', { class: 'set-p small' }, 'polymarket.com bets · every switch applies right away'), body: [P.whales, P.whalesMsg] }),
    target: card({ title: 'Sell target', span: 8, actions: h('span', { class: 'set-p small' }, 'Every change applies right away'), body: [P.target, P.targetMsg] }),
    appearance: card({ title: 'Appearance', span: 8, body: [P.pal] }),
    recorder: card({
      title: 'Recorder', span: 8, actions: P.recToggle,
      body: [h('p', { class: 'set-p' }, `Records BTC 5m and 15m order books and trades for research. While on, it keeps a live connection open on your API key whenever the browser is open, which downloads up to about ${REC_GB_DAY} GB a day (less if Polymarket compresses it; not measured). Polymarket has not said whether all-day connections are OK. Signed requests stop at the first rate-limit reply from Polymarket's API; the live connection retries with backoff. Nothing leaves this computer until you export.`),
        P.recStatus, P.recStored, P.recCaution, h('div', { class: 'set-row', style: 'margin-top:var(--sp-4)' }, ...P.recBtns), P.recMsg],
    }),
    data: card({
      title: 'Data', span: 8,
      body: [h('div', { class: 'set-row' }, button({ label: 'Export everything (JSON)', onClick: () => exportAll(ctx) })), h('div', { class: 'set-row' }, P.dataInfo)],
    }),
  };
  for (const [k, el] of Object.entries(cards)) el.id = `set-${k}`;

  // a clicked section stays marked: near the page end its card cannot scroll to the top, so the spy would mark the one above
  let clickedAt = 0;
  const mark = (k) => navBtns.forEach((b) => b.classList.toggle('on', b.dataset.k === k));
  const navBtns = SECTIONS.map(([k, label]) => h('button', { type: 'button', 'data-k': k, onclick: () => { cards[k].scrollIntoView({ block: 'start' }); mark(k); clickedAt = Date.now(); } }, label));
  const nav = h('nav', { class: 'set-nav', 'aria-label': 'Settings sections' }, ...navBtns);
  const io = new IntersectionObserver((entries) => {
    const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (top && Date.now() - clickedAt > 500) mark(top.target.id.slice(4));
  }, { rootMargin: '-80px 0px -55% 0px' });
  Object.values(cards).forEach((c) => io.observe(c));

  root.append(h('div', { class: 'set-wrap' }, ...Object.values(cards)), nav);
  drawKey(true); drawLimits(); drawAlerts(); drawValue(); drawWhales(); drawTarget(); drawPalette(); drawRec(); drawData(); syncSave();
  refreshRec();
  const timer = setInterval(() => (cards.recorder.isConnected ? refreshRec() : clearInterval(timer)), 60e3);
}

export function update(ctx, what) {
  if (!P) return;
  P.ctx = ctx;
  if (what === 'state') { drawKey(); drawAudio(); drawRec(); drawValue(); drawWhales(); drawTarget(); return; }
  if (what === 'settings') { drawLimits(); drawAlerts(); drawValue(); drawWhales(); drawTarget(); drawPalette(); drawRec(); return; }
  if (what === 'data') { drawData(); drawLimits(); }
}

// ----- API key card -----
let keyFormEl = null;
function drawKey(force = false) {
  const { ctx, info } = P, st = ctx.state;
  if (P.mode === 'form') {
    if (!force && keyFormEl?.isConnected) { drawKeyNotes(); return; } // keep what the user is typing
    keyFormEl = keyForm(ctx, {
      onDone: (r) => { P.test = r; P.info = ctx.keyInfo; P.mode = 'view'; drawKey(true); },
      cancel: info ? () => { P.mode = 'view'; drawKey(true); } : null,
    });
    P.key.replaceChildren(
      h('p', { class: 'set-p' }, info ? 'Paste a new key to replace the saved one.' : 'Add a key to see your live book, bets, P&L and limits. Without one the panel runs on public data: the index and 1-minute odds.'),
      keyFormEl, P.notes = h('div', {}));
    drawKeyNotes();
    return;
  }
  keyFormEl = null;
  const k = st?.key, balance = P.test?.ok ? P.test.balance : st?.balance;
  if (!force && same(P.key, [k, balance, info, P.confirmRemove, P.test?.ok])) { drawKeyNotes(); return; }
  const status = k === 'bad' ? [ic('caution'), h('span', { style: 'color:var(--warn)' }, 'Rejected by Polymarket')]
    : k === 'limited' ? [ic('caution'), h('span', { style: 'color:var(--warn)' }, 'Rate limited')]
    : k === 'ok' || P.test?.ok ? [ic('dot'), h('span', {}, 'Connected')]
    : [ic('dot'), h('span', {}, 'Saved')];
  const parts = [`key …${info?.keyIdTail ?? ''}`, info ? `saved ${stamp(info.savedAt)}` : null, Number.isFinite(balance) ? `balance ${money(balance, { sign: false })}` : null].filter(Boolean);
  redraw(P.key,
    h('div', { class: ['set-status num', k === 'bad' || k === 'limited' ? 'is-warn' : k === 'ok' || P.test?.ok ? 'is-ok' : 'is-saved'] }, ...status, ...parts.flatMap((p) => [h('span', { class: 'sep' }, '·'), h('span', { class: 'dim' }, p)])),
    P.confirmRemove
      ? h('div', { class: 'set-pending' }, h('span', {}, 'Remove the saved key? You can add it again any time.'),
          button({ label: 'Remove', kind: 'primary', onClick: doRemove }), button({ label: 'Cancel', onClick: () => { P.confirmRemove = false; drawKey(); } }))
      : h('div', { class: 'set-row', style: 'margin-top:var(--sp-4)' },
          button({ label: 'Test', onClick: doTest }),
          button({ label: 'Replace key', onClick: () => { P.mode = 'form'; P.test = null; drawKey(true); } }),
          button({ label: 'Remove key', onClick: () => { P.confirmRemove = true; drawKey(); } })),
    P.keyMsg, P.notes = h('div', {}));
  drawKeyNotes();
}

function drawKeyNotes() {
  const st = P.ctx.state, off = clockOff(st), out = [];
  if (st?.key === 'bad' && P.mode === 'view') out.push(warnLine(off ? `Polymarket rejected the key. Your computer clock is off by ${off}s.` : 'Polymarket rejected this key. Replace it with a new one.', null));
  if (st?.key === 'limited' || st?.gatewayPaused) {
    out.push(warnLine(st.key === 'limited' ? 'Polymarket rate-limited this key; account polling is stopped.' : 'Polymarket rate-limited the public feed; the index is paused.',
      button({ label: 'Resume', onClick: () => P.ctx.send({ t: 'resume' }) })));
  }
  if (off) out.push(warnLine(`Your computer clock is off by ${off}s. Fix it in Windows Settings → Time; signed requests may fail.`, null));
  if (!same(P.notes, [st?.key, st?.gatewayPaused, off, P.mode])) redraw(P.notes, ...out);
}
const warnLine = (text, action) => h('div', { class: 'set-warn', role: 'status' }, ic('caution'), h('span', {}, text), action);

async function doTest() {
  showMsg(P.keyMsg, 'Testing…');
  const r = await testKey(P.ctx.state);
  P.test = r;
  if (r.status === 429) P.ctx.send({ t: 'keyChanged', limited: true }); // the engine stops signed calls until Resume
  else if (r.ok && P.ctx.state?.key !== 'ok') P.ctx.send({ t: 'keyChanged' }); // a passing test brings the engine back after a rejected or rate-limited key
  showMsg(P.keyMsg, r.ok ? `Connected · balance ${money(r.balance, { sign: false })} · ${ago(Date.now())}` : r.text, !r.ok, r.ok ? 'check' : 'caution');
  drawKey();
}

async function doRemove() {
  await removeKey();
  P.confirmRemove = false; P.test = null; P.info = P.ctx.keyInfo = null; P.mode = 'form';
  P.ctx.send({ t: 'keyChanged' });
  drawKey(true);
  P.keyMsg.replaceChildren();
}

// ----- limits card -----
function drawLimits() {
  const s = withDefaults(P.ctx.settings), sug = suggestions(P.ctx);
  for (const f of Object.keys(FIELDS)) {
    if (!P.dirty.has(f)) P.lim.inputs[f].value = valText(f, s.limits[f]);
    P.lim.setOn(f, limitOn(s, f), !!s.off[f]);
    P.lim.setSug(f, sug, s.limits[f]);
  }
  syncSave();
}

// The switch applies at once. A loss limit or fee budget never set takes the amount typed in, else its suggestion.
async function flipLimit(f, on) {
  let s = withDefaults(P.ctx.settings), events = [];
  try {
    if (on && s.limits[f] == null) {
      const v = P.lim.read()[f] ?? suggestions(P.ctx)?.[f] ?? null;
      if (v == null) { P.lim.setOn(f, false, false); P.lim.setErr(f, 'Enter an amount, then switch it on.'); P.lim.inputs[f].focus(); return; }
      const a = applyLimits(s, { [f]: v });
      if (a.error) { P.lim.setOn(f, false, false); return P.lim.setErr(a.error.field, a.error.text); }
      ({ settings: s, events } = a);
    }
    const r = setLimitOn(s, f, on);
    P.dirty.delete(f);
    await commit(P.ctx, r.settings, r.event ? [...events, r.event] : events);
    showMsg(P.limMsg, on ? `${FIELDS[f].label} is on: ${show(f, r.settings.limits[f])}.` : `${FIELDS[f].label} is off. Its value is kept for when you switch it back on.`, false, 'check');
  } catch (e) { showMsg(P.limMsg, e.message, true, 'caution'); }
  drawLimits();
}

function changedValues() {
  const s = withDefaults(P.ctx.settings), v = P.lim.read();
  return Object.fromEntries(Object.entries(v).filter(([f, x]) => P.dirty.has(f) && x !== s.limits[f]));
}
function syncSave() { P.save.disabled = !Object.keys(changedValues()).length; }

async function saveLimits() {
  const vals = changedValues(), r = applyLimits(P.ctx.settings, vals);
  if (r.error) { P.lim.setErr(r.error.field, r.error.text); P.lim.inputs[r.error.field].focus(); return; }
  await commit(P.ctx, r.settings, r.events);
  P.dirty.clear();
  showMsg(P.limMsg, 'Saved. New limits apply now.', false, 'check');
  drawLimits();
}

// ----- alerts card -----
function drawAlerts() {
  const s = withDefaults(P.ctx.settings);
  const vol = h('input', { type: 'range', min: 0, max: 100, step: 5, value: Math.round(s.volume * 100), 'aria-label': 'Alert volume' });
  const volText = h('span', { class: 'v num' }, `${Math.round(s.volume * 100)}%`);
  vol.style.setProperty('--v', `${vol.value}%`); // themes may fill the track up to the thumb
  vol.addEventListener('input', () => { volText.textContent = `${vol.value}%`; vol.style.setProperty('--v', `${vol.value}%`); });
  vol.addEventListener('change', () => P.ctx.saveSettings({ ...withDefaults(P.ctx.settings), volume: Number(vol.value) / 100 }));
  const set = (patch) => P.ctx.saveSettings({ ...withDefaults(P.ctx.settings), ...patch });

  redraw(P.alerts,
    h('div', { class: 'set-vol' },
      h('span', { class: 'set-lbl' }, 'Volume'), vol, volText,
      h('span', { class: 'set-p small' }, `Stop and Warning tones never go below ${Math.round(GUARD_MIN_VOLUME * 100)}%`),
      h('span', { style: 'margin-left:auto' }, toggle({ label: 'Desktop notifications', checked: s.notifications, onChange: (on) => set({ notifications: on }) }))),
    h('div', { class: 'set-alerts' }, ...ALERT_ROWS.flatMap(([id, name, desc]) => [
      h('div', { class: 'name' }, name, h('small', {}, id === 'reality_check' ? (s.off.realityCheckMins ? 'Off: the reality check limit is switched off' : `Every ${s.limits.realityCheckMins} min of a session`) : desc)),
      id === 'guard_stop'
        ? h('div', { class: 'always' }, 'Always on')
        : h('div', {}, toggle({ label: `${name} alert`, hideLabel: true, checked: !!s.alerts[id], onChange: (on) => set({ alerts: { ...withDefaults(P.ctx.settings).alerts, [id]: on } }) })),
      h('div', {}, button({ label: 'Test', icon: 'play', onClick: () => testAlert(id) })),
    ])));
  drawAudio();
}

function testAlert(id) {
  if (!P.ctx.state || P.ctx.engineDown) { showMsg(P.audio, 'The engine is not running, so nothing can play.', true, 'caution'); return; }
  P.ctx.send({ t: 'testAlert', id });
}

function drawAudio() {
  if (P.ctx.state?.audioBlocked) P.audio.replaceChildren(warnLine('Sound is blocked by the browser. Press any Test button once.', null));
  else if (P.audio.querySelector('.set-warn')) P.audio.replaceChildren();
}

// ----- value snipe card -----
// Rules per window length (a 5m window never has 9 minutes left), a column switch each, the chime and the quiet switch.
// Each number saves on change. "How these numbers did" is the engine's replay of the rule over the window history
// (engine/history.js snipeFigures): the underdog bought where the rule first held, at the fee the engine measures.
function drawValue() {
  const s = withDefaults(P.ctx.settings), V = s.value, theta = P.ctx.state?.theta?.value ?? DEFAULT_THETA, L = P.ctx.state?.learned;
  if (same(P.value, [V, s.alerts.value_buy, theta, L?.snipes, L?.hist])) return;
  const save = (next, said) => P.ctx.saveSettings(next).then(() => showMsg(P.valueMsg, said, false, 'check'));
  const set = (hz, f, v, said) => {
    try { save(setValueRule(withDefaults(P.ctx.settings), hz, f, v), said); return true; } catch (e) { showMsg(P.valueMsg, e.message, true, 'caution'); return false; }
  };
  const HZ = ['5m', '15m'];
  const col = (hz) => h('div', { style: 'display:flex;align-items:center;gap:var(--sp-3);font-weight:var(--fw-semibold);color:var(--text-1)' }, `${hz} windows`,
    toggle({ label: `${hz} value snipe on or off`, hideLabel: true, checked: V[hz].on, onChange: (on) => set(hz, 'on', on, `Value snipe for ${hz} windows is ${on ? 'on' : 'off'}.`) }));
  const inp = (hz, f, pre, post, said) => {
    const el = h('input', { class: 'set-in num', type: 'number', inputmode: 'numeric', step: 1, value: String(V[hz][f]), 'aria-label': `${hz} ${said}` });
    el.addEventListener('change', () => el.classList.toggle('err', !set(hz, f, el.value, `${hz} ${said}: ${pre}${Math.round(Number(el.value))}${post === 'min' ? ' min' : post}.`)));
    return h('div', { class: V[hz].on ? '' : 'off' }, h('div', { class: `set-unit${pre ? ' has-pre' : ''}${post ? ' has-post' : ''}` }, pre ? h('span', { class: 'pre' }, pre) : null, el, post ? h('span', { class: 'post' }, post) : null));
  };
  const past = (hz) => {
    const r = L?.snipes?.[hz]?.all;
    return h('div', { class: 'set-side num' }, !r ? '…' : !r.n ? 'No past window matched' : `${r.mean < 0 ? '−' : '+'}${Math.abs(r.mean).toFixed(1)}¢ a share after fees, over ${r.n.toLocaleString('en-US')} snipes`);
  };
  const seen = HZ.reduce((n, hz) => n + (L?.hist?.[hz]?.windows ?? 0), 0), mine = HZ.reduce((n, hz) => n + (L?.hist?.[hz]?.live ?? 0), 0);
  const nm = (t, hint) => h('div', { class: 'name' }, t, h('small', {}, hint));
  redraw(P.value,
    h('div', { class: 'set-limits', style: 'grid-template-columns:minmax(200px,1fr) 200px 200px' },
      h('div'), ...HZ.map(col),
      nm('More than this left', 'Time left in the window'), ...HZ.map((hz) => inp(hz, 'minMins', '', 'min', 'time left')),
      nm('BTC within', 'Distance from the price to beat, above or below'), ...HZ.map((hz) => inp(hz, 'maxGap', '$', '', 'distance')),
      nm('Odds at least', 'The favorite\'s chance, as the panel shows it'), ...HZ.map((hz) => inp(hz, 'minOdds', '', '%', 'odds')),
      nm('How these numbers did', `The underdog bought the first minute every rule held, kept to the close, at your ${+(theta * 100).toFixed(2)}% fee rate.${seen ? ` Over ${seen.toLocaleString('en-US')} past BTC windows${mine ? `, ${mine.toLocaleString('en-US')} of them watched by you` : ''}; it updates with every window you watch.` : ''}`), ...HZ.map(past)),
    h('div', { class: 'set-alerts', style: 'margin-top:var(--sp-5)' },
      nm('Value buy chime', 'When every rule holds, and again if it drops out and comes back (at most once a minute); desktop notification too when no panel is in view'),
      h('div', {}, toggle({ label: 'Value buy chime', hideLabel: true, checked: s.alerts.value_buy, onChange: (on) => save({ ...withDefaults(P.ctx.settings), alerts: { ...withDefaults(P.ctx.settings).alerts, value_buy: on } }, `Value buy chime is ${on ? 'on' : 'off'}.`) })),
      h('div', {}, button({ label: 'Test', icon: 'play', onClick: () => testAlert('value_buy') })),
      nm('Quiet during cool-down and breaks', 'No value alert while a cool-down, break or stop is showing'),
      h('div', {}, toggle({ label: 'Quiet during cool-down and breaks', hideLabel: true, checked: V.quiet, onChange: (on) => { const n = withDefaults(P.ctx.settings); save({ ...n, value: { ...n.value, quiet: on } }, on ? 'Value alerts stay quiet during a cool-down, break or stop.' : 'Value alerts play during cool-downs and breaks too.'); } })),
      h('div')));
}

// ----- whales card -----
// One switch per kind of whale move (settings.whales), each with its record: the research's (engine/whales.js BASE) plus
// every copy the panel has shown since (the engine's live records), the chime and the quiet switch.
function drawWhales() {
  const s = withDefaults(P.ctx.settings), W = s.whales, live = P.ctx.state?.whales ?? null;
  if (same(P.whales, [W, s.alerts.whale_signal, live])) return;
  const save = (next, said) => P.ctx.saveSettings(next).then(() => showMsg(P.whalesMsg, said, false, 'check'));
  const setW = (k, on, said) => { const n = withDefaults(P.ctx.settings); save({ ...n, whales: { ...n.whales, [k]: on } }, said); };
  const nm = (t, hint) => h('div', { class: 'name', style: 'padding:10px 0' }, t, h('small', {}, hint));
  const rec = (k, hz) => {
    const r = recordOf(BASE[k][hz], live?.[k]?.[hz]), c = r.cents * 100;
    return h('div', { class: 'set-side num', style: 'flex-direction:column;align-items:flex-end;justify-content:center' },
      h('span', { style: `color:var(--${c < 0 ? 'loss' : 'text-1'})` }, `${c < 0 ? '−' : '+'}${Math.abs(c).toFixed(1)}¢ a share`), h('small', {}, `average of ${r.n.toLocaleString('en-US')} windows`));
  };
  const cell = (t) => h('div', { class: 'set-side', style: 'border-top:0;min-height:24px;justify-content:flex-end' }, t);
  redraw(P.whales,
    h('p', { class: 'set-p' }, 'When a signal you switch on appears, the panel says which side to buy, with a chime. Each number is what buying that side made a share on average, after fees, in past windows with that signal: bought on Polymarket US within 90 seconds of the whale\'s bet and held until the window ended. Signals priced at 99¢ or more (or 1¢ or less) are skipped. The numbers update with every window the panel shows.'),
    h('div', { class: 'set-alerts', style: 'grid-template-columns:minmax(0,1fr) 130px 130px auto;align-items:stretch;margin-top:var(--sp-4)' },
      h('div', { style: 'border-top:0;min-height:24px' }), cell('15m windows'), cell('5m windows'), h('div', { style: 'border-top:0;min-height:24px' }),
      ...KINDS.flatMap((k) => [nm(KIND_NAME[k], KIND_HINT[k]), rec(k, '15m'), rec(k, '5m'),
        h('div', {}, toggle({ label: KIND_NAME[k], hideLabel: true, checked: W[k], onChange: (on) => setW(k, on, `"${KIND_NAME[k]}" is ${on ? 'on' : 'off'}.`) }))])),
    h('div', { class: 'set-alerts', style: 'margin-top:var(--sp-5)' },
      nm('Whale signal chime', 'Plays when a signal to buy appears, and again when a second signal agrees. Also sends a desktop notification when no panel is in view.'),
      h('div', {}, toggle({ label: 'Whale signal chime', hideLabel: true, checked: s.alerts.whale_signal, onChange: (on) => save({ ...withDefaults(P.ctx.settings), alerts: { ...withDefaults(P.ctx.settings).alerts, whale_signal: on } }, `Whale signal chime is ${on ? 'on' : 'off'}.`) })),
      h('div', {}, button({ label: 'Test', icon: 'play', onClick: () => testAlert('whale_signal') })),
      nm('Quiet during cool-down and breaks', 'No whale chime while a cool-down, break or stop is showing'),
      h('div', {}, toggle({ label: 'Quiet during cool-down and breaks', hideLabel: true, checked: W.quiet, onChange: (on) => setW('quiet', on, on ? 'The whale chime stays quiet during a cool-down, break or stop.' : 'The whale chime plays during cool-downs and breaks too.') })),
      h('div')));
}

// ----- sell target card -----
// Where a new position's target starts (settings.target): one mode, its own number, and a worked example at the fee the
// engine measures, so the rule reads as a price.
const TARGET_MODE_UI = [
  { value: 'multiple', label: 'Multiple of your money', unit: ['', '×'], name: 'Multiple', hint: 'What you get back after every fee, as a multiple of what you put in' },
  { value: 'price', label: 'Fixed price', unit: ['', '¢'], name: 'Price', hint: 'The same price for every position' },
  { value: 'profit', label: 'Profit a share', unit: ['+', '¢'], name: 'Profit a share', hint: 'What each share makes after every fee' },
  { value: 'none', label: 'None', name: '', hint: '' },
];
function drawTarget() {
  const s = withDefaults(P.ctx.settings), T = s.target, theta = P.ctx.state?.theta?.value ?? DEFAULT_THETA;
  if (same(P.target, [T, theta])) return;
  const save = (field, v, said) => {
    try { P.ctx.saveSettings(setTargetRule(withDefaults(P.ctx.settings), field, v)).then(() => showMsg(P.targetMsg, said, false, 'check')); return true; } catch (e) { showMsg(P.targetMsg, e.message, true, 'caution'); return false; }
  };
  const ui = TARGET_MODE_UI.find((m) => m.value === T.mode);
  // example: 10 shares bought at 27¢ (the user's usual underdog price) with that buy's fee
  const qty = 10, px = 0.27, f = qty * fee(px, theta), st = startTarget(T, { paid: qty * px + f, cash: -qty * px, fees: f, qty }, theta);
  const ex = !st ? 'No target until you press + on the panel.'
    : `They cost $${(qty * px + f).toFixed(2)} with the fee. The target starts at ${Math.round(st.px * 100)}¢.${st.note ? ` ${st.note}` : ''}`;
  // rows as in Alerts (.set-alerts, which every theme styles): a label with its hint, then its control right beside it.
  // None has no number, so that row is left out (an empty slot printed "null")
  const nm = (t, hint) => h('div', { class: 'name', style: 'padding:10px 0' }, t, h('small', {}, hint));
  const rows = [nm('Starts at', 'How a new position\'s target is set'),
    h('div', {}, segmented({ label: 'Sell target', value: T.mode, options: TARGET_MODE_UI.map(({ value, label }) => ({ value, label })), onChange: (m) => save('mode', m, `Sell target: ${TARGET_MODE_UI.find((x) => x.value === m).label}.`) }))];
  if (ui.unit) {
    const k = T.mode, r = TARGET_RULES[k], el = h('input', { class: 'set-in num', type: 'number', inputmode: 'decimal', step: r.dp ? 0.1 : 1, min: r.min, max: r.max, value: String(T[k]), 'aria-label': ui.name });
    el.addEventListener('change', () => el.classList.toggle('err', !save(k, el.value, `Sell target: ${ui.unit[0]}${Number(el.value)}${ui.unit[1]}.`)));
    rows.push(nm(ui.name, ui.hint), h('div', {}, h('div', { class: `set-unit${ui.unit[0] ? ' has-pre' : ''} has-post` }, ui.unit[0] ? h('span', { class: 'pre' }, ui.unit[0]) : null, el, h('span', { class: 'post' }, ui.unit[1]))));
  }
  rows.push(nm('Example', st ? '10 shares bought at 27¢' : 'With None'), h('div', {}, h('span', { class: 'set-p num' }, ex)));
  redraw(P.target,
    h('p', { class: 'set-p', style: 'max-width:none' }, 'Where the sell target starts when you buy. Move it any time with the minus and plus buttons on the panel. It only watches the price; nothing is ordered.'),
    h('div', { class: 'set-alerts', style: 'grid-template-columns:minmax(200px,260px) minmax(0,1fr);align-items:stretch;margin-top:var(--sp-4)' }, ...rows));
}

// ----- appearance card -----
// Theme cards carry their own fixed mini previews (inline colors), so each shows its look whatever theme is active.
const THEME_INFO = {
  frost: ['Frost', 'Light and airy, frosted panels', 'linear-gradient(160deg,#eef3fa,#dfe8f4)', ['rgba(255,255,255,.85)', 'rgba(255,255,255,.85)'], '#2f6fd6', '#c93a63', '#15895c'],
  obsidian: ['Obsidian', 'Dark glass with a soft glow', 'radial-gradient(120% 90% at 20% 0%,#1d2440,#0a0c14 70%)', ['rgba(255,255,255,.06)', 'rgba(255,255,255,.06)'], '#8f7bff', '#ff5d8f', '#3ee0a1'],
  instrument: ['Instrument', 'Machined panels, gauge-style figures', 'linear-gradient(180deg,#2a2d31,#1b1d20)', ['linear-gradient(180deg,#34383d,#2a2d31)', 'linear-gradient(180deg,#34383d,#2a2d31)'], '#f2a33a', '#ff6b5e', '#57d38c'],
  classic: ['Classic', 'The original flat dark look', '#0e0f11', ['#17181b', '#17181b'], '#9aa0a6', '#ff92ad', '#3dd68c'],
};
function themeChoice(cur, onPick) {
  return h('div', { class: 'set-themes', role: 'radiogroup', 'aria-label': 'Theme' }, ...THEMES.map((v) => {
    const [name, desc, bg, [c1, c2], accent, loss, gain] = THEME_INFO[v];
    return h('button', { class: 'set-theme', type: 'button', role: 'radio', 'aria-checked': String(cur === v), onclick: () => onPick(v) },
      h('span', { class: 'mini', style: `background:${bg}`, 'aria-hidden': 'true' },
        h('i', { class: 'bar', style: `background:${accent};width:45%` }),
        h('i', { style: `background:${c1};box-shadow:inset 0 -14px 0 -8px ${gain}` }),
        h('i', { style: `background:${c2};box-shadow:inset 0 -20px 0 -12px ${loss}` })),
      h('span', { class: 'nm' }, h('span', { class: 'radio' }), name),
      h('span', { class: 'ds' }, desc));
  }));
}

function drawPalette() {
  const s = withDefaults(P.ctx.settings);
  redraw(P.pal,
    h('div', { class: 'set-lbl', style: 'margin-bottom:var(--sp-2)' }, 'Theme'),
    themeChoice(s.theme, (v) => P.ctx.saveSettings({ ...withDefaults(P.ctx.settings), theme: v })),
    h('div', { class: 'set-lbl', style: 'margin-bottom:var(--sp-2)' }, 'Panel on Polymarket'),
    panelThemeChoice(s.panelTheme, (v) => P.ctx.saveSettings({ ...withDefaults(P.ctx.settings), panelTheme: v })),
    h('div', { class: 'set-lbl', style: 'margin-bottom:var(--sp-2)' }, 'Side colors (panel and dashboard)'),
    paletteChoice(s.palette, (v) => P.ctx.saveSettings({ ...withDefaults(P.ctx.settings), palette: v })),
    sidePreview(s.palette),
    h('div', { class: 'set-lbl', style: 'margin:var(--sp-6) 0 var(--sp-2)' }, 'Deck colors'),
    deckPaletteChoice(s.deckPalette, (v) => P.ctx.saveSettings({ ...withDefaults(P.ctx.settings), deckPalette: v })),
    h('p', { class: 'set-p small', style: 'margin-top:var(--sp-3)' }, 'The theme sets this dashboard\'s look. The panel on Polymarket can match it or keep a theme of its own, and changes as soon as you pick. Side colors set Up and Down in the panel and this dashboard; the deck on the Polymarket page follows them or uses its own. On the deck, bars for big waiting orders are always green for buy and red for sell. Money is green for a gain and red for a loss in every theme, always with + or −.'));
}

// The panel's own theme, or 'dashboard' to follow whatever the dashboard uses.
function panelThemeChoice(cur, onPick) {
  return h('div', { class: 'set-pal panel-themes', role: 'radiogroup', 'aria-label': 'Panel on Polymarket' },
    ...[['dashboard', 'Same as dashboard'], ...THEMES.map((v) => [v, THEME_INFO[v][0]])].map(([v, label]) =>
      h('button', { class: 'set-opt', type: 'button', role: 'radio', 'aria-checked': String(cur === v), onclick: () => onPick(v) }, h('span', { class: 'radio' }), label)));
}

// Radio pair for the side palette; onPick(value) saves it. Shared with the onboarding page.
export function paletteChoice(cur, onPick) {
  return radios('Side colors (panel and dashboard)', [['default', 'Blue & orange'], ['pm', 'Green & red']], cur, onPick);
}
// The deck's own palette (settings.deckPalette): 'same' follows the side colors.
function deckPaletteChoice(cur, onPick) {
  return radios('Deck colors', [['same', 'Same as panel'], ['default', 'Blue & orange'], ['pm', 'Green & red']], cur, onPick, 'three');
}
const radios = (label, opts, cur, onPick, cls) => h('div', { class: ['set-pal', cls], role: 'radiogroup', 'aria-label': label },
  ...opts.map(([v, text]) => h('button', { class: 'set-opt', type: 'button', role: 'radio', 'aria-checked': String(cur === v), onclick: () => onPick(v) }, h('span', { class: 'radio' }), text)));

export function sidePreview(palette) {
  const sc = (side, word, bid, px, ask, fee) => h('div', { class: `set-sc ${side}` },
    h('div', { class: `hd ${side}` }, icon(side, { size: 12 }), word, h('span', { class: 'bid num' }, `bid ${bid}`)),
    h('div', { class: 'px num' }, px),
    h('div', { class: 'sub num' }, `${ask} ask + ${fee} fee`));
  return h('div', { class: 'set-prev', 'data-palette': palette, 'aria-label': 'Preview', role: 'img' },
    sc('up', 'UP', '54¢', '56.7¢', '55¢', '1.7¢'),
    sc('down', 'DOWN', '45¢', '47.7¢', '46¢', '1.7¢'));
}

// ----- recorder card (recorder-spec 6.1 and 5) -----
// Acceptance 2026-12-13 (facts.md): 383–523 MB/h decoded, so 9–13 GB/day at 24 h. permessage-deflate was negotiated, but
// whether the server compresses its frames, and the bytes on the wire, were not measured: quote the decoded high case.
const REC_GB_DAY = 13;
const REC_PAUSED = { key: 'needs a working API key (see API key)', rejected: 'the server refused the trade feed; retrying within 30 min', socket: 'connecting to the live feed…', storage: 'could not save. Is the disk full?' };
export const recStatusText = (rec) => (rec?.status === 'live' ? 'Recording BTC 5m and 15m' : rec?.status === 'down' ? `Paused: ${REC_PAUSED[rec.reason] ?? rec.reason}` : 'Off');
// rec.exportBy (engine): when unexported recordings start being deleted; set only inside the 48 h caution
export const recCautionText = (by, now) => (by <= now ? 'Export now: unexported recordings older than 14 days are being deleted.'
  : `Export soon: unexported recordings start being deleted ${date(by)} at ${clock(by)}.`);
const bytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

function drawRec() {
  const on = !!withDefaults(P.ctx.settings).record, rec = P.ctx.state?.rec, down = P.ctx.engineDown;
  if (!same(P.recToggle, [on])) redraw(P.recToggle, toggle({ label: 'Record market data', hideLabel: true, checked: on, onChange: (v) => P.ctx.saveSettings({ ...withDefaults(P.ctx.settings), record: v }) }));
  const st = down ? 'down' : rec?.status === 'live' ? 'live' : rec?.status === 'down' ? 'down' : 'off', text = down ? 'Engine not running.' : recStatusText(rec);
  if (!same(P.recStatus, [st, text])) P.recStatus.replaceChildren(h('div', { class: 'fact' }, h('span', { class: `feed ${st}` }, h('i', { class: 'dot' }), text)));
  const by = rec?.exportBy ?? null, now = P.ctx.now();
  if (!same(P.recCaution, [by, by != null && by <= now])) redraw(P.recCaution, by != null ? warnLine(recCautionText(by, now), null) : '');
  const d = P.recData;
  if (!d) return;
  if (d.error || d.firstAt == null || !d.meta?.lastAt) {
    P.recStored.textContent = d.error ? `Could not read the recordings: ${d.error}` : 'Nothing recorded yet.';
    return;
  }
  const s = recSummary({ firstAt: d.firstAt, lastAt: d.meta.lastAt, gaps: d.gaps, exportedThrough: exportedOf(d), now });
  P.recStored.textContent = `${duration(s.recordedMs)} recorded · about ${bytes(d.usage)} on disk · ${s.notExportedMs > 0 ? `not exported: ${duration(s.notExportedMs)}` : 'everything exported'}`;
}
// the engine is the source of truth (it stores an export at once); the stored row covers an engine that is not running
const exportedOf = (d) => Math.max(P.ctx.state?.rec?.exportedThrough ?? 0, d.meta.exportedThrough ?? 0) || null;

async function refreshRec() {
  try {
    if (DEV) P.recData = (await devFixture()).recStore;
    else {
      const [[first], gaps, meta, est] = await Promise.all([getAll('rec', { limit: 1 }), getAll('recgaps'), get('meta', 'rec'), navigator.storage.estimate()]);
      P.recData = { firstAt: first ? first.k[0] * 1000 : null, gaps, meta: meta?.v ?? null, usage: est.usage };
    }
  } catch (e) { P.recData = { error: e.message }; }
  drawRec();
}

// Export new (from exportedThrough) or Export all, as gzip JSON Lines through the save picker; without the picker
// (the harness) a plain download, which never counts as exported.
async function exportRec(btn, isNew) {
  const d = P.recData, to = d?.meta?.lastAt ?? 0, from = isNew && d?.meta ? exportedOf(d) ?? 0 : 0;
  const say = (state, text, bad = false) => { btn.dataset.state = state; showMsg(P.recMsg, text, bad, bad ? 'caution' : null); };
  if (d?.firstAt == null || from >= to) return say('done', 'Nothing new to export.');
  const name = `betterbet-rec-${utcDay(Math.max(from, d.firstAt))}-${utcDay(to)}.jsonl.gz`;
  const picked = globalThis.showSaveFilePicker?.({ suggestedName: name }); // before any await, while the click still counts as user activation
  P.recBtns.forEach((b) => { b.disabled = true; });
  try {
    const handle = await picked;
    say('busy', 'Exporting… 0%');
    const mFrom = Math.floor(from / 60000) * 60;
    const io = {
      readRows: (after, limit) => getAll('rec', { range: IDBKeyRange.bound(after ?? [mFrom], [to / 1000], after != null, true), limit }),
      readGaps: async (f, t) => (await getAll('recgaps')).filter((g) => g.to >= f && g.from <= t),
      readClock: (f, t) => getAll('recclock', { range: IDBKeyRange.bound(f, t) }),
      meta: d.meta,
    };
    const { stream } = exportRecording(io, { from, to, onProgress: (f) => say('busy', `Exporting… ${Math.floor(f * 100)}%`) });
    if (handle) {
      await stream.pipeTo(await handle.createWritable());
      const marked = !isNew || P.ctx.send({ t: 'rec', action: 'exported', through: to });
      say('done', `Saved ${handle.name} · ${bytes((await handle.getFile()).size)}${marked ? '' : ', but not marked exported; Export new will include it again'}`);
    } else {
      download(name, await new Response(stream).blob(), 'application/gzip');
      say('done', `Downloaded ${name}`);
    }
  } catch (e) {
    if (e.name === 'AbortError') { delete btn.dataset.state; showMsg(P.recMsg, 'Export canceled.'); } else say('error', `Export failed: ${e.message}`, true);
  } finally {
    P.recBtns.forEach((b) => { b.disabled = false; });
    refreshRec();
  }
}

// ----- data card -----
function drawData() {
  const d = P.ctx.data;
  const n = d ? `${d.fills?.length ?? 0} fills · ${d.bets?.length ?? 0} bets stored · ` : '';
  P.dataInfo.textContent = `${n}Extension ID …${(globalThis.chrome?.runtime?.id ?? 'dev page').slice(-4)} · moving the extension folder starts a fresh database.`;
}

function exportAll(ctx) {
  const d = ctx.data || {};
  const body = { exportedAt: new Date().toISOString(), bets: d.bets || [], fills: d.fills || [], resolutions: d.resolutions || [], results: d.results || [], events: d.events || [], tags: d.tags || [] };
  download(`betterbet-${globalThis.fmt.dayKey(Date.now())}.json`, JSON.stringify(body, null, 1), 'application/json');
}
