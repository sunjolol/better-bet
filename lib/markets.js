// Market names and windows. Page URL /event/btc-updown-5m-2026-12-12-2210z <-> API slug cpc-btc-updown-5m-2026-12-12-2210z.
export const ASSETS = ['btc', 'eth', 'sol', 'xrp'];
export const HORIZONS = ['5m', '15m', '1h'];
export const LEN = { '5m': 300, '15m': 900, '1h': 3600 };
const prefix = (a) => (a === 'btc' ? 'cpc-btc' : `cpc${a}-${a}`);
const stamp = (s) => new Date(s * 1000).toISOString().slice(0, 16).replace('T', '-').replace(':', '').toLowerCase() + 'z';
const RE = /(btc|eth|sol|xrp)-updown-(5m|15m|1h)-(\d{4})-(\d\d)-(\d\d)-(\d\d)(\d\d)z$/;

export const slugOf = (asset, horizon, start) => `${prefix(asset)}-updown-${horizon}-${stamp(start)}`;
export const pageSlugOf = (asset, horizon, start) => `${asset}-updown-${horizon}-${stamp(start)}`;
export const windowStart = (horizon, t) => Math.floor(t / LEN[horizon]) * LEN[horizon];

// Parses an API slug, a page slug or a full page URL. Returns null for anything that is not a crypto up/down window.
export function parseMarket(s) {
  const m = String(s || '').split(/[?#]/)[0].match(RE);
  if (!m) return null;
  const [, asset, horizon, y, mo, d, h, mi] = m;
  const start = Date.UTC(+y, +mo - 1, +d, +h, +mi) / 1000;
  return { asset, horizon, start, end: start + LEN[horizon], slug: slugOf(asset, horizon, start), pageSlug: pageSlugOf(asset, horizon, start) };
}
