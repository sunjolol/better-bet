// node extension/tests/lib.test.mjs  (Node 22+; no dependencies)
import './tz-et.mjs'; // before anything loads ui/format.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Phi, fee, effSeconds, fairUp, touchChance, breakEven, sigmaFrom } from '../lib/math.js';
import { parseMarket, slugOf, windowStart } from '../lib/markets.js';
import { makeSigner } from '../lib/auth.js';
import { normalizeActivities, buildBets, checkAgainstPolymarket, setupOf } from '../lib/journal.js';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

// math
near(Phi(0), 0.5); near(Phi(1.96), 0.975, 1e-4); near(Phi(-1.96), 0.025, 1e-4);
near(fee(0.25, 0.11), 0.020625); near(effSeconds(60), 20);
near(fairUp({ S: 100, K: 100, sigma: 1e-4, tau: 300 }), 0.5);
assert.ok(fairUp({ S: 100.5, K: 100, sigma: 1e-4, tau: 5, lockedAvg: 100.5 }) > 0.99);
near(touchChance(0.25, 0.5), 0.5); near(breakEven(0.25, 0.5, 0.11), 0.5728, 1e-4); near(breakEven(0.25, 0.5, 0), 0.5);
near(sigmaFrom(Array.from({ length: 61 }, (_, i) => 100 * Math.exp(0.001 * (i % 2 ? 1 : -1))), 60), 0.002 / Math.sqrt(60), 1e-4);
assert.equal(sigmaFrom([1, 2]), null);

// markets
const m = parseMarket('https://polymarket.us/event/btc-updown-5m-2026-12-12-2210z?tab=x');
assert.deepEqual([m.asset, m.horizon, m.end - m.start, m.slug], ['btc', '5m', 300, 'cpc-btc-updown-5m-2026-12-12-2210z']);
assert.equal(parseMarket('cpceth-eth-updown-15m-2026-12-12-2200z').pageSlug, 'eth-updown-15m-2026-12-12-2200z');
assert.equal(slugOf('sol', '1h', m.start), 'cpcsol-sol-updown-1h-2026-12-12-2210z');
assert.equal(parseMarket('/event/btc-pricerange-yr-12-31-2026'), null);
assert.equal(windowStart('15m', m.start + 899), m.start + 300); // 22:24:59 is in the 22:15 window

// signing: a signature verifies with the matching public key
const seed = crypto.getRandomValues(new Uint8Array(32));
const sign = await makeSigner('kid', btoa(String.fromCharCode(...seed, ...new Uint8Array(32))));
const h = await sign('GET', '/v1/portfolio/activities?limit=5');
const priv = await crypto.subtle.importKey('pkcs8', new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20, ...seed]), { name: 'Ed25519' }, true, ['sign']);
const jwk = await crypto.subtle.exportKey('jwk', priv);
const pub = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, { name: 'Ed25519' }, false, ['verify']);
assert.ok(await crypto.subtle.verify({ name: 'Ed25519' }, pub, Uint8Array.from(atob(h['X-PM-Signature']), (c) => c.charCodeAt(0)), new TextEncoder().encode(h['X-PM-Timestamp'] + 'GET/v1/portfolio/activities')));
await assert.rejects(makeSigner('', 'abc'));

// journal: synthetic round trips
const t = Date.parse('2026-12-12T22:11:00Z');
const fx = (intent, px, qty, fee, dt = 0) => ({ id: String(Math.random()), slug: 'cpc-btc-updown-5m-2026-12-12-2210z', ts: t + dt, intent, px, qty, fee, taker: 1 });
// buy 10 Down at 30c (Up px 0.70), sell at 50c (Up px 0.50): +$2.00 gross
let [b] = buildBets([fx('ORDER_INTENT_BUY_SHORT', 0.7, 10, 0.15), fx('ORDER_INTENT_SELL_SHORT', 0.5, 10, 0.17, 60e3)], []);
near(b.entry, 0.3); near(b.gross, 2); near(b.pnl, 2 - 0.32); assert.equal(b.status, 'closed'); near(b.exitPx, 0.5);
// buy 10 Up at 25c, held, Up loses: -$2.50 gross
[b] = buildBets([fx('ORDER_INTENT_BUY_LONG', 0.25, 10, 0.13)], [{ slug: 'cpc-btc-updown-5m-2026-12-12-2210z', upWon: 0, ts: t, realized: -2.5 }]);
near(b.gross, -2.5); assert.equal(b.status, 'settled'); assert.equal(b.sideWon, false);
assert.deepEqual(checkAgainstPolymarket([b]), { n: 1, bad: [] });
assert.equal(setupOf(b).key, 'cheap-early');
// no settlement and not flat: open, unless a result is supplied
assert.equal(buildBets([fx('ORDER_INTENT_BUY_LONG', 0.25, 10, 0.13)], [])[0].status, 'open');
// markets that are not crypto Up/Down windows are left out
assert.deepEqual(normalizeActivities([{ trade: { marketSlug: 'tec-lol-wrlds26-w-gen' } }, { positionResolution: { marketSlug: 'tec-lol-wrlds26-w-gen' } }]), { fills: [], resolutions: [], cash: [] });
// balance changes: counted from createTime, a card deposit at its net amount, a withdrawal taken out whichever sign it comes with, a rejected one left out
{
  const chg = (type, value, o = {}) => ({ type, accountBalanceChange: { transactionId: type + value, status: 'ACCOUNT_BALANCE_CHANGE_STATUS_COMPLETED', amount: { value },
    createTime: '2026-12-12T19:51:25Z', updateTime: '2026-12-14T10:00:00Z', ...o } });
  assert.deepEqual(normalizeActivities([
    chg('ACTIVITY_TYPE_ACCOUNT_DEPOSIT', '100', { status: 'ACCOUNT_BALANCE_CHANGE_STATUS_PENDING', metadata: { fee_amount: '2.00', net_amount: '98.00' } }),
    chg('ACTIVITY_TYPE_ACCOUNT_WITHDRAWAL', '30'), chg('ACTIVITY_TYPE_ACCOUNT_WITHDRAWAL', '-5'),
    chg('ACTIVITY_TYPE_ACCOUNT_DEPOSIT', '40', { status: 'ACCOUNT_BALANCE_CHANGE_STATUS_REJECTED' }),
  ]).cash.map((c) => [c.ts, c.amount]), [[Date.parse('2026-12-12T19:51:25Z'), 98], [Date.parse('2026-12-12T19:51:25Z'), -30], [Date.parse('2026-12-12T19:51:25Z'), -5]]);
}
near(buildBets([fx('ORDER_INTENT_BUY_LONG', 0.25, 10, 0.13)], [], () => 1)[0].gross, 7.5);
// both sides unmasked (real trade EBDK8F7096XZ, 2026-12-15): isAggressor false = your side is the resting sell, not the taker's buy
{
  const ex = (intent, action, fee, aggressor) => ({ order: { intent, action }, lastPx: { value: '0.6000' }, lastShares: '8.3900', aggressor,
    commissionNotionalCollected: { value: fee }, transactTime: '2026-12-15T16:36:28.188533092Z' });
  const both = { id: 'EBDK8F7096XZ', marketSlug: 'cpc-btc-updown-15m-2026-12-15-1630z', isAggressor: false,
    aggressorExecution: ex('ORDER_INTENT_BUY_LONG', 'ORDER_ACTION_BUY', '0.1400', true), passiveExecution: ex('ORDER_INTENT_SELL_LONG', 'ORDER_ACTION_SELL', '0.0000', false) };
  let [f] = normalizeActivities([{ trade: both }]).fills;
  assert.deepEqual([f.intent, f.fee, f.taker], ['ORDER_INTENT_SELL_LONG', 0, 0]);
  [f] = normalizeActivities([{ trade: { ...both, isAggressor: true } }]).fills;
  assert.deepEqual([f.intent, f.fee, f.taker], ['ORDER_INTENT_BUY_LONG', 0.14, 1]);
}

// journal: the real account history must match Polymarket's own realized P&L on every settled market
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixture = path.join(ROOT, 'data', 'activities-fixture.json');
if (fs.existsSync(fixture)) {
  const { fills, resolutions, cash } = normalizeActivities(JSON.parse(fs.readFileSync(fixture, 'utf8')));
  // 3 deposits and 2 bonuses through 2026-12-12; the $100 card deposit lands as $98
  assert.deepEqual(cash.map((c) => c.amount).sort((a, b) => a - b), [10, 20, 25, 50, 98]);
  const bets = buildBets(fills, resolutions), ck = checkAgainstPolymarket(bets);
  assert.ok(ck.n >= 100 && ck.bad.length === 0, `P&L mismatch on ${ck.bad.length}/${ck.n}`);
  const done = bets.filter((x) => x.pnl != null);
  console.log(`real history: ${fills.length} fills, ${bets.length} markets, ${ck.n}/${ck.n} match Polymarket, P&L after fees $${done.reduce((s, x) => s + x.pnl, 0).toFixed(2)}`);
}
console.log('lib ok');
