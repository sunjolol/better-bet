// Render-and-inspect harness: launches Vivaldi (or Chrome) with a throwaway profile and the unpacked extension,
// optionally hands it the API key from polymarket-helper/.env (never printed), opens pages, saves screenshots
// and prints console errors from every extension context. The profile is deleted afterwards.
//
//   node extension/tests/harness.mjs [--key] [--wait 20] [--out <dir>] [--size 1600x1000] [--browser chrome|vivaldi|<exe>]
//        [--keep] [--headed] [--names a,b,…] [--eval <js>] [--record] [--export <file.jsonl.gz>] [url-or-path ...]
//   "path" = an extension page such as dashboard.html; anything starting with http is opened as is.
//   Default pages: the current BTC 5m market on polymarket.us, and dashboard.html.
//   Each page opens in its own window, so every page is visible (panels poll at the visible cadence) and renders.
//   Headless by default: a headed window cannot be larger than the screen, and its capture repeats past the window.
//   --names: output file names (without .png) for the pages, in order. --eval: an expression awaited on each
//   extension page (never on polymarket.us) just before its screenshot, e.g. to press a filter chip.
//   --key also marks onboarding done, so dashboard pages do not redirect to #welcome.
//   --panel-width <px> stores that panel width before any page opens (the panel caps it to what the window allows).
//   --record turns the recorder on in the throwaway profile. --export <file>: after the wait, runs the engine's export
//   (everything recorded) in an extension page and writes the gzip bytes to <file>. It never marks anything exported.
//   --frames <file>: writes the engine socket's frames ("<ms> < json" received, "<ms> > json" sent) for feed questions.
//   Handshake events (they carry the signed headers) are never read.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(EXT, '..');
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); if (i < 0) return dflt; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const flag = (name) => { const i = argv.indexOf(name); if (i < 0) return false; argv.splice(i, 1); return true; };
flag('--headless'); // the default now; kept so older commands still parse
const useKey = flag('--key'), keep = flag('--keep'), headed = flag('--headed'), record = flag('--record');
const exportTo = opt('--export', ''), framesTo = opt('--frames', ''), panelW = Number(opt('--panel-width', '0'));
const names = opt('--names', '')?.split(',').filter(Boolean) ?? [], evalJs = opt('--eval', '');
const waitS = Number(opt('--wait', '20'));
const out = path.resolve(opt('--out', path.join(os.tmpdir(), 'pm-ext-shots')));
const [W, H] = opt('--size', '1600x1000').split('x').map(Number);
// Vivaldi by default (the user's browser); --browser chrome for a second opinion.
const BROWSERS = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', vivaldi: `${process.env.LOCALAPPDATA}/Vivaldi/Application/vivaldi.exe` };
const b0 = opt('--browser', 'vivaldi'), exe = BROWSERS[b0] || b0;
const port = 9400 + Math.floor(Math.random() * 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIVALDI_OWN = 'mpognobbkildjkofajifpdfhcoklimli'; // Vivaldi's built-in UI extension, also a service worker

const slugTime = (L) => { const s = Math.floor(Date.now() / 1000 / L) * L, d = new Date(s * 1000).toISOString(); return `${d.slice(0, 10)}-${d.slice(11, 13)}${d.slice(14, 16)}z`; };
const pages = argv.length ? argv : [`https://polymarket.us/event/btc-updown-5m-${slugTime(300)}`, 'dashboard.html'];

fs.mkdirSync(out, { recursive: true });
const frames = framesTo ? fs.createWriteStream(path.resolve(framesTo)) : null;
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-ext-profile-'));
const browser = spawn(exe, [...(headed ? [] : ['--headless=new']), `--user-data-dir=${prof}`, `--load-extension=${EXT}`, '--disable-features=DisableLoadExtensionCommandLineSwitch',
  '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${port}`, `--window-size=${W + 300},${H + 300}`, 'about:blank'], { stdio: 'ignore' });

// One browser-level DevTools connection; each page or worker is attached to it as a flattened session (the way
// Puppeteer does it). Per-target sockets and PUT /json/new tabs stop answering in Vivaldi 8.3.
async function connect() {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl); let id = 0; const pending = new Map(), listeners = [];
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else listeners.forEach((f) => f(m)); };
  // every call times out after 30s, so a stuck target fails the run instead of hanging it
  const send = (method, params = {}, sessionId) => new Promise((r, j) => {
    const n = ++id, to = setTimeout(() => { pending.delete(n); j(new Error(`CDP ${method} timed out`)); }, 30000);
    pending.set(n, (m) => { clearTimeout(to); r(m); });
    ws.send(JSON.stringify({ id: n, method, params, ...(sessionId && { sessionId }) }));
  });
  return { send, on: (f) => listeners.push(f) };
}
const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json());
const logs = [];
const watched = new Set();
let B; // the browser connection
async function watch(t) {
  if (watched.has(t.id) || t.url?.includes(VIVALDI_OWN) || t.type === 'browser') return null;
  if (/worker/.test(t.type) && !String(t.url).startsWith('chrome-extension://')) return null; // the site's own workers
  watched.add(t.id);
  const where = `${t.type} ${String(t.url).replace(/^chrome-extension:\/\/[a-z]+\//, 'ext:/').slice(0, 70)}`;
  const att = await B.send('Target.attachToTarget', { targetId: t.id, flatten: true });
  const sid = att.result?.sessionId;
  if (!sid) { logs.push(`[harness] ${where}: attach failed ${JSON.stringify(att.error || {})}`); return null; }
  B.on((m) => {
    if (m.sessionId !== sid) return;
    if (m.method === 'Runtime.exceptionThrown') logs.push(`[exception] ${where}: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`.slice(0, 600));
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(m.params.type))
      logs.push(`[console.${m.params.type}] ${where}: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`.slice(0, 600));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|ERR_BLOCKED_BY_CLIENT/.test(`${m.params.entry.url || ''} ${m.params.entry.text}`))
      logs.push(`[log.error] ${where}: ${m.params.entry.text} ${m.params.entry.url || ''}`.slice(0, 600));
    if (frames && /^Network\.webSocketFrame(Received|Sent)$/.test(m.method)) frames.write(`${Date.now()} ${m.method.endsWith('Sent') ? '>' : '<'} ${m.params.response.payloadData}\n`);
  });
  const c = { send: (method, params) => B.send(method, params, sid) };
  await c.send('Runtime.enable').catch((e) => logs.push(`[harness] ${where}: ${e.message}`));
  await c.send('Log.enable').catch(() => {});
  if (frames && String(t.url).endsWith('/offscreen.html')) await c.send('Network.enable').catch((e) => logs.push(`[harness] frames: ${e.message}`));
  return c;
}

// Export all, the way the dashboard builds its io, in a fresh extension page (the save picker cannot be automated).
// It never sends {t:'rec', action:'exported'}. shortcut: the file crosses CDP as one base64 string, fine up to tens of MB.
async function exportRecording(extId) {
  const url = `chrome-extension://${extId}/manifest.json`; // any extension-origin page that runs nothing of its own
  const { result } = await B.send('Target.createTarget', { url, newWindow: true });
  for (let i = 0; i < 40 && !(await targets()).some((x) => x.id === result.targetId); i++) await sleep(250);
  await sleep(3000);
  const c = await watch({ id: result.targetId, type: 'page', url });
  const r = await c.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(async () => {
    const db = await import('/engine/db.js'), { exportRecording } = await import('/engine/recorder.js');
    const meta = (await db.get('meta', 'rec'))?.v;
    if (!meta?.lastAt) return { error: 'nothing flushed yet' };
    const to = meta.lastAt, io = {
      readRows: (after, limit) => db.getAll('rec', { range: IDBKeyRange.bound(after ?? [0], [to / 1000], after != null, true), limit }),
      readGaps: () => db.getAll('recgaps'), readClock: () => db.getAll('recclock'), meta,
    };
    const { stream, done } = exportRecording(io, { from: 0, to });
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { b64: btoa(s), counts: await done };
  })()` });
  const v = r.result?.result?.value;
  if (!v?.b64) throw new Error(`export failed: ${v?.error || r.result?.exceptionDetails?.exception?.description || 'no result'}`);
  const file = path.resolve(exportTo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(v.b64, 'base64'));
  console.log('export', file, `${fs.statSync(file).size} bytes`, JSON.stringify(v.counts));
}

let code = 0;
try {
  let ext = null;
  for (let i = 0; i < 30 && !ext; i++) { await sleep(500); ext = (await targets().catch(() => [])).find((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://') && !t.url.includes(VIVALDI_OWN)); }
  if (!ext) throw new Error('extension service worker not found: does manifest.json load?');
  const extId = ext.url.split('/')[2];
  console.log('extension id', extId);
  B = await connect();
  const sw = await watch(ext);
  if (useKey) {
    process.loadEnvFile(path.join(ROOT, '.env'));
    // the extension exposes self.__testSetKey(keyId, secret) in its service worker for this harness only
    const r = await sw.send('Runtime.evaluate', { expression: `(self.__testSetKey ? self.__testSetKey(${JSON.stringify(process.env.POLYMARKET_KEY_ID)}, ${JSON.stringify(process.env.POLYMARKET_SECRET_KEY)}) : Promise.reject(new Error('no __testSetKey'))).then(() => 'key set', (e) => 'key error: ' + e.message)`, awaitPromise: true, returnByValue: true });
    console.log(r.result?.result?.value ?? 'key: no result');
    await sw.send('Runtime.evaluate', { expression: `chrome.storage.local.get('settings').then((r) => chrome.storage.local.set({ settings: { ...r.settings, onboarded: true } }))`, awaitPromise: true });
  }
  if (record) await sw.send('Runtime.evaluate', { expression: `chrome.storage.local.get('settings').then((r) => chrome.storage.local.set({ settings: { ...r.settings, record: true } }))`, awaitPromise: true });
  if (panelW) await sw.send('Runtime.evaluate', { expression: `chrome.storage.local.set({ panel: { width: ${panelW}, collapsed: false, followSeries: 'btc-5m' } })`, awaitPromise: true });
  const opened = [];
  for (const p of pages) {
    const url = p.startsWith('http') ? p : `chrome-extension://${extId}/${p}`;
    // Vivaldi draws its own UI inside the window, so the window gets room to spare; the viewport is then set to W×H
    const { result } = await B.send('Target.createTarget', { url, newWindow: true, width: W + 300, height: H + 300 });
    if (!result?.targetId) throw new Error(`page did not open: ${url}`);
    // Vivaldi 8.3 never answers a page attached in its first moments: wait until it is listed, then 3s more
    for (let i = 0; i < 40 && !(await targets()).some((x) => x.id === result.targetId); i++) await sleep(250);
    await sleep(3000);
    const c = await watch({ id: result.targetId, type: 'page', url });
    await c.send('Page.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    opened.push({ p, c });
  }
  // also watch the offscreen document and any other extension pages that appear
  for (let s = 0; s < waitS; s += 2) { for (const t of await targets()) await watch(t); await sleep(2000); }
  for (const [i, { p, c }] of opened.entries()) {
    await c.send('Page.bringToFront');
    if (evalJs && !p.startsWith('http')) {
      const r = await c.send('Runtime.evaluate', { expression: evalJs, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) logs.push(`[harness] --eval on ${p}: ${r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text}`);
      else if (r.result?.result?.value !== undefined) console.log('eval', p, JSON.stringify(r.result.result.value));
    }
    await sleep(800);
    const shot = await c.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(out, names[i] ? `${names[i]}.png` : `${String(i + 1).padStart(2, '0')}-${p.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '_').slice(0, 60)}.png`);
    fs.writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
    const info = await c.send('Runtime.evaluate', { expression: `JSON.stringify({ title: document.title, w: innerWidth, h: innerHeight, scrollW: document.documentElement.scrollWidth })`, returnByValue: true });
    console.log('screenshot', file, info.result?.result?.value || '');
  }
  if (exportTo) await exportRecording(extId);
} catch (e) { console.log('harness error:', e.message); code = 1; }
console.log(logs.length ? `--- ${logs.length} console problems ---\n${[...new Set(logs)].join('\n')}` : '--- no console errors ---');
frames?.end();
try { execSync(`taskkill /PID ${browser.pid} /T /F`, { stdio: 'ignore' }); } catch {}
await sleep(1500);
if (!keep) fs.rmSync(prof, { recursive: true, force: true });
process.exit(code);
