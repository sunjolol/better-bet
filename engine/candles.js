// Coinbase BTC-USD candles for the value-snipe lights (public, CORS *, so no Polymarket traffic). A granularity is
// refetched only once a new bar of it has closed: about 1.4 requests a minute while a panel shows a BTC value snipe.
import { toBars, agg, upSignals } from '../lib/lights.js';

const API = 'https://api.exchange.coinbase.com/products/BTC-USD/candles';
const PAGES = { 60: 1, 300: 1, 900: 2, 3600: 4, 86400: 1 }; // × 300 bars: enough warm-up to match the research (tests/lights.test.mjs)
const RETRY_MS = 15e3;

export function createCandles(fetchFn = (u) => fetch(u, { cache: 'no-store' })) {
  const rows = {}, tryAt = {};
  let busy = false, up = null, upAt = 0;

  async function load(g, nowS) {
    const end = Math.floor(nowS / g) * g, got = [];
    for (let p = PAGES[g] - 1; p >= 0; p--) {
      const e = end - p * 300 * g, r = await fetchFn(`${API}?granularity=${g}&start=${e - 300 * g}&end=${e}`);
      if (!r.ok) throw new Error(`coinbase candles HTTP ${r.status}`);
      got.push(...(await r.json()));
    }
    rows[g] = got;
  }

  return {
    // nowMs: engine time. Fetches the first granularity whose newest closed bar is missing; one request chain at a time.
    async tick(nowMs) {
      const nowS = nowMs / 1000;
      if (busy) return;
      const g = Object.keys(PAGES).map(Number).find((x) => {
        const want = Math.floor(nowS / x) * x - x;
        return !(rows[x]?.some((r) => r[0] === want)) && nowMs >= (tryAt[x] ?? 0);
      });
      if (g == null) return;
      busy = true; tryAt[g] = nowMs + RETRY_MS; // Coinbase can lag a closed bar by a few seconds: try again shortly
      try { await load(g, nowS); up = null; } finally { busy = false; }
    },
    // -> {lightId: [Up-term signal per part]} (lib/lights.js upSignals), recomputed at most once a second
    signals(nowMs) {
      const nowS = nowMs / 1000;
      if (up && Math.floor(nowS) === upAt) return up;
      const m15 = toBars(rows[900], 900, nowS), h1 = toBars(rows[3600], 3600, nowS);
      up = upSignals({ 1: toBars(rows[60], 60, nowS), 5: toBars(rows[300], 300, nowS), 15: m15, 30: agg(m15, 2, 900), 60: h1, 240: agg(h1, 4, 3600), 1440: toBars(rows[86400], 86400, nowS) }, nowS);
      upAt = Math.floor(nowS);
      return up;
    },
  };
}
