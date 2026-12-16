// Panel charts (P). Classic script (content scripts are classic): globalThis.pmhChart.
//   knockout(svgEl, chart, {leader, axis = false, height, dim = false, tag = false, asset = 'btc', aids = null, on = null})
//                                                                           index vs the price to beat (spec D Charts), with
//                                                                           the Waves and Project aids (plan §2.2–2.3, §4)
//   lockIn(svgEl, lockIn)                                                   final-minute histogram (spec B4.3)
// Hovering the knockout chart shows a crosshair, a dot on the index and the gap, BTC price, Up/Down chance and time there.
// Both size themselves from the element's CSS box and redraw only when their inputs or size change.
// Colors are token variables in style attributes, so the charts work inside the panel and on extension pages.
(() => {
  const F = globalThis.fmt;
  const memo = new WeakMap(), hov = new WeakMap(); // hov: svg -> { x, c, w, h } (x in viewBox units, null when away)
  const held = new WeakMap(); // svg -> [yMin, yMax, t1, box held]: the price scale kept between updates (steady)
  const boxAt = new WeakMap(); // svg -> [count key, time]: where the shown target box began, so it stays put as NOW moves on

  // A steady price scale: within one window (same t1) the range grows at once when the line, box or path needs more
  // room, but shrinks only when all of that fits in under half of it, so a moving projection does not rescale the chart
  // on every update. Once a Waves box that was in the range leaves it (c.box: chartOf counted the box), it shrinks when
  // the need is under two thirds, so a far box's room does not stay for the rest of the window.
  // prev: the last [yMin, yMax, t1, box held] or undefined -> the range to draw, as [yMin, yMax, t1, box held].
  function steady(prev, c) {
    const box = !!c.box;
    if (!prev || prev[2] !== c.t1) return [c.yMin, c.yMax, c.t1, box];
    const lo = Math.min(prev[0], c.yMin), hi = Math.max(prev[1], c.yMax);
    return c.yMax - c.yMin < (prev[3] && !box ? 2 / 3 : 0.5) * (hi - lo) ? [c.yMin, c.yMax, c.t1, box] : [lo, hi, c.t1, prev[3] || box];
  }
  let seq = 0;
  const r1 = (x) => Math.round(x * 10) / 10;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const TEXT = 'font-family:var(--font-sans);font-size:var(--fs-tiny);font-variant-numeric:tabular-nums';
  // tips on the Project shapes (Waves tips come with the count, aids.waves.tip)
  const TIP = {
    path: 'Projected path\nOne simulated path, shaped by the numbered waves. Its record is in the Project key\'s tip.',
    frozen: 'Projected path\nOne simulated path, locked at half-time. Its record is in the Project key\'s tip.',
    flat: 'Projected path\nOne simulated path, centered on BTC because there is no wave count.',
    half: 'Half-time\nProject locks its path here. Its record grades where this locked path ends.',
    // aids.waves is null for both reasons and the state does not say which (plan §3.1)
    noCount: 'No wave count\nThere are too few swings yet, or the swings so far break the Elliott wave rules, so there is no target box right now.',
  };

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

  // "Bought 22 Down at 24¢ · 6:03:12 PM\nPaid $5.45, including a $0.17 fee"
  function markTip(m) {
    const side = m.side === 'up' ? 'Up' : 'Down', buy = m.kind !== 'sell';
    const at = new Date(m.t * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: F.TZ });
    if (m.px == null) return `${buy ? 'Bought' : 'Sold'} ${side} · ${at}`;
    const money = (x) => F.money(x, { sign: false }), fee = m.fee > 0 ? `a ${money(m.fee)} fee` : null;
    return `${buy ? 'Bought' : 'Sold'} ${F.qty(m.qty)} ${side} at ${F.cents(m.px, { dp: Math.round(m.px * 1000) % 10 ? 1 : 0 })} · ${at}\n`
      + (buy ? `Paid ${money(m.cost + m.fee)}${fee ? `, including ${fee}` : ' with no fee'}` : `Got ${money(m.cost - m.fee)}${fee ? ` after ${fee}` : ' with no fee'}`);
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
    const l1 = (g == null ? '' : `<tspan style="font-weight:600;fill:var(--${g >= 0 ? 'up' : 'down'}-text)">${esc(F.gap(g, ptb))}</tspan> · `) + `${esc(H.asset.toUpperCase())} ${esc(F.usd(v, v >= 10000 ? 0 : 2))}`;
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

  // aids: PanelState.aids (BTC only); on: { waves, project } the panel's own keys. Both only change what is drawn on
  // the engine's range, never the range itself, so a key toggle never moves the price line.
  function knockout(svg, chart, { leader = null, axis = false, height, dim = false, tag = false, asset = 'btc', aids = null, on = null } = {}) {
    if (chart?.yMax > chart?.yMin) { const r = steady(held.get(svg), chart); held.set(svg, r); chart = { ...chart, yMin: r[0], yMax: r[1] }; }
    const size = frame(svg, height, [chart, leader, axis, dim, tag, aids, on]);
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
    const WV = on?.waves ? aids?.waves : null, PJ = on?.project ? aids?.project : null;
    // the projection's x: point i at t0 + i·step, the last one at the close (engine/aids.js projectAt)
    const px0 = PJ ? X(PJ.t0) : null, pX = (i) => X(i === PJ.center.length - 1 ? t1 : PJ.t0 + i * PJ.step);

    // index path, split at missing points
    const segs = [];
    let cur = null;
    px.forEach((v, i) => {
      if (v == null) { cur = null; return; }
      if (!cur) segs.push((cur = []));
      cur.push([X(t0 + i * step), Y(v)]);
    });
    // a live projection starts at the newest BTC price, up to one step newer than the chart's last point: the line runs
    // on to it (whether or not Project is on, so a toggle never moves the line), so the dot, NOW and the band meet
    const lp = aids?.project;
    let lastV = px.findLast((v) => v != null);
    if (lp && !lp.frozen && px.at(-1) != null && lp.t0 > t0 + (px.length - 1) * step && lp.t0 <= t1) {
      segs.at(-1).push([X(lp.t0), Y(lp.center[0])]);
      lastV = lp.center[0];
    }
    const line = segs.map((s) => `M${s.map((p) => p.join(' ')).join('L')}`).join('');
    const last = segs.length ? segs[segs.length - 1].at(-1) : null;

    // half-planes (cut at NOW under a projection, so the future sits on the bare well), then the minute grid
    const yl = ptb == null ? null : Y(ptb), washW = PJ && last ? last[0] : w;
    if (yl != null) {
      out.push(`<rect x="0" y="0" width="${washW}" height="${yl}" style="fill:var(--up-wash)"/>`,
        `<rect x="0" y="${yl}" width="${washW}" height="${r1(h - yl)}" style="fill:var(--down-wash)"/>`);
    }
    const len = t1 - t0, gs = len <= 400 ? 60 : len <= 1000 ? 300 : 900;
    for (let t = Math.ceil(t0 / gs) * gs; t < t1; t += gs) {
      if (t > t0) out.push(`<line x1="${X(t)}" x2="${X(t)}" y1="0" y2="${h}" style="stroke:var(--chart-grid);stroke-width:1"/>`);
    }

    // area between the index and the line: Up tint where the index is above it, Down tint below
    if (yl != null && segs.length) {
      const area = segs.map((s) => `M${s[0][0]} ${yl}L${s.map((p) => p.join(' ')).join('L')}L${s[s.length - 1][0]} ${yl}Z`).join('');
      out.push(`<clipPath id="${id}a"><rect x="0" y="0" width="${w}" height="${yl}"/></clipPath>`,
        `<clipPath id="${id}b"><rect x="0" y="${yl}" width="${w}" height="${r1(h - yl)}"/></clipPath>`,
        `<path d="${area}" clip-path="url(#${id}a)" style="fill:var(--up-tint)"/>`,
        `<path d="${area}" clip-path="url(#${id}b)" style="fill:var(--down-tint)"/>`);
    }

    // in-plot side labels and the price-to-beat line (its label and the scale go on top, after the aids)
    out.push(`<text x="6" y="12" style="${TEXT};font-weight:600;letter-spacing:.04em;fill:var(--up-text)">UP</text>`,
      `<text x="6" y="${h - 5}" style="${TEXT};font-weight:600;letter-spacing:.04em;fill:var(--down-text)">DOWN</text>`);
    let lineLabel = () => '', scale = '';
    if (yl != null) {
      out.push(`<line x1="0" x2="${w}" y1="${yl}" y2="${yl}" style="stroke:var(--chart-ref);stroke-width:1;stroke-dasharray:${projected ? '1.5 3' : '4 3'}"/>`);
      const label = `${projected ? '≈ ' : ''}${F.usd(ptb, ptb >= 10000 ? 0 : 2)}`;
      const end = last ? last[1] : yl;
      const below = (end < yl || yl < 14) && yl <= h - 14; // the side of the line away from where the index ends
      // at the left end once the index reaches the right end; at the right it takes the side of the line clear of the
      // projected path's close chip, and stops short of the path's end dot when that sits on the line
      const span = (b) => (b ? [yl + 1, yl + 14] : [yl - 15, yl - 1]), cut = ([a, b], [c, d]) => a < d && b > c;
      // on a card-colored plate (sized after render), so the index never runs through the text
      lineLabel = () => {
        let b = below, l = last && last[0] > w - 90, x = w - 6;
        if (!l && pChip) { // ok: inside the plot and off the chip (and, with d, off the end dot)
          const dot = [pEnd[1] - 5, pEnd[1] + 5], ok = (s, d) => (s ? yl <= h - 14 : yl >= 14) && !cut(span(s), pChip) && !(d && cut(span(s), dot));
          if (!ok(b, 1) && (ok(!b, 1) || !ok(b))) b = !b;
          if (!ok(b)) l = true;
          else if (cut(span(b), dot)) x = w - 16;
        }
        if (l) { // at the left end it takes the other side when only that one is clear of the wave disks and what is placed
          const at = (s) => [3, span(s)[0], 9 + tw(label, 6), span(s)[1]];
          if (hit(at(b), keep) && (b ? yl >= 14 : yl <= h - 14) && !hit(at(!b), keep)) b = !b;
        }
        return `<rect class="ll-b" rx="3" style="fill:var(--bg-1)"/><text class="ll" x="${l ? 6 : x}" y="${r1(b ? yl + 11 : yl - 4)}" text-anchor="${l ? 'start' : 'end'}" style="${TEXT};fill:var(--text-3)">${esc(label)}</text>`;
      };
      if (axis) { // each end of the engine's range, as a distance from the price to beat (not mirrored: aids widen one side)
        const sl = (y, v) => `<text x="${w - 6}" y="${y}" text-anchor="end" style="${TEXT};fill:var(--text-3)">${esc(F.gap(v - ptb, ptb))}</text>`;
        scale = [sl(12, yMax), sl(h - 5, yMin)].map((t) => (PJ ? `<g class="plate"><rect rx="2" style="fill:var(--aid-plate);fill-opacity:.92"/>${t}</g>` : t)).join('');
      }
    }

    // fills: buys are side triangles, sells are side rings, on the index at that time
    const marks = (chart.markers || []).map((m) => {
      const i = Math.max(0, Math.min(px.length - 1, Math.round((m.t - t0) / step)));
      let v = null;
      for (let d = 0; v == null && d < px.length; d++) v = px[i - d] ?? px[i + d] ?? null;
      return v == null ? null : { m, x: X(m.t), y: Math.min(h - 5, Math.max(5, Y(v))) };
    }).filter(Boolean);

    // ---------- reading aids (Waves and Project colors are tokens, set per theme) ----------
    const under = [], over = [], nx = last?.[0], ny = last?.[1], live = tag && !!last;
    const AF = 'font-family:var(--font-sans);font-variant-numeric:tabular-nums;font-weight:600';
    // boxes [x0, y0, x1, y1] the labels placed later (half-time, NOW, the pinned target label, the live chip, the price to
    // beat at the left end) stay off. keep: your fills, the close chip, the disks, the target label and what is placed;
    // edge: the labels along the top and bottom edges
    const keep = marks.map(({ x, y }) => [x - 6, y - 6, x + 6, y + 6]), edge = [[0, 0, 30, 16], [0, h - 16, 46, h]];
    const hit = (r, ...ls) => ls.some((l) => l.some((k) => r[0] < k[2] && r[2] > k[0] && r[1] < k[3] && r[3] > k[1]));
    // the first candidate inside the plot and off both lists, else the first off the hard one, else the first; it is kept
    const place = (cands, hard, soft) => {
      const ok = (c) => c[0] >= 2 && c[2] <= w - 2 && c[1] >= 1 && c[3] <= h - 1 && !hit(c, hard);
      const r = cands.find((c) => ok(c) && !hit(c, soft)) ?? cands.find(ok) ?? cands[0];
      keep.push(r);
      return r;
    };
    const tw = (s, k) => s.length * k; // text width before render: about 7px a character at 12px, 6.4px at 11px
    const M = (a) => `M${a.map((p) => p.join(' ')).join('L')}`;
    const tipAt = (t) => (t ? ` data-tip="${esc(t)}"` : ''); // no empty tip box when a text is missing
    const chip = (ax, y, anchor, txt, ink, edge) => `<g class="chip"><rect y="${r1(y)}" height="17" rx="3" style="fill:var(--aid-plate);fill-opacity:.92;stroke:${edge};stroke-opacity:.6"/>`
      + `<text x="${r1(ax)}" y="${r1(y + 12.5)}" text-anchor="${anchor}" style="${AF};font-size:12px;letter-spacing:.02em;fill:${ink}">${esc(txt)}</text></g>`;
    // wave legs, under the price line: the counted swings, then dashed from the last turn to the live dot
    if (WV) {
      const pv = WV.pivots.map((p) => [X(p.t), Y(p.px)]);
      under.push(`<path d="${M(pv)}" style="fill:none;stroke:var(--aid-wave);stroke-opacity:.9;stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round"/>`);
      if (last) { // the wave in progress carries its own tip ("Wave 5\nIn progress: …")
        const d = M([pv.at(-1), last]);
        under.push(`<g${tipAt(WV.tip.waves[WV.wave])}><path d="${d}" style="fill:none;stroke:var(--aid-wave);stroke-width:2;stroke-dasharray:4 3;stroke-linecap:round"/>`
          + `<path d="${d}" style="fill:none;stroke:transparent;stroke-width:8;pointer-events:stroke"/></g>`);
      }
    }
    // band (8 in 10 simulated paths), 8 of those paths faint, then the highlighted path. Only the edges and the path
    // carry tips: the band's area stays free for the chart's own hover readout.
    let pEnd = null, pChip = null; // pChip: the height the close chip takes at the right edge
    if (PJ) {
      const xs = PJ.center.map((_, i) => pX(i)), at = (a) => a.map((v, i) => [xs[i], Y(v)]);
      const band = `${M(at(PJ.hi))}L${at(PJ.lo).reverse().map((p) => p.join(' ')).join('L')}Z`;
      // the band and path lines take no hover (they cross the whole chart and covered it on stray mouse moves); the Project key's tip explains them
      const edge = (a) => `<path d="${M(at(a))}" style="fill:none;stroke:var(--aid-proj);stroke-opacity:.55;stroke-width:1.5;pointer-events:none"/>`;
      under.push(`<path d="${band}" style="fill:var(--aid-proj);fill-opacity:.15;pointer-events:none"/>`,
        ...PJ.paths.map((p) => `<path d="${M(at(p))}" style="fill:none;stroke:var(--aid-proj);stroke-opacity:.25;stroke-width:1;stroke-linejoin:round;pointer-events:none"/>`),
        edge(PJ.hi), edge(PJ.lo));
      // the highlighted path ends 8px in, so its end dot shows whole
      const kx = Math.max(0, w - 8 - px0) / Math.max(1, w - px0), c = PJ.center.map((v, i) => [r1(px0 + (xs[i] - px0) * kx), Y(v)]);
      const pathTip = esc(PJ.frozen ? TIP.frozen : aids.waves ? TIP.path : TIP.flat); // a locked path kept the count of its time
      pEnd = c.at(-1);
      under.push(`<g style="pointer-events:none"><path d="${M(c)}" style="fill:none;stroke:var(--aid-plate);stroke-width:4.5;stroke-linejoin:round;stroke-linecap:round"/>`
        + `<path d="${M(c)}" style="fill:none;stroke:var(--aid-proj);stroke-width:2.25;stroke-linejoin:round;stroke-linecap:round;pointer-events:none"/>`
        + `<circle cx="${pEnd[0]}" cy="${pEnd[1]}" r="4" style="fill:var(--aid-proj);stroke:var(--aid-plate);stroke-width:1.5"/></g>`);
      if (ptb != null) { // where the projected path ends, from the price to beat: below the dot, or above it near the
        // bottom scale label or when the dot is above the line while the line's label is at this end
        const right = yl != null && !(last && last[0] > w - 90);
        const above = right && pEnd[1] < yl ? pEnd[1] - 25 >= 16 : pEnd[1] + 8 > h - 36;
        const y = above ? pEnd[1] - 25 : Math.max(16, pEnd[1] + 8), txt = F.gap(PJ.close - ptb, ptb);
        pChip = [y, y + 17];
        keep.push([w - 18 - tw(txt, 7), y, w - 8, y + 17]);
        over.push(`<g data-tip="${pathTip}">${chip(w - 13, y, 'end', txt, 'var(--aid-proj)', 'var(--aid-proj)')}</g>`);
      }
    }
    // numbered disks off each counted turn (above a high, below a low), clear of your bets, the price-to-beat line and
    // each other. A disk never crosses the line from its turn: on the line it stays on its turn's side, 13 px off the
    // line while that is 10–25 px on its usual side, else it takes the turn's other side (30 px from the usual spot, so
    // clear of the line)
    if (WV) {
      const disks = [], lim = (v) => Math.min(h - 10, Math.max(10, v));
      for (const p of WV.pivots) {
        const x = X(p.t), y = Y(p.px), s = p.kind === 'high' ? -1 : 1; // s: the usual side, up for a high
        if (!p.label || x < 6 || x > w - 6) continue;
        const bad = (c) => yl != null && (Math.abs(c - yl) < 12.99 || (c - yl) * (y - yl) < 0), at = yl != null && (y < yl ? yl - 13 : yl + 13); // 12.99: float slack on 13
        let u = y + 15 * s;
        if (marks.some((k) => Math.hypot(k.x - x, k.y - u) < 25)) u += 6 * s;
        const ok = [lim(u), ...(at !== false && s * (at - y) >= 10 && s * (at - y) <= 25 && at === lim(at) ? [at] : []), lim(y - 15 * s)].filter((c) => !bad(c));
        // the first clear of the disks so far (13 px off the line however close to its turn comes last), else the one
        // farthest from the nearest disk
        const free = (c) => !hit([x - 10, c - 10, x + 10, c + 10], disks), room = (c) => Math.min(...disks.map((k) => Math.hypot(k[0] + 10 - x, k[1] + 10 - c)));
        const alt = [...ok, ...(at !== false && Math.abs(at - y) <= 25 && !bad(lim(at)) ? [lim(at)] : [])];
        const cy = r1(alt.find(free) ?? (alt.length ? alt.reduce((a, c) => (room(c) > room(a) ? c : a)) : lim(at))); // none allowed: the turn's side, squeezed
        disks.push([x - 10, cy - 10, x + 10, cy + 10]);
        keep.push(disks.at(-1));
        over.push(`<g${tipAt(WV.tip.waves[p.label])}><circle cx="${x}" cy="${cy}" r="9" style="fill:var(--aid-wave);stroke:var(--aid-plate);stroke-width:1.5"/>`
          + `<text x="${x}" y="${r1(cy + 4.2)}" text-anchor="middle" style="${AF};font-size:12px;font-weight:700;fill:var(--aid-plate)">${esc(p.label)}</text></g>`);
      }
    }
    if (scale) for (const [v, y] of [[yMax, 0], [yMin, h - 16]]) edge.push([w - 9 - tw(F.gap(v - ptb, ptb), 6), y, w, y + 16]);
    // the half-time line a locked projection starts from, and NOW (near the right edge its label moves left and down);
    // each label takes the first spot inside the plot clear of the wave disks and what is placed, else its usual one
    const lab = (x, y, t, end, f = 'var(--text-3)') => `<text x="${r1(x)}" y="${y}" text-anchor="${end ? 'end' : 'start'}" style="${AF};font-size:10.5px;letter-spacing:.12em;fill:${f}">${t}</text>`;
    const spot = (cands) => cands.find((r) => r[0] >= 2 && r[2] <= w - 2 && !hit(r, keep, edge)) ?? cands[0];
    if (PJ?.frozen && px0 < (nx ?? w) - 2) {
      const r = spot([[13, 1], [26, 1], [13, 0], [26, 0]].map(([y, left]) => (left ? [px0 - 80, y - 10, px0 + 2, y + 3] : [px0 - 2, y - 10, px0 + 80, y + 3])));
      const left = r[0] < px0 - 2;
      over.push(`<g data-tip="${esc(TIP.half)}"><path d="M${px0} 0V${h}" style="stroke:var(--aid-proj);stroke-opacity:.55;stroke-dasharray:2 3"/><path d="M${px0} 0V${h}" style="stroke:transparent;stroke-width:8;pointer-events:stroke"/>`
        + `${lab(left ? px0 - 5 : px0 + 5, r[1] + 10, 'HALF-TIME', left, 'var(--aid-proj)')}</g>`);
      edge.push(r);
      keep.push(r); // so the live chip stays off it too
    }
    let labB = 16; // where the labels along the top end
    if (live && (WV || PJ || on?.waves && aids)) {
      const far = nx > w - 110, row = (y, right, l = 32) => (right ? [nx + 4, y - 10, nx + 4 + l, y + 3] : [nx - 4 - l, y - 10, nx - 4, y + 3]);
      const ys = far ? [26, 39, 52] : [13, 26, 39]; // its usual side's first two rows, the other side's, then the third
      const r = spot([[0, !far], [1, !far], [0, far], [1, far], [2, !far], [2, far]].map(([i, right]) => row(ys[i], right)));
      const right = r[0] > nx, ly = r[1] + 10;
      over.push(`<path d="M${nx} 0V${h}" style="stroke:var(--text-3);stroke-opacity:.55;stroke-dasharray:2 3;pointer-events:none"/>${lab(right ? nx + 5 : nx - 5, ly, 'NOW', !right)}`);
      labB = ly + 3;
      edge.push(r);
      if (on?.waves && !aids.waves) { // on NOW's usual side, as it is that wide
        over.push(`<g data-tip="${esc(TIP.noCount)}">${lab(far ? nx - 5 : nx + 5, ly + 13, 'NO WAVE COUNT', far, 'var(--aid-wave)')}</g>`);
        labB += 13;
        edge.push(row(ly + 13, !far, 115));
      }
    }
    // the next wave's target box, from just past where NOW was when this count first showed it (drawing only: the count
    // and its target are the engine's) to the close; its label stays just past NOW; its outline and label carry the tip. A box off the
    // engine's range (plan §10: a box past BTC's 80% reach before the close drops out of it) is clipped at the plot edge; with
    // (almost) none of it in view, or too little for its own label clear of the scale label, its label is pinned to that
    // edge instead: "Wave 3 target: $259 above" (its near edge from the price to beat, like the scale labels). A box in view
    // but too thin or narrow for its label inside (often waves 4 and 5) has "Wave 4 target" just above or below it
    if (WV && live && w - 7 - nx > 4) {
      const Yr = (v) => ((yMax - v) / (yMax - yMin)) * h, y1 = Yr(WV.target[1]), y2 = Yr(WV.target[0]), bx = r1(nx + 6);
      const key = `${t1}|${WV.pivots[0]?.t}|${WV.wave}`;
      if (boxAt.get(svg)?.[0] !== key) boxAt.set(svg, [key, t0 + (nx / w) * (t1 - t0)]);
      const rx = Math.min(bx, r1(X(boxAt.get(svg)[1]) + 6));
      const v1 = Math.max(0, y1), v2 = Math.min(h, y2), m = (v1 + v2) / 2, lr = [bx + 3, m - 7, bx + 9 + tw(`WAVE ${WV.wave} TARGET`, 7.7), m + 9];
      const inBox = w - bx > 120 && v2 - v1 >= 16 && !hit(lr, edge), off = (y1 < 0 || y2 > h) && !inBox;
      const tip = esc(WV.tip.target);
      if (v2 > v1 || !off) { // the stroke on a cut side falls just outside the plot
        under.push(`<g data-tip="${tip}"><rect x="${rx}" y="${r1(Math.max(-2, y1))}" width="${r1(w - 1 - rx)}" height="${r1(Math.max(1, Math.min(h + 2, y2) - Math.max(-2, y1)))}" style="fill:var(--aid-wave);fill-opacity:${PJ ? 0 : 0.1};stroke:var(--aid-wave);stroke-opacity:.6;stroke-dasharray:4 3;pointer-events:stroke"/>`
          + (inBox ? `<g class="plate"><rect rx="2" style="fill:var(--aid-plate);fill-opacity:${PJ ? 0.85 : 0}"/><text x="${r1(bx + 6)}" y="${r1(m + 3.8)}" style="${AF};font-size:11px;letter-spacing:.1em;fill:var(--aid-wave)">WAVE ${esc(WV.wave)} TARGET</text></g>` : '') + '</g>');
        if (inBox) keep.push(lr);
      }
      // as far right (toward the box) as it fits, in one of the rows given (top first); off the edge labels and the live
      // dot, and off the line and the price-to-beat label where it can
      const pin = (txt, rows) => {
        const lw = tw(txt, 6.4) + 6, xs = [w - 3];
        for (let e = w - 19; e - lw >= 2; e -= 16) xs.push(e);
        const soft = [...keep, ...segs.flat().map(([x, y]) => [x - 1, y - 2, x + 1, y + 2]), ...(yl == null ? [] : [[0, yl - 15, 70, yl + 14], [w - 75, yl - 15, w, yl + 14]])];
        const [, y0, x1] = place(xs.flatMap((e) => rows.map((y) => [e - lw, y, e, y + 15])), [...edge, [nx - 6, ny - 6, nx + 6, ny + 6]], soft);
        over.push(`<g data-tip="${tip}"><g class="plate"><rect rx="2" style="fill:var(--aid-plate);fill-opacity:.92"/><text x="${r1(x1 - 3)}" y="${r1(y0 + 11.5)}" text-anchor="end" style="${AF};font-size:11px;letter-spacing:.02em;fill:var(--aid-wave)">${esc(txt)}</text></g></g>`);
      };
      if (off) { // in the edge row (the range's padding keeps the line out of it) or the next row in
        const top = y1 + y2 < h;
        pin(`Wave ${WV.wave} target${ptb == null ? '' : `: ${F.gap(WV.target[top ? 0 : 1] - ptb, ptb)}`}`, top ? [1, labB + 1] : [h - 16, h - 33]);
      } else if (!inBox) pin(`Wave ${WV.wave} target`, [v1 - 16, v2 + 1]);
    }
    const grp = (a) => (dim && a.length ? `<g style="opacity:.4">${a.join('')}</g>` : a.join(''));

    // index line (a stale feed dims it), then the aids drawn over it, then the labels on top
    const op = dim ? 'opacity:.4;' : '';
    out.push(grp(under), `<path d="${line}" style="${op}fill:none;stroke:var(--chart-line);stroke-width:1.5;stroke-linejoin:round;stroke-linecap:round"/>`);
    if (last && !(live && ptb != null)) out.push(`<circle cx="${last[0]}" cy="${last[1]}" r="2.5" style="${op}fill:var(--chart-line)"/>`);
    out.push(grp(over), lineLabel(), scale);
    // your fills on top of every aid, with a halo when aids are drawn
    const halo = WV || PJ ? 'stroke:var(--aid-plate);stroke-width:3;paint-order:stroke;stroke-linejoin:round' : 'stroke:var(--bg-1);stroke-width:1';
    for (const { m, x, y } of marks) {
      const c = `var(--${m.side}-solid)`;
      const mark = m.kind === 'sell'
        ? `<circle cx="${x}" cy="${y}" r="3.5" style="fill:var(--bg-1);stroke:${c};stroke-width:1.5"/>`
        : m.side === 'up'
          ? `<path d="M${x} ${y - 4}L${x + 4} ${y + 3}L${x - 4} ${y + 3}Z" style="fill:${c};${halo}"/>`
          : `<path d="M${x - 4} ${y - 3}L${x + 4} ${y - 3}L${x} ${y + 4}Z" style="fill:${c};${halo}"/>`;
      out.push(`<g class="mk" data-tip="${esc(markTip(m))}"><circle cx="${x}" cy="${y}" r="9" style="fill:transparent"/>${mark}</g>`);
    }
    // live chip: how far BTC is from the price to beat right now ("$57 below"; +/− is kept for money), above-right of
    // the live dot, inside the plot; nudged up or down to stay off what is kept, then moved to the past side of the dot
    if (live && ptb != null) { // the live dot and its chip
      const g = lastV - ptb, k = g >= 0 ? 'up' : 'down', txt = F.gap(g, ptb), cw = tw(txt, 7) + 10;
      // a live band starts at the dot, so the chip rises clear of it; a locked one is wide here and stays behind the chip
      const near = PJ && !PJ.frozen ? PJ.hi.map((_, i) => i).filter((i) => Math.abs(pX(i) - nx) <= 50) : [];
      if (near.length) keep.push([nx, Math.min(...near.map((i) => Y(PJ.hi[i]))), nx + 50, Math.max(...near.map((i) => Y(PJ.lo[i])))]);
      const base = Math.min(ny - 41, ...near.map((i) => Y(PJ.hi[i]) - 21)), nudge = [0, -8, 8, -16, 16, -24, 24, -32, 32];
      const at = (right, y) => (right ? [nx + 6, y, nx + 6 + cw, y + 17] : [nx - 6 - cw, y, nx - 6, y + 17]);
      const sides = [[true, [base]], [false, [ny - 41, ny + 24]]];
      if (nx >= w - 80) sides.reverse();
      // below the labels along the top (as before) and above those along the bottom
      const [x0, y] = place(sides.flatMap(([r, ys]) => ys.flatMap((b) => nudge.map((d) => at(r, b + d)))), [[0, 0, w, labB], [0, h - 17, w, h]], keep);
      const right = x0 > nx;
      out.push(`<g style="${op}">${chip(right ? nx + 11 : nx - 11, Math.max(2, Math.min(h - 19, y)), right ? 'start' : 'end', txt, `var(--${k}-text)`, `var(--${k}-solid)`)}</g>`,
        `<circle cx="${nx}" cy="${ny}" r="4" style="${op}fill:var(--chart-line);stroke:var(--aid-plate);stroke-width:1.5"/>`);
    }
    svg.innerHTML = out.join('');
    for (const t of svg.querySelectorAll('.ll, .chip text, .plate text')) { // plates sized to their text; chips keep their height
      const b = t.getBBox(), r = t.previousElementSibling, chipped = t.parentNode.classList.contains('chip');
      for (const [a, v] of chipped ? [['x', b.x - 5], ['width', b.width + 10]] : [['x', b.x - 3], ['y', b.y - 1], ['width', b.width + 6], ['height', b.height + 2]]) r.setAttribute(a, r1(v));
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

  globalThis.pmhChart = Object.freeze({ knockout, lockIn, steady });
})();
