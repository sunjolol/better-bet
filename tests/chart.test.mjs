// node extension/tests/chart.test.mjs  (Node 22+). content/chart.js: steady(), the panel chart's price scale between
// updates, knockout()'s wave disks around the price-to-beat line and Project's cone and past-chart lines, drawn on a
// stand-in SVG element.
import './tz-et.mjs';
import assert from 'node:assert/strict';
await import('../ui/format.js');
await import('../content/chart.js');
const { steady, knockout } = globalThis.pmhChart;

const c = (yMin, yMax, t1 = 900, box = false) => ({ yMin, yMax, t1, box });
let r = steady(undefined, c(-50, 50));
assert.deepEqual(r, [-50, 50, 900, false]); // first draw: the engine's range
r = steady(r, c(-40, 45));
assert.deepEqual(r, [-50, 50, 900, false]); // a smaller need inside it: no rescale
r = steady(r, c(-45, 70));
assert.deepEqual(r, [-50, 70, 900, false]); // more room above: only that side grows
r = steady(r, c(-55, 40));
assert.deepEqual(r, [-55, 70, 900, false]); // then below
r = steady(r, c(-20, 30));
assert.deepEqual(r, [-20, 30, 900, false]); // the need fits in under half (50 of 125): shrink to it
r = steady(r, c(-20, 30, 1800));
assert.deepEqual(r, [-20, 30, 1800, false]); // a new window starts over
assert.deepEqual(steady(steady(undefined, c(-50, 50)), c(-10, 40)), [-50, 50, 900, false]); // exactly half: kept
// a Waves box widened the range to −160 … 50; once it leaves the engine's range, a need under two thirds of the range
// (130 of 230, with the line now up to 70) lets that room go, where without a box it would stay (over half)
r = steady(steady(undefined, c(-50, 50)), c(-160, 50, 900, true));
assert.deepEqual(r, [-160, 50, 900, true]);
assert.deepEqual(steady(r, c(-150, 50, 900, true)), [-160, 50, 900, true]); // the box still counts: kept
assert.deepEqual(steady(r, c(-60, 70)), [-60, 70, 900, false]); // it left: shrink to the need
assert.deepEqual(steady([-160, 50, 900, false], c(-60, 70)), [-160, 70, 900, false]); // no box held: kept, as before
assert.deepEqual(steady(r, c(-90, 60)), [-160, 60, 900, true]); // 150 of 220 is over two thirds: kept, still marked

// knockout() on a stand-in <svg>: what it draws is read back from innerHTML
const svgOf = (w, h) => ({ innerHTML: '', getBoundingClientRect: () => ({ width: w, height: h, left: 0 }), setAttribute() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] });
const PTB = 100000;
// $1 = 1 px: the range is PTB − lo … PTB + hi on a plot hi + lo px tall, so the line sits hi px from the top
function draw(pivots, { w = 600, hi = 150, lo = 150, tag = false, px = [PTB, PTB] } = {}) {
  const svg = svgOf(w, hi + lo);
  const chart = { t0: 0, t1: 900, step: 6, px, ptb: PTB, yMin: PTB - lo, yMax: PTB + hi, projected: false, markers: [] };
  const waves = { pivots, wave: '3', target: [PTB - 30, PTB - 20], invalid: { px: PTB, dir: 'above' }, tip: { target: 'Wave 3 target\nx', waves: {} } };
  knockout(svg, chart, { axis: true, tag, height: hi + lo, aids: { waves, project: null }, on: { waves: true, project: false } });
  const yl = Number(svg.innerHTML.match(/y1="([\d.]+)" y2="[\d.]+" style="stroke:var\(--chart-ref\)/)[1]);
  const disks = [...svg.innerHTML.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="9"[^>]*>\s*<text[^>]*>([^<]*)</g)].map((m) => ({ x: +m[1], cy: +m[2], label: m[3] }));
  return { yl, disks, html: svg.innerHTML };
}
// a wave label stays on its turn's side of the price-to-beat line, within 25 px of the turn and 13 px or more off the
// line: a high 27 px below the line (the reported case) went 40 px above its turn, across the line
for (const kind of ['high', 'low']) {
  for (const d of [-60, -40, -28, -27, -24, -20, -16, -14, -10, -8, -5, -2, -1, 0, 1, 2, 5, 8, 10, 14, 16, 20, 24, 27, 28, 40, 60]) {
    const { yl, disks: [k] } = draw([{ t: 100, px: PTB + 5, kind: kind === 'high' ? 'low' : 'high', label: null }, { t: 300, px: PTB - d, kind, label: '2' }]);
    const y = yl + d, at = `${kind} ${d} px below the line: label at ${k.cy - yl}`; // d < 0: above
    assert.equal(yl, 150);
    if (d) assert.equal(Math.sign(k.cy - yl), Math.sign(d), at);
    assert.ok(Math.abs(k.cy - y) <= 25, at);
    assert.ok(Math.abs(k.cy - yl) >= 13 - 1e-9, at);
  }
}
assert.equal(draw([{ t: 300, px: PTB - 27, kind: 'high', label: '2' }]).disks[0].cy, 163); // 13 px under the line, 14 over its turn
assert.equal(draw([{ t: 300, px: PTB - 20, kind: 'high', label: '2' }]).disks[0].cy, 185); // 7 px over it is too close: under the turn
assert.equal(draw([{ t: 300, px: PTB - 60, kind: 'high', label: '2' }]).disks[0].cy, 195); // clear of the line: its usual spot
// near the plot's edge the clamp never puts a label across the line: the line 20 px from the top or bottom of a 128 px
// plot, turns 8 and 14 px off it (where no spot on their side is 13 px off the line, they stay on their side)
for (const hi of [108, 20]) {
  for (const kind of ['high', 'low']) {
    for (const d of [-14, -8, 8, 14]) {
      const { yl, disks: [k] } = draw([{ t: 300, px: PTB - d, kind, label: '1' }], { hi, lo: 128 - hi });
      const at = `line at ${yl} of 128, ${kind} ${d} px below it: label at ${k.cy}`;
      assert.ok(k.cy >= 10 && k.cy <= 118, at);
      assert.equal(Math.sign(k.cy - yl), Math.sign(d), at);
    }
  }
}
// four turns within 3 s: both of 4's spots touch a disk, so it takes the one farther from the nearest (90, 13 px or
// more off 1 and 3), not its usual one 5 px from 2's disk
assert.deepEqual(draw([{ t: 290, px: PTB + 60, kind: 'high', label: '1' }, { t: 291, px: PTB + 40, kind: 'low', label: '2' }, { t: 292, px: PTB + 62, kind: 'high', label: '3' }, { t: 293, px: PTB + 45, kind: 'low', label: '4' }]).disks.map((k) => k.cy), [75, 125, 103, 90]);
// waves 3, 4 and 5 within 6 s: 5's usual spot is on 3's disk, so it takes its turn's other side
{
  const { disks } = draw([{ t: 290, px: PTB + 60, kind: 'high', label: '3' }, { t: 293, px: PTB + 40, kind: 'low', label: '4' }, { t: 296, px: PTB + 62, kind: 'high', label: '5' }]);
  assert.deepEqual(disks.map((k) => k.cy), [75, 125, 103]);
  for (const a of disks) for (const b of disks) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.cy - b.cy) >= 18);
}
// NOW leaves its spot when a wave's disk sits there: a high at the top, 2 s before NOW
{
  const px = Array.from({ length: 51 }, (_, i) => PTB + (i < 50 ? 0 : 140)); // the index ends at 300 s, $140 over the line
  const { disks: [k], html } = draw([{ t: 298, px: PTB + 140, kind: 'high', label: '3' }], { tag: true, px });
  const m = html.match(/<text x="([\d.]+)" y="([\d.]+)" text-anchor="(start|end)"[^>]*>NOW</), x = +m[1], y = +m[2];
  const b = m[3] === 'end' ? [x - 28, y - 8, x, y + 1] : [x, y - 8, x + 28, y + 1]; // the text's box, about
  assert.ok(Math.hypot(Math.max(b[0] - k.x, 0, k.x - b[2]), Math.max(b[1] - k.cy, 0, k.cy - b[3])) >= 9, `disk at ${k.x}, ${k.cy}; NOW at ${x}, ${y}`);
}
// no chart yet (no prices for the window, as after a closed window with no history): an empty plot, no throw
{ const svg = svgOf(600, 300); svg.innerHTML = 'old'; knockout(svg, null, { axis: true, height: 300 }); assert.equal(svg.innerHTML, ''); }
// the target box keeps the left edge it had when its count first showed it, so the line can be seen entering it; a new
// count (another wave, anchor or window) starts its box at NOW again. t1 900 on 600 px: NOW after n points at 4n − 4 px
{
  const svg = svgOf(600, 300), wv = (wave, t = 0) => ({ pivots: [{ t, px: PTB + 40, kind: 'high', label: null }], wave, target: [PTB - 30, PTB - 20], invalid: { px: PTB + 40, dir: 'above' }, tip: { target: 'T\nx', waves: {} } });
  const boxX = (n, waves) => {
    knockout(svg, { t0: 0, t1: 900, step: 6, px: Array(n).fill(PTB), ptb: PTB, yMin: PTB - 150, yMax: PTB + 150, projected: false, markers: [] }, { axis: true, tag: true, height: 300, aids: { waves, project: null }, on: { waves: true, project: false } });
    return +svg.innerHTML.match(/<rect x="([\d.]+)"[^>]*stroke-dasharray:4 3/)[1];
  };
  assert.equal(boxX(10, wv('3')), 42);
  assert.equal(boxX(50, wv('3')), 42); // NOW moved on 160 px: the box stays
  assert.equal(boxX(50, wv('4')), 202); // the next wave's box starts at NOW
  assert.equal(boxX(80, wv('4', 100)), 322); // a re-anchored count too
}
// a box too thin for its label inside (waves 4 and 5 often are) is labeled just above or below it, clear of the box; a
// tall one keeps its label inside. $1 = 1 px: [−30, −20] is 10 px tall, [−60, −20] 40 px
for (const [lo, inside] of [[30, false], [60, true]]) {
  const svg = svgOf(600, 300), waves = { pivots: [{ t: 0, px: PTB + 40, kind: 'high', label: null }], wave: '4', target: [PTB - lo, PTB - 20], invalid: { px: PTB + 40, dir: 'above' }, tip: { target: 'T\nx', waves: {} } };
  knockout(svg, { t0: 0, t1: 900, step: 6, px: Array(10).fill(PTB), ptb: PTB, yMin: PTB - 150, yMax: PTB + 150, projected: false, markers: [] }, { axis: true, tag: true, height: 300, aids: { waves, project: null }, on: { waves: true, project: false } });
  assert.equal(svg.innerHTML.includes('>WAVE 4 TARGET<'), inside, `${lo}: inside`);
  const m = svg.innerHTML.match(/<text x="[\d.]+" y="([\d.]+)"[^>]*>Wave 4 target<\/text>/);
  assert.equal(!!m, !inside, `${lo}: beside`);
  if (m) { const y0 = +m[1] - 11.5; assert.ok(y0 + 15 <= 170 || y0 >= 180, `label at ${y0} on the box 170–${150 + lo}`); }
}
// Project: the cone, one line per past chart with a dot in its side's color where it ends (none off the plot), and the
// count chip at the close; no chip in the final minute. $1 = 1 px, BTC at the price to beat at t 300 (point 50)
for (const [t0, chipShown] of [[300, true], [850, false]]) {
  const svg = svgOf(600, 300), n = Math.ceil((900 - t0) / 6) + 1, lin = (to) => Array.from({ length: n }, (_, i) => PTB + (to * i) / (n - 1));
  const project = { t0, step: 6, center: lin(0), lo: lin(-40), hi: lin(40), paths: [lin(30), lin(5), lin(-20), lin(400)] };
  knockout(svg, { t0: 0, t1: 900, step: 6, px: Array(Math.floor(t0 / 6) + 1).fill(PTB), ptb: PTB, yMin: PTB - 150, yMax: PTB + 150, projected: false, markers: [] },
    { axis: true, tag: true, height: 300, aids: { waves: null, project }, on: { waves: false, project: true } });
  const h = svg.innerHTML, dots = [...h.matchAll(/r="3.25" style="fill:var\(--(up|down)-text\)/g)].map((m) => m[1]);
  assert.deepEqual(dots, ['up', 'up', 'down'], 'the line that leaves the plot has no dot');
  assert.equal(h.includes('>3 of 4 finished Up<'), chipShown, `chip at ${t0}`);
  assert.ok(!h.includes('HALF-TIME'));
}
console.log('chart ok');
