// Coinbase and Kraken BTC books, the deck's 3 s × $5 heat grid, walls, TRADED, and Polymarket big trades (plan §2.5,
// §2.6, §3.5). Pure: no chrome.*, DOM or sockets; engine/spot.js feeds it. Prices are dollars, times epoch seconds.

export const COL = 3, ROW = 5, LEAD = 180, BAND_ROWS = 160; // the deck's band: ptb (or BTC) ± $400
const KEEP = 400, SPAN = 160; // columns kept (1,200 s ≥ a 15m window + lead-in); rows kept each side of the mid (± $800)
const KR_DEPTH = 500, WALL_N = 5, WALL_HOLD = 0.5;
// W_min = max($500K, 2 × median non-zero $5 row within ± $100 of the mid): the plan's 5 × became 2 × on the 5-minute
// capture of 2026-12-15 (100 columns). The median row there was $461K, so 5 × asked one price to hold ~$2.3M,
// and no level within ± $150 of the price ever did (largest: $2.0M on Kraken), so no bar would show where the deck
// looks. 1 × (≈ the $500K floor) let 61 levels through in 5 minutes, mostly Kraken's $750K quotes that re-price every
// 15–24 s, with a bar near the price in 63 of 100 columns. 2 × ($630K–1.17M, median $928K) showed one in 12 of 100.
const WALL_FLOOR = 500e3, WALL_X = 2;

// ---------- Coinbase Exchange level2_batch: {bids, asks} as Map(price -> BTC) ----------
export const cbBook = () => ({ bids: new Map(), asks: new Map(), ok: false });
const cbLevels = (xs) => new Map(xs.map(([p, s]) => [+p, +s]));

// snapshot replaces the book; l2update changes [side 'buy'|'sell', price, size] (size "0" removes). -> applied
export function cbApply(book, m) {
  if (m.type === 'snapshot') { book.bids = cbLevels(m.bids); book.asks = cbLevels(m.asks); book.ok = true; return true; }
  if (m.type !== 'l2update' || !book.ok) return false;
  for (const [side, p, s] of m.changes) {
    const lv = side === 'buy' ? book.bids : book.asks, q = +s;
    if (q > 0) lv.set(+p, q); else lv.delete(+p);
  }
  return true;
}

// ---------- Kraken v2 book: bids/asks as [price, qty] arrays, best first, top 500 ----------
export const krBook = () => ({ bids: [], asks: [], ok: false });

// first index whose price is not better than p (bids high to low, asks low to high)
function seek(lv, p, desc) {
  let lo = 0, hi = lv.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (desc ? lv[m][0] > p : lv[m][0] < p) lo = m + 1; else hi = m; }
  return lo;
}
function krSet(lv, p, q, desc) {
  const i = seek(lv, p, desc);
  if (lv[i]?.[0] === p) { if (q > 0) lv[i][1] = q; else lv.splice(i, 1); } else if (q > 0) lv.splice(i, 0, [p, q]);
}

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export function crc32(s) {
  let c = -1;
  for (let i = 0; i < s.length; i++) c = CRC[(c ^ s.charCodeAt(i)) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
// Kraken v2 docs: top 10 asks then top 10 bids, each price and qty at the pair's precision (BTC/USD: 1 and 8) with the
// point and leading zeros removed, concatenated, CRC32. JSON numbers drop trailing zeros, so toFixed puts them back.
const digits = (x, dp) => x.toFixed(dp).replace('.', '').replace(/^0+/, '');
export const krChecksum = (b) => crc32([...b.asks.slice(0, 10), ...b.bids.slice(0, 10)].map(([p, q]) => digits(p, 1) + digits(q, 8)).join(''));

// d = data[0] of a book message ({bids:[{price, qty}], asks, checksum}). -> checksum ok; on false the book is not used
// (ok = false) until spot.js resubscribes and a new snapshot arrives.
export function krApply(book, type, d) {
  if (type === 'snapshot') { book.bids = []; book.asks = []; book.ok = true; } else if (!book.ok) return false;
  for (const { price, qty } of d.bids || []) krSet(book.bids, price, qty, true);
  for (const { price, qty } of d.asks || []) krSet(book.asks, price, qty, false);
  if (book.bids.length > KR_DEPTH) book.bids.length = KR_DEPTH;
  if (book.asks.length > KR_DEPTH) book.asks.length = KR_DEPTH;
  return (book.ok = d.checksum == null || krChecksum(book) === d.checksum);
}

// size at one price (0 when absent), for wall checks
const sizeAt = (book, side, p) => {
  const lv = book[side === 'bid' ? 'bids' : 'asks'];
  if (lv instanceof Map) return lv.get(p) ?? 0;
  const l = lv[seek(lv, p, side === 'bid')];
  return l?.[0] === p ? l[1] : 0;
};
const bestOf = (book) => {
  if (book.bids instanceof Map) {
    let b = -Infinity, a = Infinity;
    for (const p of book.bids.keys()) if (p > b) b = p;
    for (const p of book.asks.keys()) if (p < a) a = p;
    return [b, a];
  }
  return [book.bids[0]?.[0] ?? -Infinity, book.asks[0]?.[0] ?? Infinity];
};

// ---------- the grid: one column every 3 s, per asset ----------
// col = {t, b0 (bucket of row 0), bid/ask (usd per row, ± SPAN rows of the mid), tr (Map bucket -> usd traded since the
// previous column), flow ([bought, sold]: usd taken from the asks and from the bids since the previous column), mid,
// wmin}, all in index (BRTI) terms. walls: Map `${venue}|${side}|${venue price}` -> tracked level;
// ended: filled walls still in range. basis: per venue, the last 20 (venue mid − BRTI) readings.
export const newGrid = () => ({ cols: [], pending: new Map(), flow: [0, 0], walls: new Map(), ended: [], basis: {}, shift: {} });

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0; };
const pctl = (s, q) => s[Math.min(s.length - 1, Math.floor(q * s.length))]; // s sorted

// Basis (plan §2.5): the capture's median |venue mid − BRTI| was $5.2 on Coinbase (mid above BRTI) and $3.9 on Kraken
// (below), over the $2.5 limit, and the venues sat $7 apart, so every level is shifted by its venue's basis and the grid
// is in index terms like the BTC line and the price to beat. The basis is the median of the last 20 columns (60 s):
// second to second it swings ± $6 (BRTI trails the venues by about 1 s), which would smear walls across rows.
const BASIS_N = 20;

// books: {coinbase, kraken} of the venues that are in sync (others left out); brti: the index price at t (null: reuse
// the last basis). -> the new column, or null with no usable book
export function addColumn(grid, t, books, brti = null) {
  if (!Number.isFinite(brti)) brti = null; // one NaN would sit in the basis median for 20 columns
  const venues = [];
  for (const [venue, b] of Object.entries(books)) {
    if (!b?.ok) continue;
    const [bb, aa] = bestOf(b);
    if (!(bb < aa) || !Number.isFinite(bb + aa)) continue;
    const xs = (grid.basis[venue] ??= []);
    if (brti != null) { xs.push((bb + aa) / 2 - brti); if (xs.length > BASIS_N) xs.shift(); }
    grid.shift[venue] = median(xs);
    venues.push([venue, b, (bb + aa) / 2 - grid.shift[venue]]);
  }
  if (!venues.length) return null;
  const mid = brti ?? venues.reduce((x, v) => x + v[2], 0) / venues.length, b0 = Math.floor(mid / ROW) - SPAN, n = 2 * SPAN + 1;
  const col = { t, b0, bid: new Float64Array(n), ask: new Float64Array(n), tr: grid.pending, flow: grid.flow, mid, wmin: WALL_FLOOR };
  grid.pending = new Map(); grid.flow = [0, 0];
  for (const [venue, b] of venues) {
    const sh = grid.shift[venue];
    for (const side of ['bid', 'ask']) {
      const out = col[side];
      for (const [p, q] of b[side === 'bid' ? 'bids' : 'asks']) {
        const i = Math.floor((p - sh) / ROW) - b0;
        if (i >= 0 && i < n) out[i] += p * q;
      }
    }
  }
  // W_min = max(floor, WALL_X × median non-zero row within ± $100 of the mid), rows = both venues, bids + asks
  const near = [];
  for (let i = SPAN - 20; i <= SPAN + 20; i++) { const v = col.bid[i] + col.ask[i]; if (v > 0) near.push(v); }
  col.wmin = Math.max(WALL_FLOOR, WALL_X * median(near));
  trackWalls(grid, col, venues);
  grid.cols.push(col);
  if (grid.cols.length > KEEP) grid.cols.splice(0, grid.cols.length - KEEP);
  const oldest = grid.cols[0].t;
  grid.ended = grid.ended.filter((w) => w.b >= oldest);
  return col;
}

// A level of ≥ W_min seen in 5 columns in a row shows as a wall; it keeps waiting while ≥ 50% of its peak. When it
// drops below that it ends: kept (drawn up to its last column) if trades at its price took ≥ half of what it lost,
// else taken as cancelled and dropped (plan §1: cancelled walls are not drawn). x = its price in index terms.
function trackWalls(grid, col, venues) {
  const lo = col.b0 * ROW, hi = (col.b0 + 2 * SPAN + 1) * ROW;
  for (const [venue, b] of venues) {
    const sh = grid.shift[venue];
    // not seen for over 9 s (feeds closed or this book out of sync): start over, so no bar spans time nobody watched
    for (const [k, w] of grid.walls) if (w.venue === venue && col.t - w.last > 3 * COL) grid.walls.delete(k);
    for (const side of ['bid', 'ask']) {
      for (const [p, q] of b[side === 'bid' ? 'bids' : 'asks']) {
        const usd = p * q;
        if (usd < col.wmin || p - sh < lo || p - sh >= hi) continue;
        const k = `${venue}|${side}|${p}`;
        if (!grid.walls.has(k)) grid.walls.set(k, { venue, side, p, x: p - sh, a: col.t, last: col.t, n: 0, usd, peak: usd, filled: 0 });
      }
    }
    for (const [k, w] of grid.walls) {
      if (w.venue !== venue) continue;
      const usd = w.p * sizeAt(b, w.side, w.p), shown = w.n >= WALL_N;
      if (shown ? usd >= WALL_HOLD * w.peak : usd >= col.wmin) {
        w.n++; w.usd = usd; w.peak = Math.max(w.peak, usd); w.last = col.t; w.x = w.p - sh;
        continue;
      }
      grid.walls.delete(k);
      if (shown && w.filled >= 0.5 * (w.peak - usd)) grid.ended.push({ venue: w.venue, side: w.side, x: w.x, a: w.a, b: w.last, usd: w.peak });
    }
  }
}

// One exchange trade at venue price p. side = the resting (maker) side it hit: Coinbase match side, or the opposite of
// Kraken's taker side. Its row is in index terms, by the venue's basis at the last column.
export function addTrade(grid, venue, side, p, size) {
  const usd = p * size, k = Math.floor((p - (grid.shift[venue] ?? 0)) / ROW);
  grid.pending.set(k, (grid.pending.get(k) ?? 0) + usd);
  grid.flow[side === 'ask' ? 0 : 1] += usd; // a trade that hits the asks is a buyer paying the asking price
  const w = grid.walls.get(`${venue}|${side}|${p}`);
  if (w) w.filled += usd;
}

// Buying vs selling over the last `secs` seconds (the Reading's third line; main.js finishOf picks secs): { buy, sell } usd bought from the asks and
// sold into the bids, and secs, the span covered by the newest unbroken run of columns (shorter just after the feeds
// open). null when the newest column is over 9 s old (the feeds are down).
export function flowOf(grid, now, secs) {
  const cols = grid.cols;
  if (!cols.length || now - cols.at(-1).t >= 3 * COL) return null;
  let k = cols.length - 1;
  while (k > 0 && cols[k].t - cols[k - 1].t <= 3 * COL && cols[k - 1].t >= now - secs) k--;
  let buy = grid.flow[0], sell = grid.flow[1];
  for (let i = k + 1; i < cols.length; i++) { buy += cols[i].flow[0]; sell += cols[i].flow[1]; }
  return { buy, sell, secs: now - cols[k].t };
}

// -> the plan §3.5 `book` object for one window. base: row 0's bucket, fixed per slug by the caller (from this function's
// first result: ptb, or BTC before it exists, minus $400). from: columns the port already has (then cols is null and add
// holds the rest, starting one earlier: that column may have been sent as null before its books arrived). vis: [lo, hi]
// prices the deck shows, for the heat scale (default: the mids in view and ptb ± $50).
export function bookView(grid, { start, now, ptb = null, btc = null, base = null, from = null, vis = null }) {
  const t0 = start - LEAD, cols = grid.cols, last = cols.at(-1);
  base ??= Math.floor((ptb ?? btc ?? last?.mid ?? 0) / ROW) - BAND_ROWS / 2;
  const byT = new Map(cols.map((c) => [c.t, c]));
  const rowsOf = (c, f) => Array.from({ length: BAND_ROWS }, (_, r) => { const i = base + r - c.b0; return i >= 0 && i < c.bid.length ? f(i) : 0; });
  const n = now >= t0 ? Math.floor((now - t0) / COL) + 1 : 0, all = [], resend = Math.max(0, Math.min(from, n) - 1);
  for (let i = 0; i < n; i++) {
    const c = byT.get(t0 + i * COL);
    all.push(c ? rowsOf(c, (j) => Math.round(c.bid[j] + c.ask[j])) : null);
  }
  const live = last && now - last.t < 3 * COL ? last : null;

  // heat scale: a = P20 of the non-zero cells in view, b = max(W_min, P98). On the capture (BTC 5m view, default vis)
  // a ran $167–268K and b $1.38–1.77M, P98 always above W_min. Over all ± $800 rows the P20 was ~$1K (far rows hold
  // mostly Coinbase dust), so the scale is taken over the rows the deck shows.
  if (!vis) {
    const xs = [...cols.filter((c) => c.t >= t0 && c.t <= now).map((c) => c.mid), ...(ptb != null ? [ptb] : [])];
    vis = xs.length ? [Math.min(...xs) - 50, Math.max(...xs) + 50] : [base * ROW, (base + BAND_ROWS) * ROW];
  }
  const r0 = Math.floor(vis[0] / ROW) - base, r1 = Math.floor(vis[1] / ROW) - base, vals = [];
  for (const c of all) if (c) for (let r = Math.max(0, r0); r <= Math.min(BAND_ROWS - 1, r1); r++) if (c[r] > 0) vals.push(c[r]);
  vals.sort((x, y) => x - y);
  const wmin = last?.wmin ?? WALL_FLOOR;
  const scale = vals.length ? { a: Math.round(pctl(vals, 0.2)), b: Math.round(Math.max(wmin, pctl(vals, 0.98))) } : null;

  // TRADED since the window start, or since the newest unbroken run of columns began (feeds opened late or dropped)
  let k = cols.length - 1;
  while (k > 0 && cols[k].t - cols[k - 1].t <= 3 * COL) k--;
  const since = Math.max(start, cols[k]?.t ?? now), traded = new Array(BAND_ROWS).fill(0);
  let total = 0;
  for (const tr of [...cols.filter((c) => c.t > since).map((c) => c.tr), grid.pending]) {
    for (const [b, usd] of tr) { total += usd; if (b >= base && b < base + BAND_ROWS) traded[b - base] += usd; }
  }

  // walls in the band: still waiting (b = now; seen in the last 9 s) and filled ones still on screen; same side + same
  // $5 row merge
  const ws = [
    ...[...grid.walls.values()].filter((w) => w.n >= WALL_N && now - w.last < 3 * COL).map((w) => ({ ...w, b: now, live: true })),
    ...grid.ended.filter((w) => w.b >= t0),
  ];
  const merged = new Map();
  for (const w of ws) {
    const row = Math.floor(w.x / ROW);
    if (row < base || row >= base + BAND_ROWS) continue;
    const key = `${w.side}|${row}|${!!w.live}`, m = merged.get(key);
    if (!m) { merged.set(key, { p: w.x, usd: w.usd, a: w.a, b: w.b, side: w.side, venue: w.venue, top: w.usd }); continue; }
    if (w.usd > m.top) { m.p = w.x; m.top = w.usd; }
    m.usd += w.usd; m.a = Math.min(m.a, w.a); m.b = Math.max(m.b, w.b);
    if (m.venue !== w.venue) m.venue = 'both';
  }

  return {
    col: COL, row: ROW, lead: LEAD, t0, base,
    cols: from == null ? all : null,
    add: from == null ? null : { from: resend, cols: all.slice(resend) },
    now: live && { bid: rowsOf(live, (j) => Math.round(live.bid[j])), ask: rowsOf(live, (j) => Math.round(live.ask[j])) },
    walls: [...merged.values()].map(({ top, ...w }) => ({ ...w, p: Math.round(w.p * 100) / 100, usd: Math.round(w.usd) })),
    traded: traded.map(Math.round), tradedTotal: Math.round(total), tradedSince: since,
    scale,
  };
}

// ---------- Polymarket big trades (plan §2.6) ----------
export const BIG_MIN = 50, BIG_MARK = 200, BIG_KEEP = 40;
const INTENT = {
  ORDER_INTENT_BUY_LONG: ['up', true], ORDER_INTENT_SELL_LONG: ['up', false],
  ORDER_INTENT_BUY_SHORT: ['down', true], ORDER_INTENT_SELL_SHORT: ['down', false],
};
const MERGE_MS = 60e3; // fills of one taker order arrive together; older merge keys are forgotten

// Per slug: prints merged by intent and tradeTime ms, the $50+ rows newest first (all of them, for the Big bets line;
// the deck lists the newest 40). add(trade) takes the `trade` object of a TRADE message and returns its slug when that
// slug's list changed, else null. retain(slugs) forgets the rest (the window roll clears a slug).
export function createBigTrades() {
  const per = new Map();
  const slot = (slug) => { let s = per.get(slug); if (!s) per.set(slug, (s = { ids: new Set(), groups: new Map(), rows: [] })); return s; };
  return {
    add(tr) {
      const slug = tr?.marketSlug, how = INTENT[tr?.taker?.intent], ms = Date.parse(tr?.tradeTime);
      const qty = Number(tr?.quantity?.value ?? tr?.quantity), up = Number(tr?.price?.value ?? tr?.price);
      if (!slug || !how || !Number.isFinite(ms) || !(qty > 0) || !(up >= 0 && up <= 1)) return null;
      const s = slot(slug);
      if (tr.id != null) { if (s.ids.has(tr.id)) return null; s.ids.add(tr.id); }
      const [share, buy] = how, px = share === 'up' ? up : 1 - up, key = `${tr.taker.intent}|${ms}`; // prices are in Up terms
      let g = s.groups.get(key);
      if (!g) s.groups.set(key, (g = { ms, share, buy, qty: 0, usd: 0, fills: 0 }));
      g.qty += qty; g.usd += qty * px; g.fills++;
      for (const [k, x] of s.groups) if (x.ms < ms - MERGE_MS) s.groups.delete(k); else break;
      if (g.usd < BIG_MIN) return null;
      if (!s.rows.includes(g)) {
        const i = s.rows.findIndex((x) => x.ms < ms);
        s.rows.splice(i < 0 ? s.rows.length : i, 0, g);
      }
      return slug;
    },
    // -> [{t, share, buy, px, usd, qty, fills, mark}] newest first; px is the share's own price
    list(slug) {
      return (per.get(slug)?.rows ?? []).slice(0, BIG_KEEP).map((g) => ({
        t: g.ms / 1000, share: g.share, buy: g.buy, px: Math.round((g.usd / g.qty) * 1e4) / 1e4,
        usd: Math.round(g.usd * 100) / 100, qty: Math.round(g.qty * 100) / 100, fills: g.fills, mark: g.usd >= BIG_MARK,
      }));
    },
    // the buys as bets (history.js betInputs): a sale mostly closes a position rather than taking a view
    bets(slug) {
      return (per.get(slug)?.rows ?? []).filter((g) => g.buy).map((g) => ({ t: g.ms / 1000, up: g.share === 'up' ? 1 : -1, q: g.usd / g.qty, usd: g.usd }));
    },
    retain(slugs) { for (const k of per.keys()) if (!slugs.includes(k)) per.delete(k); },
  };
}
