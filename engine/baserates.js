// Historical hold result for buying at the ask (data/base-rates.json, BTC only; spec G10). Pure functions.
const MIN_N = 100;
const Z90 = 1.645;
const bucketOf = (ask) => (Math.floor(ask * 20 + 1e-9) * 5) / 100; // 5¢ bucket as an exact 2 dp number
const same = (a, b) => Math.abs(a - b) < 1e-9;
// 90% range of ev from a Wilson interval on the win rate: the normal one is far too narrow when a cell has only a
// handful of losses (95¢ cells: 3 losers in 293 read as a sure profit)
// fewer than 10 wins or 10 losses: too few to call a price good or bad, whatever the range says
const fewOf = (win, n) => Math.min(win, 1 - win) * n < 10;
const band = (ev, win, n) => {
  const z2 = Z90 * Z90, d = 1 + z2 / n, c = (win + z2 / (2 * n)) / d, h = (Z90 * Math.sqrt((win * (1 - win)) / n + z2 / (4 * n * n))) / d;
  return { lo: ev + (c - h - win), hi: ev + (c + h - win) };
};

// n-weighted ev and win over cells; n_eff = the largest single cell (pooled cells share windows, so never the sum).
function pool(cells) {
  if (!cells.length) return null;
  const total = cells.reduce((s, c) => s + c.n, 0);
  const ev = cells.reduce((s, c) => s + c.n * c.evHold, 0) / total, win = cells.reduce((s, c) => s + c.n * c.win, 0) / total;
  return { ev, win, n: Math.max(...cells.map((c) => c.n)) };
}

export function lookup(rates, asset, horizon, secsLeft, ask) {
  if (asset !== 'btc' || !rates || ask == null || secsLeft == null) return null;
  const askLo = bucketOf(ask), minLeft = Math.max(1, Math.floor(secsLeft / 60));
  const cellsAt = (h) => (rates[h]?.cells ?? []).filter((c) => same(c.askLo, askLo));
  const exact = cellsAt(horizon).find((c) => c.minLeft === minLeft);
  let hit = exact && exact.n >= MIN_N ? { ev: exact.evHold, win: exact.win, n: exact.n, scope: 'cell' } : null;
  if (!hit) { const p = pool(cellsAt(horizon)); if (p && p.n >= MIN_N) hit = { ...p, scope: 'price' }; }
  if (!hit) { const p = pool(cellsAt('15m')); if (p && p.n >= MIN_N) hit = { ...p, scope: 'btc15m' }; }
  return hit && { ev: hit.ev, win: hit.win, n: hit.n, ...band(hit.ev, hit.win, hit.n), few: fewOf(hit.win, hit.n), scope: hit.scope };
}

// Market lab grid: rows = minutes left (descending), cols = 5¢ ask buckets 0–95¢.
export function grid(rates, horizon) {
  const cells = rates?.[horizon]?.cells ?? [];
  const rows = [...new Set(cells.map((c) => c.minLeft))].sort((a, b) => b - a);
  const cols = Array.from({ length: 20 }, (_, i) => i * 5 / 100);
  const cell = (minLeft, askLo) => {
    const c = cells.find((x) => x.minLeft === minLeft && same(x.askLo, askLo));
    return c ? { n: c.n, win: c.win, ev: c.evHold, ...band(c.evHold, c.win, c.n), few: fewOf(c.win, c.n), touchFloor: c.touchFloor } : null;
  };
  return { rows, cols, cell };
}
