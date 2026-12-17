// engine/whales.js: the four whale moves, as research/whale_copy.mjs tested them
import './tz-et.mjs';
import assert from 'node:assert/strict';
import { signalsOf, recordOf, copyResult, describe, buyable, buyableOf, BASE, KINDS } from '../engine/whales.js';

const m = { start: 1000, end: 1900 }; // a 15m window: the second half starts at 1450
const top = { S: 12400, P: 3844, r: 0.4 }, plus = { S: 800, P: -50, r: 0.1 }, minus = { S: 9000, P: -900, r: -0.2 };
const who = (w) => ({ top, plus, minus })[w.split(':')[0]] ?? null;
const bet = (t, up, q, usd, wallet) => ({ t, up, q, usd, wallet });
const kinds = (bs) => signalsOf(bs, m, who).map((s) => [s.kind, s.t, s.side]);

// top bettor: first bet of $50 or more by a wallet up 25% on $5,000 staked, second half only
assert.deepEqual(kinds([bet(1200, 1, 0.6, 340, 'top:a'), bet(1500, 1, 0.61, 40, 'top:a'), bet(1600, -1, 0.4, 340, 'top:a')]), [['top', 1600, 'down']]);
assert.deepEqual(kinds([bet(1500, 1, 0.6, 340, 'minus:a')]), [], 'a wallet down on its stake is no top bettor');
// the favorite: $2,000 or more at 50¢ or more, second half; the price is the whale's for its own side
assert.deepEqual(kinds([bet(1300, 1, 0.7, 2500, 'x'), bet(1460, -1, 0.45, 2500, 'x'), bet(1470, -1, 0.55, 2000, 'x')]), [['favorite', 1470, 'down']]);
// bet against: a $500+ bet under 50¢ by an above-average wallet, any time -> the other side
assert.deepEqual(kinds([bet(1010, 1, 0.22, 600, 'minus:b'), bet(1020, 1, 0.22, 600, 'plus:b')]), [['fade', 1020, 'down']]);
assert.deepEqual(kinds([bet(1020, 1, 0.5, 600, 'plus:b')]), [], 'at 50¢ it is not the cheap side');
// five wallets agree: $200+ each, 5 on one side and at least twice the other's, first half only
const five = [1, 2, 3, 4, 5].map((i) => bet(1000 + i * 10, -1, 0.4, 370, `w${i}`));
assert.deepEqual(kinds([bet(1005, 1, 0.6, 300, 'u1'), bet(1006, 1, 0.6, 300, 'u2'), ...five]), [['agree', 1050, 'down']]);
assert.deepEqual(kinds([bet(1005, 1, 0.6, 300, 'u1'), bet(1006, 1, 0.6, 300, 'u2'), bet(1007, 1, 0.6, 300, 'u3'), ...five]), [], '5 against 3 is not twice');
assert.deepEqual(kinds(five.map((b) => ({ ...b, t: b.t + 450 }))), [], 'the fifth wallet came in the second half');
assert.deepEqual(kinds([...five, bet(1051, -1, 0.4, 370, 'w1')]).length, 1, 'a wallet counts once');
const ag = signalsOf(five, m, who)[0];
assert.equal(ag.n, 5); assert.equal(ag.other, 0); assert.equal(ag.usd, 1850);
// the feed lists bets newest first: the result must not depend on it
const mixed = [bet(1500, 1, 0.6, 340, 'top:a'), bet(1600, 1, 0.8, 3000, 'x'), bet(1020, 1, 0.22, 600, 'plus:b'), ...five];
assert.deepEqual(kinds([...mixed].reverse()), kinds(mixed));
assert.deepEqual(kinds(mixed).map((k) => k[0]), ['fade', 'agree', 'top', 'favorite'], 'oldest first');
assert.deepEqual(KINDS, ['top', 'favorite', 'agree', 'fade']);

// the price range the research bought copies in: over 1¢ and under 99¢
assert.deepEqual([0.01, 0.02, 0.5, 0.98, 0.99, 1, null].map(buyable), [false, true, true, true, false, false, false]);
// five wallets agree on Down at 99¢: dropped, so the later top bettor leads; no price known: kept
const asks = { agree: 0.99, top: 0.6, fade: null, favorite: 0.8 }, lead = buyableOf(signalsOf(mixed, m, who), (s) => asks[s.kind]);
assert.deepEqual(lead.map((s) => s.kind), ['fade', 'top', 'favorite']);
assert.deepEqual(buyableOf(signalsOf(mixed, m, who), (s) => (s.kind === 'fade' ? null : 0.995)).map((s) => s.kind), ['fade']);

// the card's words
const d = describe(signalsOf([bet(1500, 1, 0.61, 340, 'top:a')], m, who)[0], who);
assert.equal(d.what, 'A top bettor (up 31% on $12,400 of bets) bought $340 of Up at 61¢.');
assert.ok(d.tip.startsWith('Top bettor buys in the second half\nA bettor who has made 25% or more'));
const fd = describe(signalsOf([bet(1020, 1, 0.22, 600, 'plus:b')], m, who)[0], who);
assert.equal(fd.what, 'Someone bought $600 of Up at 22¢. Bets like that usually lost.');
assert.equal(fd.also, 'Bets like the $600 on Up at 22¢ usually lost.');
assert.equal(describe(ag, who).what, '5 bettors put $1,850 on Down, and none on Up.');

// records: the tested one plus the live copies
const r0 = recordOf(BASE.top['15m']);
assert.equal(r0.n, 536); assert.equal(r0.cents, 0.027); assert.equal(r0.live, 0);
const r1 = recordOf([100, 0.02, 0.5, 0.5], { n: 2, sum: 0.5, won: 1, paid: 1.2 });
assert.equal(r1.n, 102); assert.ok(Math.abs(r1.cents - (2 + 0.5) / 102) < 1e-12); assert.ok(Math.abs(r1.won - 51 / 102) < 1e-12);
// a copy at 63¢ that won, at the 0.11 fee rate: 1 − 0.63 − 0.11·0.63·0.37
assert.ok(Math.abs(copyResult(0.63, true, 0.11) - (0.37 - 0.11 * 0.63 * 0.37)) < 1e-12);
assert.ok(Math.abs(copyResult(0.63, false, 0.11) + 0.63 + 0.11 * 0.63 * 0.37) < 1e-12);
console.log('whales ok');
