// Journal math: turns /v1/portfolio/activities into fills, settlements and one "bet" per market.
// Pure functions, tested against the real account history in tests/lib.test.mjs.
import { parseMarket } from './markets.js';

const val = (x) => Number(x?.value ?? x ?? 0);

// activities (newest first or any order) -> { fills, resolutions, cash }
// cash: deposits, withdrawals, bonuses and rebates, {id, ts, type, amount} with amount signed. Counted from createTime:
// the saved history only stays at or above $0 that way (it reaches −$17.41 counted from updateTime, 2026-12-16).
// A card deposit counts its net_amount (the 2% fee is taken first). Rejected ones never reached the balance.
export function normalizeActivities(activities) {
  const fills = [], resolutions = [], cash = [];
  for (const a of activities || []) {
    const c = a.accountBalanceChange;
    if (c) {
      const v = Number(c.metadata?.net_amount ?? c.amount?.value);
      // the docs leave the sign of a withdrawal's amount open, so it is taken out whichever way it comes
      if (c.status !== 'ACCOUNT_BALANCE_CHANGE_STATUS_REJECTED' && Number.isFinite(v)) {
        cash.push({ id: c.transactionId, ts: Date.parse(c.createTime), type: a.type, amount: a.type === 'ACTIVITY_TYPE_ACCOUNT_WITHDRAWAL' ? -Math.abs(v) : v });
      }
      continue;
    }
    // only crypto Up/Down windows; other markets on the account (e.g. esports) are not this tool's bets
    if (!parseMarket(a.trade?.marketSlug ?? a.positionResolution?.marketSlug)) continue;
    if (a.trade) {
      // your side: trade.isAggressor names it; both sides can be unmasked (a resting sell read as the taker's buy, 2026-12-15)
      const t = a.trade, x = typeof t.isAggressor === 'boolean' ? [t.isAggressor ? t.aggressorExecution : t.passiveExecution] : [t.aggressorExecution, t.passiveExecution];
      const e = x.find((y) => y?.order?.action && y.order.action !== 'ORDER_ACTION_UNSPECIFIED');
      if (!e) continue;
      fills.push({
        id: a.trade.id, slug: a.trade.marketSlug, ts: Date.parse(e.transactTime), intent: e.order.intent,
        px: val(e.lastPx), qty: Number(e.lastShares), fee: val(e.commissionNotionalCollected), taker: e.aggressor ? 1 : 0,
      });
    } else if (a.positionResolution) {
      const r = a.positionResolution, realized = Number(r.afterPosition?.realized?.value);
      resolutions.push({ slug: r.marketSlug, upWon: r.side === 'POSITION_RESOLUTION_SIDE_LONG' ? 1 : 0, ts: Date.parse(r.updateTime), realized: Number.isFinite(realized) ? realized : null });
    }
  }
  return { fills, resolutions, cash };
}

// fills + settlements -> one bet per market, newest first.
// upWonOf(slug) may supply results for markets Polymarket has not sent a settlement for (e.g. computed from the index).
export function buildBets(fills, resolutions, upWonOf = () => null) {
  const res = new Map(resolutions.map((r) => [r.slug, r]));
  const bets = new Map();
  for (const f of [...fills].sort((a, b) => a.ts - b.ts)) {
    const up = /LONG/.test(f.intent), buy = /BUY/.test(f.intent), p = up ? f.px : 1 - f.px; // px is quoted in Up terms
    let b = bets.get(f.slug);
    if (!b) bets.set(f.slug, (b = { slug: f.slug, t0: f.ts, tLast: f.ts, side: up ? 'Up' : 'Down', cash: 0, fees: 0, long: 0, short: 0, cost: 0, qty: 0, soldQty: 0, soldValue: 0, takerFills: 0, fills: [] }));
    b.cash += (buy ? -1 : 1) * f.qty * p; b.fees += f.fee; b[up ? 'long' : 'short'] += (buy ? 1 : -1) * f.qty;
    if (buy && (up ? 'Up' : 'Down') === b.side) { b.cost += f.qty * p; b.qty += f.qty; }
    if (!buy) { b.soldQty += f.qty; b.soldValue += f.qty * p; }
    b.takerFills += f.taker; b.tLast = f.ts;
    b.fills.push({ ts: f.ts, side: up ? 'Up' : 'Down', action: buy ? 'buy' : 'sell', price: p, qty: f.qty, fee: f.fee, taker: !!f.taker });
  }
  const out = [];
  for (const b of bets.values()) {
    const r = res.get(b.slug), upWon = r?.upWon ?? upWonOf(b.slug) ?? null;
    const flat = Math.abs(b.long - b.short) < 0.01; // one net position per market: equal Up and Down is flat
    const gross = flat ? b.cash : upWon == null ? null : b.cash + b.long * upWon + b.short * (1 - upWon);
    out.push({
      slug: b.slug, market: parseMarket(b.slug), t0: b.t0, tLast: b.tLast, side: b.side, qty: b.qty, cost: b.cost,
      entry: b.qty ? b.cost / b.qty : null, exitPx: b.soldQty ? b.soldValue / b.soldQty : null,
      exit: flat ? 'sold' : b.soldQty ? 'part sold' : 'held', status: gross == null ? 'open' : flat ? 'closed' : 'settled',
      sideWon: upWon == null ? null : (b.side === 'Up') === (upWon === 1),
      fees: b.fees, gross, pnl: gross == null ? null : gross - b.fees, takerShare: b.fills.length ? b.takerFills / b.fills.length : 0,
      realized: r?.realized ?? null, fills: b.fills,
    });
  }
  return out.sort((a, b) => b.t0 - a.t0);
}

// Self-check: our P&L before fees must equal Polymarket's own realized figure for every settled market.
export function checkAgainstPolymarket(bets) {
  const withFigure = bets.filter((b) => b.realized != null && b.gross != null);
  return { n: withFigure.length, bad: withFigure.filter((b) => Math.abs(b.gross - b.realized) > 0.01).map((b) => b.slug) };
}

// Price paid bucket x share of the window left at the first fill.
export function setupOf(bet) {
  if (!bet.market || bet.entry == null) return { price: 'other', timing: 'other', key: 'other' };
  const price = bet.entry <= 0.35 + 1e-9 ? 'cheap' : bet.entry >= 0.65 - 1e-9 ? 'favorite' : 'coinflip'; // cost/qty can land a hair off 35¢
  const L = bet.market.end - bet.market.start, left = bet.market.end - bet.t0 / 1000;
  const timing = left > (2 * L) / 3 ? 'early' : left < L / 3 ? 'late' : 'middle';
  return { price, timing, key: `${price}-${timing}` };
}
