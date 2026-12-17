// engine/intl.js: the main site's trades for the windows on screen, paced; a refusal pauses everything; the sweep of
// closed windows for the wallet records.
import assert from 'node:assert/strict';
import { createIntl, betOf, intlSlug } from '../engine/intl.js';

const flush = () => new Promise((r) => setTimeout(r, 0));
let now = 1795000350e3, refuse = false;
const calls = [], settled = new Set();
const fetchFn = async (u) => {
  calls.push(u);
  if (refuse) return { ok: false, status: 429, headers: { get: (h) => (h === 'retry-after' ? '30' : null) } };
  if (u.includes('gamma-api')) {
    return { ok: true, json: async () => new URL(u).searchParams.getAll('slug').map((s) => ({ slug: s, markets: [{ conditionId: `c-${s}`, outcomePrices: settled.has(s) ? '["0","1"]' : '["0.4","0.6"]' }] })) };
  }
  // a $200 bet; a sale; an order in two $30 pieces (one $60 bet); a lone $30 buy, under the $50 floor once joined
  const piece = (w) => ({ side: 'BUY', outcome: 'Up', price: 0.5, size: 60, timestamp: 7, proxy_wallet: w });
  return { ok: true, json: async () => ({ data: [{ side: 'BUY', outcome: 'Down', price: 0.2, size: 1000, timestamp: 5, proxy_wallet: '0xa' }, { side: 'SELL', outcome: 'Up', price: 0.8, size: 900, timestamp: 6, proxy_wallet: '0xb' },
    piece('0xc'), piece('0xc'), piece('0xd')], pagination: { has_more: false, next_cursor: 'x' } }) };
};

// the windows on screen: looked up, then read every 5 s; a 429 pauses for its Retry-After
{
  const I = createIntl({ fetchFn, nowMs: () => now, sweptTo: Infinity }); // nothing to sweep
  const slug = intlSlug('5m', 1795000200);
  assert.equal(slug, 'btc-updown-5m-1795000200');
  I.tick([slug]); await flush();
  assert.equal(I.bets(slug), null); // looked up, not read yet
  I.tick([slug]); await flush();
  assert.deepEqual(I.bets(slug), [{ t: 5, up: -1, q: 0.2, usd: 200, wallet: '0xa' }, { t: 7, up: 1, q: 0.5, usd: 60, wallet: '0xc' }]); // the sale is not a bet
  assert.match(calls.at(-1), /filter_type=CASH&filter_amount=10&/, 'pieces of $10 or more, so an order filled in small pieces still adds up');
  assert.ok(calls.at(-1).endsWith(`&at=${now}`), 'each read asks its own address, past the 5-minute cache');
  now += 1000; I.tick([slug]); await flush();
  assert.equal(calls.length, 2, 'under 5 s since the last read: no request');
  now += 4000; refuse = true; I.tick([slug]); await flush();
  assert.equal(I.status(), 'paused');
  const n = calls.length;
  refuse = false; now += 29e3; I.tick([slug]); await flush();
  assert.equal(calls.length, n, 'nothing during the 30 s Retry-After');
  assert.equal(I.bets(slug), null, 'not read for over 20 s: the feed counts as down');
  now += 2e3; I.tick([slug]); await flush();
  assert.equal(calls.length, n + 1); assert.equal(I.status(), 'live');
  I.tick([]); assert.equal(I.bets(slug), null, 'off screen: forgotten');
}

// the sweep: a closed window is read once its result is in, its bets go to onSettled, its end to onSwept
{
  calls.length = 0; now = 1795000350e3;
  const got = [], ends = [];
  const I = createIntl({ fetchFn, nowMs: () => now, sweptTo: 1795000200 - 300, onSettled: (s, b, up) => got.push([s, b.length, up]), onSwept: (t) => ends.push(t) });
  const s = intlSlug('5m', 1795000200 - 300); // ended at 1795000200, 150 s ago
  I.tick([]); await flush(); // looks it up: no result yet
  now += 5e3; I.tick([]); await flush();
  assert.equal(calls.length, 1, 'at most one sweep request every 10 s');
  settled.add(s); now += 5e3; I.tick([]); await flush(); // asks again: settled Down
  now += 10e3; I.tick([]); await flush();
  assert.deepEqual([got, ends, I.swept()], [[[s, 2, 0]], [1795000200], 1795000200]); // the $200 bet and the $60 order
  now += 10e3; I.tick([]); await flush();
  assert.equal(calls.length, 3, 'the next window has not closed long enough ago');
}
assert.equal(betOf({ side: 'BUY', outcome: 'Yes', price: 0.5, size: 10 }), null);
console.log('intl ok');
