// Panel charts (P). Classic script (content scripts are classic): globalThis.pmhChart.
//   knockout(svgEl, chart, {leader, axis = false, height, dim = false, tag = false, asset = 'btc'})  index vs the price to beat (spec D Charts)
//   lockIn(svgEl, lockIn)                                                   final-minute histogram (spec B4.3)
// Hovering the knockout chart shows a crosshair, a dot on the index and the gap, BTC price, Up/Down chance and time there.
// Both size themselves from the element's CSS box and redraw only when their inputs or size change.
// Colors are token variables in style attributes, so the charts work inside the panel and on extension pages.
(() => {
  const F = globalThis.fmt;
  const memo = new WeakMap(), hov = new WeakMap(); // hov: svg -> { x, c, w, h } (x in viewBox units, null when away)
  let seq = 0;
  const r1 = (x) => Math.round(x * 10) / 10;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const TEXT = 'font-family:var(--font-sans);font-size:var(--fs-tiny);font-variant-numeric:tabular-nums';

  // Returns [w, h] or null when the inputs and size are unchanged since the last draw.
  function frame(svg, height, inputs) {
    const box = svg.getBoundingClientRect();
    const w = Math.round(box.width) || 300, h = height || Math.round(box.height) || 128;
    const key = JSON.stringify([inputs, w, h]);
    if (memo.get(svg)?.key === key) return null;
    memo.set(svg, { key, id: memo.get(svg)?.id || `pmhc${++seq}` });
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    return [w, h];
  }

  // "Bought 22 Down at 24¢ · 6:03:12 PM\nPaid $5.45, incl. $0.17 fee"
  function markTip(m) {
    const side = m.side === 'up' ? 'Up' : 'Down', buy = m.kind !== 'sell';
    const at = new Date(m.t * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: F.TZ });
    if (m.px == null) return `${buy ? 'Bought' : 'Sold'} ${side} · ${at}`;
    const money = (x) => F.money(x, { sign: false }), fee = m.fee > 0 ? `${money(m.fee)} fee` : 'no fee';
    return `${buy ? 'Bought' : 'Sold'} ${F.qty(m.qty)} ${side} at ${F.cents(m.px, { dp: Math.round(m.px * 1000) % 10 ? 1 : 0 })} · ${at}\n`
      + (buy ? `Paid ${money(m.cost + m.fee)}, incl. ${fee}` : `Got ${money(m.cost - m.fee)} after ${fee}`);
  }

  // the hover layer: redrawn on pointer moves and after every chart redraw (which wipes it)
  function drawHover(svg) {
    svg.querySelector('.hv')?.remove();
    const H = hov.get(svg);
    if (H?.x == null || !H.c) return;
    const { c, w, h } = H, { t0, t1, step, px, up = [], ptb, yMin, yMax } = c;
    const i = Math.max(0, Math.min(px.length - 1, Math.round(((H.x / w) * (t1 - t0)) / step)));
    let j = null;
    for (let d = 0; j == null && d < px.length; d++) j = px[i - d] != null ? i - d : px[i + d] != null ? i + d : null;
    if (j == null) return;
    const t = t0 + j * step, v = px[j], u = up[j];
    const x = r1(((t - t0) / (t1 - t0)) * w), y = r1(Math.min(h, Math.max(0, ((yMax - v) / (yMax - yMin)) * h)));
    const g = ptb == null ? null : v - ptb, at = new Date(t * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: F.TZ });
    const l1 = (g == null ? '' : `<tspan style="font-weight:600;fill:var(--${g >= 0 ? 'up' : 'down'}-text)">${g >= 0 ? '+' : '−'}${esc(F.gap(g, ptb, { word: false }))}</tspan> · `) + `${esc(H.asset.toUpperCase())} ${esc(F.usd(v, v >= 10000 ? 0 : 2))}`;
    const side = (k, label, pct) => `<tspan style="font-weight:600;fill:var(--${k}-text)">${label} ${pct}%</tspan>`;
    const l2 = (u == null ? '' : `${side('up', 'Up', Math.round(u * 100))} · ${side('down', 'Down', 100 - Math.round(u * 100))} · `) + esc(at);
    const right = x < w / 2, tx = right ? x + 8 : x - 8, top = y > 56 ? 4 : h - 46; // the readout sits away from the dot
    const T = `text-anchor="${right ? 'start' : 'end'}" style="font-family:var(--font-sans);font-variant-numeric:tabular-nums;`;
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    el.setAttribute('class', 'hv');
    el.setAttribute('style', 'pointer-events:none');
    el.innerHTML = `<line x1="${x}" x2="${x}" y1="0" y2="${h}" style="stroke:var(--text-3);stroke-width:1;stroke-dasharray:3 3"/>`
      + `<circle cx="${x}" cy="${y}" r="4.5" style="fill:var(--chart-line);stroke:var(--bg-1);stroke-width:2"/>`
      + `<g><rect rx="4" style="fill:var(--bg-1);stroke:var(--line);stroke-width:1"/>`
      + `<text x="${tx}" y="${top + 17}" ${T}font-size:var(--fs-md);fill:var(--text-1)">${l1}</text>`
      + `<text x="${tx}" y="${top + 36}" ${T}font-size:var(--fs-body);fill:var(--text-2)">${l2}</text></g>`;
    svg.appendChild(el);
    const [b1, b2] = [...el.querySelectorAll('text')].map((n) => n.getBBox());
    const x0 = Math.min(b1.x, b2.x) - 7, x1 = Math.max(b1.x + b1.width, b2.x + b2.width) + 7;
    for (const [k, val] of [['x', x0], ['y', b1.y - 4], ['width', x1 - x0], ['height', b2.y + b2.height - b1.y + 8]]) el.querySelector('rect').setAttribute(k, r1(val));
    const dx = x1 > w - 2 ? w - 2 - x1 : x0 < 2 ? 2 - x0 : 0; // keep the box inside the plot
    if (dx) el.querySelector('g').setAttribute('transform', `translate(${r1(dx)} 0)`);
  }

  function knockout(svg, chart, { leader = null, axis = false, height, dim = false, tag = false, asset = 'btc' } = {}) {
    const size = frame(svg, height, [chart, leader, axis, dim, tag]);
    if (!size) return;
    const [w, h] = size;
    if (!hov.has(svg)) {
      hov.set(svg, { x: null });
      const move = (e) => {
        const H = hov.get(svg), b = svg.getBoundingClientRect();
        H.x = b.width ? ((e.clientX - b.left) * H.w) / b.width : null;
        drawHover(svg);
      };
      svg.addEventListener('pointermove', move);
      svg.addEventListener('pointerdown', move);
      svg.addEventListener('pointerleave', () => { hov.get(svg).x = null; drawHover(svg); });
    }
    Object.assign(hov.get(svg), { c: chart, w, h, asset });
    if (!chart || !chart.px?.length || !(chart.yMax > chart.yMin)) { svg.innerHTML = ''; return; }
    const id = memo.get(svg).id;
    const { t0, t1, step, px, ptb, yMin, yMax, projected } = chart;
    const X = (t) => r1(((t - t0) / (t1 - t0)) * w);
    const Y = (v) => r1(Math.min(h, Math.max(0, ((yMax - v) / (yMax - yMin)) * h)));
    const out = [];

    // half-planes, then the minute grid
    const yl = ptb == null ? null : Y(ptb);
    if (yl != null) {
      out.push(`<rect x="0" y="0" width="${w}" height="${yl}" style="fill:var(--up-wash)"/>`,
        `<rect x="0" y="${yl}" width="${w}" height="${r1(h - yl)}" style="fill:var(--down-wash)"/>`);
    }
    const len = t1 - t0, gs = len <= 400 ? 60 : len <= 1000 ? 300 : 900;
    for (let t = Math.ceil(t0 / gs) * gs; t < t1; t += gs) {
      if (t > t0) out.push(`<line x1="${X(t)}" x2="${X(t)}" y1="0" y2="${h}" style="stroke:var(--chart-grid);stroke-width:1"/>`);
    }

    // index path, split at missing points
    const segs = [];
    let cur = null;
    px.forEach((v, i) => {
      if (v == null) { cur = null; return; }
      if (!cur) segs.push((cur = []));
      cur.push([X(t0 + i * step), Y(v)]);
    });
    const line = segs.map((s) => `M${s.map((p) => p.join(' ')).join('L')}`).join('');

    // area between the index and the line: Up tint where the index is above it, Down tint below
    if (yl != null && segs.length) {
      const area = segs.map((s) => `M${s[0][0]} ${yl}L${s.map((p) => p.join(' ')).join('L')}L${s[s.length - 1][0]} ${yl}Z`).join('');
      out.push(`<clipPath id="${id}a"><rect x="0" y="0" width="${w}" height="${yl}"/></clipPath>`,
        `<clipPath id="${id}b"><rect x="0" y="${yl}" width="${w}" height="${r1(h - yl)}"/></clipPath>`,
        `<path d="${area}" clip-path="url(#${id}a)" style="fill:var(--up-tint)"/>`,
        `<path d="${area}" clip-path="url(#${id}b)" style="fill:var(--down-tint)"/>`);
    }

    // in-plot side labels and the price-to-beat line with its label
    out.push(`<text x="6" y="12" style="${TEXT};font-weight:600;letter-spacing:.04em;fill:var(--up-text)">UP</text>`,
      `<text x="6" y="${h - 5}" style="${TEXT};font-weight:600;letter-spacing:.04em;fill:var(--down-text)">DOWN</text>`);
    const last = segs.length ? segs[segs.length - 1].at(-1) : null;
    let lineLabel = '';
    if (yl != null) {
      out.push(`<line x1="0" x2="${w}" y1="${yl}" y2="${yl}" style="stroke:var(--chart-ref);stroke-width:1;stroke-dasharray:${projected ? '1.5 3' : '4 3'}"/>`);
      const label = `${projected ? '≈ ' : ''}${F.usd(ptb, ptb >= 10000 ? 0 : 2)}`;
      const end = last ? last[1] : yl;
      const below = (end < yl || yl < 14) && yl <= h - 14; // the side of the line away from where the index ends
      const left = last && last[0] > w - 90; // the index has reached the right end: label at the left end
      // on a card-colored plate (sized after render), so the index never runs through the text
      lineLabel = `<rect class="ll-b" rx="3" style="fill:var(--bg-1)"/><text class="ll" x="${left ? 6 : w - 6}" y="${r1(below ? yl + 11 : yl - 4)}" text-anchor="${left ? 'start' : 'end'}" style="${TEXT};fill:var(--text-3)">${esc(label)}</text>`;
      if (axis) {
        const half = yMax - ptb;
        out.push(`<text x="${w - 6}" y="12" text-anchor="end" style="${TEXT};fill:var(--text-3)">${esc(F.gap(half, ptb))}</text>`,
          `<text x="${w - 6}" y="${h - 5}" text-anchor="end" style="${TEXT};fill:var(--text-3)">${esc(F.gap(-half, ptb))}</text>`);
      }
    }

    // index line and the latest point
    const op = dim ? 'opacity:.4;' : '';
    out.push(`<path d="${line}" style="${op}fill:none;stroke:var(--chart-line);stroke-width:1.5;stroke-linejoin:round;stroke-linecap:round"/>`);
    if (last) out.push(`<circle cx="${last[0]}" cy="${last[1]}" r="2.5" style="${op}fill:var(--chart-line)"/>`);
    out.push(lineLabel); // over the index
    // live tag on the latest point: how far BTC is above (+) or below (−) the start price right now
    const lastPx = px.findLast((v) => v != null);
    let tagEl = '';
    if (tag && last && ptb != null && lastPx != null) {
      const g = lastPx - ptb, right = last[0] < w - 56;
      tagEl = `<rect class="lt-b" rx="3" style="fill:var(--bg-1)"/><text class="lt" x="${r1(right ? last[0] + 7 : last[0] - 7)}" y="${r1(Math.min(h - 4, Math.max(11, last[1] + 4)))}" text-anchor="${right ? 'start' : 'end'}" style="${op}font-family:var(--font-sans);font-size:var(--fs-sm);font-weight:600;font-variant-numeric:tabular-nums;fill:var(--${g >= 0 ? 'up' : 'down'}-text)">${g >= 0 ? '+' : '−'}${esc(F.gap(g, ptb, { word: false }))}</text>`;
    }

    // fills: buys are side triangles, sells are side rings, on the index at that time
    for (const m of chart.markers || []) {
      const i = Math.max(0, Math.min(px.length - 1, Math.round((m.t - t0) / step)));
      let v = null;
      for (let d = 0; v == null && d < px.length; d++) v = px[i - d] ?? px[i + d] ?? null;
      if (v == null) continue;
      const x = X(m.t), y = Math.min(h - 5, Math.max(5, Y(v))), c = `var(--${m.side}-solid)`;
      const mark = m.kind === 'sell'
        ? `<circle cx="${x}" cy="${y}" r="3.5" style="fill:var(--bg-1);stroke:${c};stroke-width:1.5"/>`
        : m.side === 'up'
          ? `<path d="M${x} ${y - 4}L${x + 4} ${y + 3}L${x - 4} ${y + 3}Z" style="fill:${c};stroke:var(--bg-1);stroke-width:1"/>`
          : `<path d="M${x - 4} ${y - 3}L${x + 4} ${y - 3}L${x} ${y + 4}Z" style="fill:${c};stroke:var(--bg-1);stroke-width:1"/>`;
      out.push(`<g class="mk" data-tip="${esc(markTip(m))}"><circle cx="${x}" cy="${y}" r="9" style="fill:transparent"/>${mark}</g>`);
    }
    out.push(tagEl); // on top of the fill marks
    svg.innerHTML = out.join('');
    for (const t of svg.querySelectorAll('.ll, .lt')) { // card-colored plates sized to their text
      const b = t.getBBox();
      for (const [k, v] of [['x', b.x - 3], ['y', b.y - 1], ['width', b.width + 6], ['height', b.height + 2]]) t.previousSibling.setAttribute(k, r1(v));
    }
    drawHover(svg);
  }

  function lockIn(svg, li) {
    const size = frame(svg, 0, [li]);
    if (!size) return;
    const [w, h] = size;
    if (!li) { svg.innerHTML = ''; return; }
    const bw = w / 60, seen = li.prints.filter((p, i) => i < li.elapsed && p != null);
    // scale to this minute's prints only, the largest at 90%; when every print is on one side the centre line moves
    // to 30% from the unused side, so the used side gets 70% of the height
    const half = Math.max(1, Math.max(0, ...seen.map(Math.abs)) / 0.9);
    const allUp = seen.length > 0 && seen.every((p) => p >= 0), allDown = seen.length > 0 && seen.every((p) => p < 0);
    const cy = allUp ? 0.7 * h : allDown ? 0.3 * h : h / 2, room = Math.max(cy, h - cy) - 1;
    const out = [`<line x1="0" x2="${w}" y1="${cy}" y2="${cy}" style="stroke:var(--line);stroke-width:1"/>`];
    li.prints.forEach((p, i) => {
      const x = r1(i * bw + bw / 2);
      if (i >= li.elapsed || p == null) {
        const c = i >= li.elapsed ? 'var(--line)' : 'var(--text-off)';
        out.push(`<line x1="${x}" x2="${x}" y1="${cy - 3}" y2="${cy + 3}" style="stroke:${c};stroke-width:1"/>`);
        return;
      }
      const bh = r1(Math.max(1, (Math.min(Math.abs(p), half) / half) * room));
      const bwid = r1(Math.max(1, bw - 1.5));
      out.push(`<rect x="${r1(x - bwid / 2)}" y="${p >= 0 ? r1(cy - bh) : cy}" width="${bwid}" height="${bh}" style="fill:var(--${p >= 0 ? 'up' : 'down'}-solid)"/>`);
    });
    const pts = li.runAvg.map((a, i) => (i < li.elapsed && a != null ? `${r1(i * bw + bw / 2)} ${r1(cy - (Math.max(-half, Math.min(half, a)) / half) * room)}` : null)).filter(Boolean);
    if (pts.length > 1) out.push(`<path d="M${pts.join('L')}" style="fill:none;stroke:var(--text-1);stroke-width:1.5;stroke-linejoin:round"/>`);
    svg.innerHTML = out.join('');
  }

  globalThis.pmhChart = Object.freeze({ knockout, lockIn });
})();
