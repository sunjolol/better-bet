// Module worker of the offscreen engine: recomputes everything engine/history.js learns from the window history, off
// the engine's thread (the cross-validated fit takes a second or two). The bundled history is read once per worker.
// in:  { rules: settings.value, theta, volByHour, fits: bool (false keeps the last fit) }; the watched windows come from
//      the 'history' store, read here so the engine never copies a year of rows across
// out: { ok, out: { fits, snipes, rates, hist } } | { ok: false, error }
import { mergeHistory, fitReading, snipeFigures, baseRatesOf } from './history.js';
import { getAll } from './db.js';

let file = null;
globalThis.onmessage = async ({ data: { rules, theta, volByHour, fits } }) => {
  try {
    file ??= await fetch(new URL('../data/lab-windows.json', import.meta.url)).then((r) => r.json());
    // shortcut: every watched window is read each time; after a few years of watching, keep per-window sums instead
    const live = await getAll('history'), H = mergeHistory(file, live), HZ = ['15m', '5m'];
    globalThis.postMessage({ ok: true, out: {
      fits: fits ? Object.fromEntries(HZ.map((hz) => [hz, fitReading(H[hz].windows)])) : null,
      snipes: Object.fromEntries(HZ.map((hz) => [hz, snipeFigures(H[hz].windows, rules[hz], theta)])),
      rates: baseRatesOf(H, theta, volByHour),
      hist: Object.fromEntries(HZ.map((hz) => [hz, { windows: H[hz].windows.length, live: H[hz].live, from: H[hz].from, to: H[hz].to }])),
    } });
  } catch (e) {
    globalThis.postMessage({ ok: false, error: String(e?.stack ?? e) });
  }
};
