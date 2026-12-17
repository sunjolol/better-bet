// Whales: the four kinds of whale move on polymarket.com that made money to copy at Polymarket US prices
// (research/whale_copy.mjs, 60 days to 2026-12-12: each copy bought at the US ask 30 to 90 s after the bet, plus the fee,
// and held to the close; all four made money on both window lengths, results in research/results_whale_copy.txt).
// Every threshold here is the tested rule's own; changing one means testing it again there.
import '../ui/format.js';
import { FEED_USD, TOP_STAKE, TOP_RETURN } from './aids.js';
import { fee } from '../lib/math.js';

export const KINDS = ['top', 'favorite', 'agree', 'fade'];
export const KIND_NAME = {
  top: 'Top bettor buys in the second half',
  favorite: 'Big bet on the favorite in the second half',
  agree: 'Five bettors agree in the first half',
  fade: 'Bet against a big bet on the cheaper side',
};
export const KIND_HINT = {
  top: 'A bettor who has made 25% or more on at least $5,000 of bets puts $50 or more on a side in the second half. You buy the same side.',
  favorite: 'Someone puts $2,000 or more on the side priced 50¢ or more in the second half. You buy the same side.',
  agree: 'Five or more bettors put $200 or more each on one side in the first half, at least twice as many as on the other side. You buy that side.',
  fade: 'A bettor with a better-than-average record puts $500 or more on the side priced under 50¢. You buy the other side.',
};
const FAV_USD = 2000, FADE_USD = 500, AGREE_USD = 200, AGREE_N = 5; // the tested rules' sizes and count
// the research bought every copy within 90 s of the whale's bet (its ask at the first minute end 30 s or more after it).
// Buying later still made money on average on 15m windows, though less the later (research/whale_later.mjs: 3.1¢ a share
// as tested, 2.9¢ two minutes later, 1.7¢ at four, 0.8¢ at six), so the card keeps saying buy, near the price seen then;
// the chime, the day's log and the live record still count only signals seen within 90 s, at the price seen then
export const FRESH_S = 90;
// the research bought a copy only when its ask was over 1¢ and under 99¢ (research/whale_copy.mjs trade()), so the
// records hold none outside that: a signal priced there is not shown, chimed or learned. At 99¢ a win pays under 1¢.
export const buyable = (ask) => ask > 0.01 && ask < 0.99;
// signalsOf's signals less those priced outside that, so the next one can lead. priceOf(signal) -> its ask, or null
// when none is known (no sellers): kept, and the card says so
export const buyableOf = (sigs, priceOf) => sigs.filter((s) => { const p = priceOf(s); return p == null || buyable(p); });

// The tested records, per window length: [trades, dollars a share after fees, share of them won, average price paid].
// two: a second kind agreeing with the first (its own trade at the second signal). research/results_whale_copy.txt.
export const BASE = {
  top: { '15m': [536, 0.027, 0.52, 0.47], '5m': [237, 0.022, 0.50, 0.47] },
  favorite: { '15m': [95, 0.076, 0.86, 0.77], '5m': [59, 0.017, 0.76, 0.74] },
  agree: { '15m': [329, 0.006, 0.82, 0.80], '5m': [573, 0.029, 0.78, 0.74] },
  fade: { '15m': [117, 0.084, 0.77, 0.66], '5m': [163, 0.018, 0.66, 0.62] },
  two: { '15m': [78, 0.141, 0.85, 0.69], '5m': [68, 0.063, 0.66, 0.59] },
  // a later signal pointing the other way: buying the first signal's side, and the later one's (research/whale_later.mjs
  // part 2, results_whale_later.txt: windows where both could be bought)
  vsFirst: { '15m': [70, -0.040, 0.53, 0.55], '5m': [57, 0.009, 0.51, 0.48] },
  vsLater: { '15m': [70, 0.013, 0.47, 0.44], '5m': [57, -0.008, 0.49, 0.48] },
};

// A window's bets ({ t, up: 1 | -1, q, usd, wallet }, any order) -> the signals so far, oldest first:
// { kind, t, side: 'up' | 'down', bet, n, other, usd }. who(wallet) -> { S, P, r } (dollars staked and made, the
// skill rating) or null. Every kind, switched on or not: the live records learn them all.
export function signalsOf(bets, { start, end }, who) {
  // sorted oldest first, stable, so bets of the same second keep the feed's order, as the research read them. A market
  // takes bets before it opens and a little after it closes: a signal fires only inside the window, as tested, though
  // the wallets that agree count from their first bet
  const bs = [...bets].sort((a, b) => a.t - b.t), half = (start + end) / 2, out = [], late = (b) => b.t >= half && b.t < end;
  const add = (kind, b, up, extra = {}) => b && out.push({ kind, t: b.t, side: up > 0 ? 'up' : 'down', bet: b, ...extra });
  const top = bs.find((b) => { const w = b.usd >= FEED_USD && late(b) && who(b.wallet); return w && w.S >= TOP_STAKE && w.P >= TOP_RETURN * w.S; });
  add('top', top, top?.up);
  const fav = bs.find((b) => b.usd >= FAV_USD && b.q >= 0.5 && late(b));
  add('favorite', fav, fav?.up);
  const fade = bs.find((b) => b.usd >= FADE_USD && b.q < 0.5 && b.t >= start && b.t < end && who(b.wallet)?.r > 0);
  add('fade', fade, -fade?.up);
  // agree: the bet that makes 5 wallets of $200 or more on one side, at least twice the other side's, in the first half
  const set = { 1: new Map(), [-1]: new Map() };
  for (const b of bs) {
    if (b.usd < AGREE_USD) continue;
    set[b.up].set(b.wallet, (set[b.up].get(b.wallet) ?? 0) + b.usd);
    const n = set[b.up].size, o = set[-b.up].size;
    if (n >= AGREE_N && n >= 2 * o && b.t >= start && b.t < half) { add('agree', b, b.up, { n, other: o, usd: [...set[b.up].values()].reduce((s, v) => s + v, 0) }); break; }
  }
  return out.sort((a, b) => a.t - b.t);
}

// A tested record plus the live one ({ n, sum, won, paid }: copies of signals BetterBet showed, at the ask it showed)
export function recordOf(base, live) {
  const [n0, c0, w0, p0] = base, L = live ?? { n: 0, sum: 0, won: 0, paid: 0 }, n = n0 + L.n;
  return { n, cents: (n0 * c0 + L.sum) / n, won: (n0 * w0 + L.won) / n, paid: (n0 * p0 + L.paid) / n, live: L.n };
}
// one copy's result a share: $1 if its side won, less the ask and the fee
export const copyResult = (ask, won, theta) => (won ? 1 : 0) - ask - fee(ask, theta);

// The panel card's words for one signal: what (the full sentence), short (one of two shown at once), also (agreeing
// with an earlier signal), tip (the kind's rule). who(wallet) as in signalsOf.
export function describe(s, who) {
  const F = globalThis.fmt, S = s.side === 'up' ? 'Up' : 'Down', O = s.side === 'up' ? 'Down' : 'Up', b = s.bet;
  const usd = (v) => F.usd(v, 0), c = (q) => F.cents(q, { dp: 0 });
  const tip = `${KIND_NAME[s.kind]}\n${KIND_HINT[s.kind]}`;
  if (s.kind === 'top') {
    const w = who(b.wallet);
    return { tip, short: `A top bettor bought ${usd(b.usd)} of ${S} at ${c(b.q)}`, also: `A top bettor bought ${S} too.`,
      what: `A top bettor (up ${F.pct(w.P / w.S)} on ${usd(w.S)} of bets) bought ${usd(b.usd)} of ${S} at ${c(b.q)}.` };
  }
  if (s.kind === 'favorite') {
    return { tip, short: `Someone bought ${usd(b.usd)} of ${S} at ${c(b.q)}`, also: `Someone bought ${usd(b.usd)} of ${S} too.`,
      what: `Someone bought ${usd(b.usd)} of ${S}, the favorite, at ${c(b.q)}.` };
  }
  if (s.kind === 'agree') {
    return { tip, short: `${s.n} bettors put ${usd(s.usd)} on ${S}`, also: `${s.n} bettors bet on ${S} too.`,
      what: `${s.n} bettors put ${usd(s.usd)} on ${S}, and ${s.other || 'none'} on ${O}.` };
  }
  // the whale bought the other side, cheap: in the research such bets lost 77% (15m) and 66% (5m) of the time
  return { tip, short: `Bets like ${usd(b.usd)} on ${O} at ${c(b.q)} usually lost`, also: `Bets like the ${usd(b.usd)} on ${O} at ${c(b.q)} usually lost.`,
    what: `Someone bought ${usd(b.usd)} of ${O} at ${c(b.q)}. Bets like that usually lost.` };
}
