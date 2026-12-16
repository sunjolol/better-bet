// The value snipe's 10 lights: the indicators that did best for buying the underdog when the snipe fires (research of
// 2026-12-14: 60 days, fee 0.11, top 10 entry filters on the older 2/3, one per indicator). Pure: candles in, signals out.
// The math copies research/indicator_hunt.py signals() and gather(); tests/lights.test.mjs checks it against that code.

const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const ema = (x, n, a = 2 / (n + 1)) => { let m = x[0]; return x.map((v) => (m += a * (v - m))); };
const shift = (x, k) => x.map((_, i) => x[Math.max(0, i - k)]);
const roll = (x, n, f) => x.map((v, i) => (i < n - 1 ? v : f(x.slice(i - n + 1, i + 1)))); // warm-up bars copy x
const sma = (x, n) => roll(x, n, (w) => w.reduce((s, v) => s + v, 0) / n);
const hiN = (x, n) => roll(x, n, (w) => Math.max(...w));
const loN = (x, n) => roll(x, n, (w) => Math.min(...w));
const histOf = (c) => { const e12 = ema(c, 12), e26 = ema(c, 26), m = c.map((_, i) => e12[i] - e26[i]), s = ema(m, 9); return m.map((x, i) => x - s[i]); };

// Up-term signal per bar: +1 points Up, −1 Down, 0 no call
const IND = {
  col: ({ o, c }) => c.map((x, i) => sgn(x - o[i])),
  macd: ({ c }) => histOf(c).map(sgn),
  macdUp: ({ c }) => { const h = histOf(c); return h.map((x, i) => sgn(x - h[Math.max(0, i - 1)])); },
  sma: ({ c }) => { const a = sma(c, 50), b = sma(c, 200); return a.map((x, i) => sgn(x - b[i])); },
  roc: ({ c }) => c.map((x, i) => sgn(x - c[Math.max(0, i - 10)])),
  obv: ({ c, v }) => { let s = 0; const obv = c.map((x, i) => (s += sgn(x - c[Math.max(0, i - 1)]) * v[i])), e = ema(obv, 20); return obv.map((x, i) => sgn(x - e[i])); },
  stoch: ({ h, l, c }) => {
    const hh = hiN(h, 14), ll = loN(l, 14), K = sma(c.map((x, i) => (100 * (x - ll[i])) / Math.max(hh[i] - ll[i], 1e-9)), 3), D = sma(K, 3);
    return K.map((x, i) => sgn(x - D[i]));
  },
  ichimoku: ({ h, l, c }) => {
    const hm = (n) => { const a = hiN(h, n), b = loN(l, n); return a.map((x, i) => (x + b[i]) / 2); };
    const h9 = hm(9), h26 = hm(26), sa = shift(h9.map((x, i) => (x + h26[i]) / 2), 26), sb = shift(hm(52), 26);
    return c.map((x, i) => (x > Math.max(sa[i], sb[i]) ? 1 : x < Math.min(sa[i], sb[i]) ? -1 : 0));
  },
  psar: ({ h, l }) => {
    const out = [1];
    let up = true, af = 0.02, ep = h[0], sar = l[0];
    for (let i = 1; i < h.length; i++) {
      sar += af * (ep - sar);
      if (up) {
        sar = Math.min(sar, l[i - 1], l[Math.max(i - 2, 0)]);
        if (l[i] < sar) { up = false; sar = ep; ep = l[i]; af = 0.02; } else if (h[i] > ep) { ep = h[i]; af = Math.min(af + 0.02, 0.2); }
      } else {
        sar = Math.max(sar, h[i - 1], h[Math.max(i - 2, 0)]);
        if (h[i] > sar) { up = true; sar = ep; ep = h[i]; af = 0.02; } else if (l[i] < ep) { ep = l[i]; af = Math.min(af + 0.02, 0.2); }
      }
      out.push(up ? 1 : -1);
    }
    return out;
  },
};

// need: +1 = lit when every part points the judged side's way (the underdog, or the side held), −1 = the other way.
// parts: [indicator, minutes, bars back]. In `what`, {you} / {them} become the judged side / the other one.
// What snipes with a light lit made comes from the window history at the user's own snipe settings (engine/history.js
// snipeFigures), so it follows the settings and grows with every watched window.
const tri = (ind, tfs) => tfs.map((tf) => [ind, tf, 0]);
export const LIGHTS = [
  { id: 'ichimoku', group: 'trend', name: 'Ichimoku cloud · 1h 4h 1D', need: 1, parts: tri('ichimoku', [60, 240, 1440]), what: 'BTC is on {you} side of the cloud on all three' },
  { id: 'obv', group: 'trend', name: 'OBV vs EMA 20 · 1h 4h 1D', need: 1, parts: tri('obv', [60, 240, 1440]), what: 'volume flow leans {you} way on all three' },
  { id: 'roc', group: 'trend', name: 'ROC 10 · 1h 4h 1D', need: 1, parts: tri('roc', [60, 240, 1440]), what: 'BTC moved {you} way over the last 10 bars on all three' },
  { id: 'macd', group: 'trend', name: 'MACD vs signal · 1h 4h 1D', need: 1, parts: tri('macd', [60, 240, 1440]), what: 'MACD is on {you} side of its signal line on all three' },
  { id: 'psar', group: 'trend', name: 'Parabolic SAR · 1h 4h 1D', need: 1, parts: tri('psar', [60, 240, 1440]), what: 'SAR points {you} way on all three' },
  { id: 'sma', group: 'trend', name: 'SMA 50 vs 200 · 5m 15m 30m', need: 1, parts: tri('sma', [5, 15, 30]), what: 'SMA 50 is on {you} side of SMA 200 on all three' },
  { id: 'pull3', group: 'pullback', name: '3 candles · 30m', need: -1, parts: [['col', 30, 0], ['col', 30, 1], ['col', 30, 2]], what: 'the last three 30m candles all ran toward {them}' },
  { id: 'last', group: 'pullback', name: 'Last candle · 30m 1h 4h', need: -1, parts: tri('col', [30, 60, 240]), what: 'the last 30m, 1h and 4h candles all closed toward {them}' },
  { id: 'macdUp', group: 'pullback', name: 'MACD histogram · 30m 1h 4h', need: -1, parts: tri('macdUp', [30, 60, 240]), what: 'the MACD histogram is moving toward {them} on all three' },
  { id: 'stoch', group: 'turn', name: 'Stochastic K vs D · 1m', need: 1, parts: [['stoch', 1, 0]], what: '1m Stochastic K is on {you} side of D' },
];

// Coinbase rows [time, low, high, open, close, volume] -> closed bars (start + gran <= nowS) on a full grid up to the
// newest row, gaps filled flat at the last close with no volume (as the research did). -> {t, o, h, l, c, v}
export function toBars(rows, gran, nowS) {
  const by = new Map((rows || []).map((r) => [r[0], r])), B = { t: [], o: [], h: [], l: [], c: [], v: [] };
  if (!by.size) return B;
  const end = Math.min(Math.floor(nowS / gran) * gran - gran, Math.max(...by.keys()));
  let pc = null;
  for (let t = Math.min(...by.keys()); t <= end; t += gran) {
    const r = by.get(t);
    if (r) pc = r[4];
    B.t.push(t); B.o.push(r ? r[3] : pc); B.h.push(r ? r[2] : pc); B.l.push(r ? r[1] : pc); B.c.push(pc); B.v.push(r ? r[5] : 0);
  }
  return B;
}

// k bars of gran seconds -> one bar, aligned to multiples of k·gran (UTC), complete buckets only
export function agg(B, k, gran) {
  const out = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (let i = 0; i + k <= B.t.length; i++) {
    if (B.t[i] % (k * gran)) continue;
    const j = i + k;
    out.t.push(B.t[i]); out.o.push(B.o[i]); out.h.push(Math.max(...B.h.slice(i, j))); out.l.push(Math.min(...B.l.slice(i, j)));
    out.c.push(B.c[j - 1]); out.v.push(B.v.slice(i, j).reduce((s, x) => s + x, 0));
  }
  return out;
}

// bars = {minutes: {t, o, h, l, c, v}} -> {lightId: [Up-term signal per part]}, null for a part whose chart is more than
// one bar behind (Coinbase lag or a failed fetch)
export function upSignals(bars, nowS) {
  const memo = {}, out = {};
  const at = (ind, tf, back) => {
    const B = bars[tf], n = B?.t.length ?? 0, sec = tf * 60;
    if (!n || B.t[n - 1] < Math.floor(nowS / sec) * sec - 2 * sec || n <= back) return null;
    return (memo[`${ind}${tf}`] ??= IND[ind](B))[n - 1 - back];
  };
  for (const L of LIGHTS) out[L.id] = L.parts.map(([ind, tf, back]) => at(ind, tf, back));
  return out;
}

// The 10 lights' calls as one number, for the window history (data/lab-windows.json, engine/history.js): bit i when every
// part of light i points Up, bit i + 10 when every part points Down; split or unknown sets neither.
export const lightCode = (up) => LIGHTS.reduce((c, L, i) => {
  const s = up?.[L.id];
  if (!s || s.some((x) => x == null)) return c;
  return s.every((x) => x === 1) ? c | (1 << i) : s.every((x) => x === -1) ? c | (1 << (i + 10)) : c;
}, 0);
// light i lit for the judged side (sideUp ±1) in a code: every part points need × sideUp
export const litIn = (code, i, sideUp) => !!(code & (1 << (LIGHTS[i].need * sideUp > 0 ? i : i + 10)));

const cents = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}¢`;
const pastOf = (f) => (!f ? ' Past results show once the history is read.' : !f.n ? ' No past snipe at your settings had it lit.'
  : ` Past snipes at your settings with it lit: ${cents(f.mean)} a share after fees, give or take ${f.half.toFixed(1)}¢, over ${f.n.toLocaleString('en-US')} snipe${f.n === 1 ? '' : 's'}.`);

// up = upSignals(...), sideUp = +1 when the judged side is Up, −1 when Down; mine: it is the side held, not the underdog
// -> {side, mine, lit, known, k (parts pointing the needed way, all lights), n (all parts), lights: [{id, group, k, n, lit, known, tip}]}
// figs: snipeFigures(...) for this window length (engine/history.js), or null while the history loads
export function lightsOf(up, sideUp, mine = false, figs = null) {
  const words = mine ? { you: 'your', them: 'the other side' } : { you: "the underdog's", them: 'the favorite' };
  const lights = LIGHTS.map((L) => {
    const s = (up?.[L.id] ?? L.parts.map(() => null)).map((x) => (x == null ? null : x * sideUp));
    const known = s.every((x) => x != null), k = s.filter((x) => x === L.need).length, n = s.length;
    const tip = `${L.name}\nLit when ${L.what.replace(/\{(you|them)\}/g, (_, w) => words[w])}.${known ? n > 1 ? ` Now ${k} of ${n}.` : '' : ' Waiting for candles.'} ${pastOf(figs?.lights?.[L.id])}`;
    return { id: L.id, group: L.group, k, n, known, lit: known && k === n, tip };
  });
  return { side: sideUp > 0 ? 'up' : 'down', mine, lit: lights.filter((l) => l.lit).length, known: lights.filter((l) => l.known).length,
    k: lights.reduce((s, l) => s + l.k, 0), n: lights.reduce((s, l) => s + l.n, 0), lights };
}
