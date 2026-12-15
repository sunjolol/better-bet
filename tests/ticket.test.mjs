// node extension/tests/ticket.test.mjs  (Node 22+; no dependencies). Covers content/ticket.js: when live prices show, the freeze rule, the CSS.
import assert from 'node:assert/strict';
await import('../content/ticket.js');
const { liveOf, tracker, cssOf } = globalThis.pmhTicket;

const PATH = '/event/btc-updown-15m-2026-12-14-1915z';
const side = (ask, source = 'ws') => ({ ask, source });
const st = (o = {}) => ({
  mode: 'market', market: { slug: 'cpc-btc-updown-15m-2026-12-14-1915z', pageSlug: 'btc-updown-15m-2026-12-14-1915z' },
  feeds: { book: { status: 'live' } }, sides: { up: side(0.59), down: side(0.42) }, ...o,
});

// liveOf: only a live book for this page's own window
assert.deepEqual(liveOf(st(), PATH), { up: 59, down: 42 });
assert.equal(liveOf(st(), '/event/btc-updown-15m-2026-12-14-1930z'), null); // the panel still on the old window
assert.equal(liveOf(st({ mode: 'follow' }), PATH), null);
assert.equal(liveOf(st({ feeds: { book: { status: 'stale' } } }), PATH), null);
assert.equal(liveOf(st({ sides: { up: side(0.59, 'history'), down: side(0.42, 'history') } }), PATH), null); // no key: 1-minute odds
assert.equal(liveOf(st({ sides: null }), PATH), null); // settling
assert.deepEqual(liveOf(st({ sides: { up: side(null), down: side(0.02) } }), PATH), { up: null, down: 2 }); // no Up offers
assert.deepEqual(liveOf(st({ sides: { up: side(null), down: side(null) } }), PATH), { up: null, down: null }); // empty book: both dashes
assert.equal(liveOf(null, PATH), null);

// tracker: frozen after 5 s of an unmoving site number 2+ points off
{
  const j = tracker(), live = { up: 59, down: 42 };
  assert.equal(j({ up: 55, down: 46 }, live, 0), false);
  assert.equal(j({ up: 55, down: 46 }, live, 4999), false);
  assert.equal(j({ up: 55, down: 46 }, live, 5000), true);
  assert.equal(j({ up: 56, down: 45 }, live, 5100), false); // the site moved: it is alive
  assert.equal(j({ up: 59, down: 42 }, live, 20000), false); // caught up
}
{
  const j = tracker();
  assert.equal(j({ up: 58, down: 43 }, { up: 59, down: 42 }, 0), false);
  assert.equal(j({ up: 58, down: 43 }, { up: 59, down: 42 }, 60e3), false); // 1 point is rounding, never frozen
  assert.equal(j({ up: null, down: null }, { up: 59, down: 42 }, 120e3), false); // nothing to compare
}
{
  const j = tracker(), live = { up: null, down: 1 }; // the screenshot: no Up sellers, the site stuck on Up 57%
  assert.equal(j({ up: 57, down: 1 }, live, 0), false);
  assert.equal(j({ up: 57, down: 1 }, live, 5000), true);
}

// cssOf: hides the site's number per side and shows ours; frozen only turns the dot amber (no row: it moved the Buy button)
{
  const css = cssOf({ up: 59, down: 42 }, false, false);
  assert.match(css, /input\[value="yes"\]\) \.pk-animated-label::after\{content:"59%"\}/);
  assert.match(css, /input\[value="no"\]\) \.pk-animated-label::after\{content:"42%"\}/);
  assert.equal((css.match(/__overlay\{visibility:hidden!important\}/g) || []).length, 2);
  assert.doesNotMatch(css, /market-row/); // no checked row, no row prices
  const frozen = cssOf({ up: 59, down: 42 }, true, false);
  assert.match(frozen, /background:#ffc53d/);
  assert.doesNotMatch(frozen, /radiogroup[^{]*\]::after|grid-column/); // nothing that adds a line under the buttons
  const row = cssOf({ up: 59, down: 42 }, false, true);
  assert.match(row, /value="yes"\]\) \.pk-animated-label, \[data-polykit-slot="market-row-action-group"\] \[data-market-row-position-owner\]:nth-child\(1\) \.pk-animated-label\)::after\{content:"59%"\}/);
  assert.match(row, /position-owner\]:nth-child\(2\) \.pk-animated-label\)::after\{content:"42%"\}/);
  const one = cssOf({ up: null, down: 2 }, true, true);
  assert.match(one, /value="yes"\]\) \.pk-animated-label, [^)]*nth-child\(1\) \.pk-animated-label\)::after\{content:"—"\}/); // nobody selling Up: a dash, never the site's stale number
  assert.match(one, /content:"2%"/);
}
console.log('ticket tests passed');
