// Module worker of the offscreen engine: recomputes everything engine/history.js learns from the window history, off
// the engine's thread (the cross-validated fit takes a second or two). The bundled files are read once per worker.
// in:  { rules: settings.value, theta, fits: bool (false keeps the last fit) }; the watched windows come from the
//      'history' store and the watched hours' σ from meta 'volHours', read here so the engine never copies them across
// out: { ok, out: { fits, snipes, rates, hist, records, cone } } | { ok: false, error }
import { mergeHistory, fitReading, snipeFigures, baseRatesOf, aidRecordsOf, conesOf, hoursOf, volByHourOf } from './history.js';
import { get, getAll } from './db.js';

const json = (f) => fetch(new URL(`../data/${f}`, import.meta.url)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
let file = null, aidFile, shipped, pastHours; // pastHours: the σ of every hour in data/past-btc.bin (absent from the public copy)
async function bundled() {
  file ??= await fetch(new URL('../data/lab-windows.json', import.meta.url)).then((r) => r.json());
  aidFile ??= await json('aid-records.json');
  shipped ??= (await json('base-rates.json'))?.volByHour ?? null;
  if (!pastHours) {
    const bin = await fetch(new URL('../data/past-btc.bin', import.meta.url)).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
    pastHours = bin ? hoursOf(new Float64Array(bin, 0, 1)[0], new Float32Array(bin, 8)) : new Map();
  }
}

globalThis.onmessage = async ({ data: { rules, theta, fits } }) => {
  try {
    await bundled();
    // shortcut: every watched window is read each time; after a few years of watching, keep per-window sums instead
    const [live, vh] = await Promise.all([getAll('history'), get('meta', 'volHours')]);
    const H = mergeHistory(file, live), HZ = ['15m', '5m'];
    const hours = new Map([...pastHours, ...Object.entries(vh?.v ?? {}).map(([h, s]) => [+h, s])]);
    globalThis.postMessage({ ok: true, out: {
      fits: fits ? Object.fromEntries(HZ.map((hz) => [hz, fitReading(H[hz].windows)])) : null,
      snipes: Object.fromEntries(HZ.map((hz) => [hz, snipeFigures(H[hz].windows, rules[hz], theta)])),
      rates: baseRatesOf(H, theta, volByHourOf(hours, shipped)),
      hist: Object.fromEntries(HZ.map((hz) => [hz, { windows: H[hz].windows.length, live: H[hz].live, from: H[hz].from, to: H[hz].to }])),
      records: aidRecordsOf(aidFile, live),
      cone: conesOf(aidFile, live),
    } });
  } catch (e) {
    globalThis.postMessage({ ok: false, error: String(e?.stack ?? e) });
  }
};
