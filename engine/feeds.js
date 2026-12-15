// Public gateway I/O (no auth). Every request goes through gatewayGet, which applies the 429 rule (spec G8):
// pause all gateway calls for max(Retry-After, 60 s); a third 429 within an hour stops them until Resume or the next boot.
export const GATEWAY = 'https://gateway.polymarket.us';
const HOUR = 3600e3;

// gw = model.gateway {pausedUntil, hits, stopped, dates}. dates keeps the last 30 {date, at} for clockOffsetOf.
// -> {status, json, date, at} (at = receipt ms), or null when paused, stopped or the network failed.
export async function gatewayGet(gw, path) {
  if (gw.stopped || Date.now() < gw.pausedUntil) return null;
  let r;
  try { r = await fetch(GATEWAY + path, { cache: 'no-store' }); } catch { return null; }
  const at = Date.now(), date = r.headers.get('date');
  if (date) { (gw.dates ||= []).push({ date, at }); if (gw.dates.length > 30) gw.dates.shift(); }
  if (r.status === 429) {
    const retry = Number(r.headers.get('retry-after'));
    gw.pausedUntil = at + Math.max(Number.isFinite(retry) ? retry : 0, 60) * 1000;
    gw.hits = [...gw.hits.filter((t) => at - t < HOUR), at];
    if (gw.hits.length >= 3) gw.stopped = true;
    return { status: 429, json: null, date, at };
  }
  let json = null;
  try { const text = await r.text(); json = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, json, date, at };
}

// asset-prices/history -> {[asset]: [{timestamp, px}]} oldest first, printed candles only (tickCount > 0)
export function parseCandles(json) {
  const out = {};
  for (const s of json?.series || []) {
    const asset = String(s.asset?.symbol ?? '').toLowerCase().replace(/^crypto:/, '');
    out[asset] = (s.candles || []).filter((c) => Number(c.tickCount) > 0)
      .map((c) => ({ timestamp: Number(c.timestamp), px: Number(c.close) }))
      .filter((c) => Number.isFinite(c.timestamp) && c.px > 0)
      .sort((a, b) => a.timestamp - b.timestamp);
  }
  return out;
}

// 1-minute public odds. A point labelled t is the price at t + 60, so t is shifted here. -> [{t: sec, upAsk, downAsk}]
export async function fetchOdds(gw, slug, fromSec, toSec) {
  const r = await gatewayGet(gw, `/v1/price-history?symbol=${encodeURIComponent(slug)}&timestamp.startTimestamp=${fromSec}&timestamp.endTimestamp=${toSec}&fidelity=1`);
  return ((r?.status === 200 && r.json?.history) || [])
    .map((p) => ({ t: Number(p.timestamp) + 60, upAsk: Number(p.longPrice), downAsk: Number(p.shortPrice) }))
    .filter((p) => Number.isFinite(p.t) && p.upAsk >= 0 && p.downAsk >= 0);
}

// Official result: 1 = Up won, 0 = Down won, null = not settled yet. Reads the market record rather than
// /v1/markets/{slug}/settlement: that one answers 404 for minutes after every close, and each 404 is a console error.
// Matched /settlement on every window checked (2026-12-12): resolved markets price the long (Up) side at 1 or 0.
export async function fetchSettlement(gw, slug) {
  const r = await gatewayGet(gw, `/v1/market/slug/${encodeURIComponent(slug)}`);
  const m = r?.status === 200 ? r.json?.market : null;
  if (m?.status !== 'MARKET_STATUS_RESOLVED') return null;
  const v = Number(m.marketSides?.find((s) => s.long)?.price);
  return v === 0 || v === 1 ? v : null;
}

// Median of (server Date + 500 - receipt) over [{date, at}]; the header has 1 s resolution, so +500 centers it. -> ms
export function clockOffsetOf(samples) {
  const xs = (samples || []).map((s) => Date.parse(s.date) + 500 - s.at).filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return 0;
  const m = xs.length >> 1;
  return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
}
