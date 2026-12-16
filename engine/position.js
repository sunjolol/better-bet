// Open-position values (spec G10): sell-now after fees, payoffs, break-even exit, resting exit, target. Pure functions.
// Books are { bids, offers } in Up terms, best first; bet.fills come from lib/journal buildBets.
import { fee, touchChance } from '../lib/math.js';
import { DEFAULT_SETTINGS } from '../lib/settings.js';

const EPS = 1e-9;
const inv = (px) => (px == null ? null : Math.round((1 - px) * 1e6) / 1e6); // Up price -> Down price without float noise
const cent = (x) => Math.round(x * 100) / 100;
const sideOf = (s) => String(s).toLowerCase();

export function holdings(bet) {
  const h = { up: 0, down: 0, cash: 0 };
  for (const f of bet.fills) {
    const sign = f.action === 'buy' ? 1 : -1;
    h[sideOf(f.side)] += sign * f.qty;
    h.cash -= sign * f.qty * f.price;
  }
  return h;
}

// Bids you can sell `side` into, best first: Up bids for Up; Up offers seen from the Down side for Down.
export function levelsFor(book, side) {
  if (!book) return [];
  return side === 'up' ? book.bids.map(({ px, qty }) => ({ px, qty })) : book.offers.map(({ px, qty }) => ({ px: inv(px), qty }));
}

// Walks the levels best first; whatever depth cannot absorb is valued at 0 and flagged partial.
export function sellNow(levels, qty, theta) {
  let left = qty, proceeds = 0, paid = 0;
  for (const l of levels) {
    if (left <= EPS) break;
    const take = Math.min(left, l.qty);
    proceeds += take * l.px;
    paid += take * fee(l.px, theta);
    left -= take;
  }
  const qtyFilled = qty - Math.max(0, left);
  return { proceeds, fee: paid, avgPx: qtyFilled > EPS ? proceeds / qtyFilled : null, qtyFilled, partial: left > EPS };
}

// Exit price X with X − Θ·X·(1−X) = c (c = cost per contract still to recover).
export function exitBreakEven(c, theta) {
  if (c <= 0) return 0;
  if (c >= 1) return null;
  if (!theta) return c;
  return (-(1 - theta) + Math.sqrt((1 - theta) ** 2 + 4 * theta * c)) / (2 * theta);
}

const quoteOf = (book, side) => {
  const b0 = book?.bids?.[0]?.px ?? null, o0 = book?.offers?.[0]?.px ?? null;
  return side === 'up' ? { ask: o0, bid: b0 } : { ask: inv(b0), bid: inv(o0) };
};

// Resting sell price: one cent inside the ask when the spread allows, else at the ask.
export function restExit(book, side) {
  const { ask, bid } = quoteOf(book, side);
  if (ask == null || bid == null) return null;
  return ask - bid >= 0.02 - EPS ? cent(ask - 0.01) : ask;
}

// Where the sell target starts, from the user's rule (settings.target): { px, note } or null for 'none'. paid: money put
// in, fees included; cash, fees, qty as positionOf has them. A sale at X nets cash + qtyÂ·(X âˆ’ fee(X)) âˆ’ fees, so the goal
// (a multiple of paid, or a profit a share) sets X âˆ’ fee(X), solved by exitBreakEven and rounded up to a whole cent so the
// goal is met. Prices stop at 99Â¢: a goal past that starts the target at 99Â¢ and says why.
export function startTarget(rule, { paid, cash, fees, qty }, theta) {
  const r = rule ?? DEFAULT_SETTINGS.target;
  if (r.mode === 'none') return null;
  if (r.mode === 'price') return { px: r.price / 100, note: null };
  const goal = r.mode === 'profit' ? (r.profit / 100) * qty : (r.multiple - 1) * paid, need = (goal - cash + fees) / qty;
  const x = exitBreakEven(need, theta), px = x == null ? null : Math.max(0.01, Math.ceil(x * 100 - 1e-9) / 100);
  if (px != null && px <= 0.99) return { px, note: null };
  const what = r.mode === 'profit' ? `A ${r.profit}Â¢ profit a share` : `${r.multiple}Ã— your money`;
  return { px: 0.99, note: `${what} needs more than a share can sell for, so the target starts at 99Â¢, the highest price.` };
}

// bookLive: feeds.book is live or stale (sell-now and rest need a usable book). targetPx: the user's target, if set.
// targetRule: settings.target, where the target starts until the user moves it (targetPx).
export function positionOf(bet, book, theta, { bookLive = false, targetPx = null, targetRule = null } = {}) {
  if (!bet) return null;
  // Polymarket US keeps one net position per market (buying Down while long Up sells Up), so only the net counts;
  // a matched Up+Down pair always pays $1, which is why it goes into cash
  const h = holdings(bet), net = h.up - h.down, cash = h.cash + Math.min(h.up, h.down);
  if (Math.abs(net) <= EPS) return null;
  const side = net > 0 ? 'up' : 'down', qty = Math.abs(net);
  const buys = bet.fills.filter((f) => f.action === 'buy');
  const mainBuys = buys.filter((f) => sideOf(f.side) === side);
  const bought = mainBuys.reduce((s, f) => s + f.qty, 0);
  const avgEntry = bought ? mainBuys.reduce((s, f) => s + f.qty * f.price, 0) / bought : bet.entry;
  const paid = buys.reduce((s, f) => s + f.qty * f.price + f.fee, 0);
  const { ask, bid } = quoteOf(book, side);
  const mainLevels = levelsFor(book, side);

  let sell = null, rest = null;
  if (bookLive && mainLevels.length) {
    const a = sellNow(mainLevels, qty, theta);
    sell = { net: cash + a.proceeds - a.fee - bet.fees, avgPx: a.avgPx, fee: a.fee, qtyFilled: a.qtyFilled, partial: a.partial };
    const px = restExit(book, side);
    rest = px == null ? null : { px, net: cash + qty * px - bet.fees };
  }
  const ifUp = h.cash + h.up - bet.fees, ifDown = h.cash + h.down - bet.fees;
  const ifWin = side === 'up' ? ifUp : ifDown, ifLose = side === 'up' ? ifDown : ifUp;
  const mid = ask != null && bid != null ? (ask + bid) / 2 : ask ?? bid; // one side quoted: the price that exists, as Polymarket shows
  const be = exitBreakEven((bet.fees - cash) / qty, theta);
  const start = targetPx == null ? startTarget(targetRule, { paid, cash, fees: bet.fees, qty }, theta) : null, tpx = targetPx ?? start?.px ?? null;
  return {
    side, qty, avgEntry, paid, sellNow: sell,
    tone: !sell ? 'zero' : sell.net >= 0.05 - EPS ? 'gain' : sell.net <= -0.05 + EPS ? 'loss' : 'zero',
    rest, ifWin, ifLose, winOdds: mid, holdValue: mid == null ? null : mid * ifWin + (1 - mid) * ifLose, // what holding is worth at the mid
    exitBE: be == null ? null : Math.ceil(be * 100 - 1e-9) / 100, bid, ask,
    target: tpx == null ? { px: null, net: null, restNet: null, touch: null, hit: false, note: null } : {
      px: tpx, net: cash + qty * (tpx - fee(tpx, theta)) - bet.fees, restNet: cash + qty * tpx - bet.fees,
      touch: bid == null ? null : touchChance(bid, tpx), hit: bid != null && bid >= tpx - EPS, // from the bid: the price you would sell at
      note: start?.note ?? null,
    },
  };
}
