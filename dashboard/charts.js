// Hand-written SVG charts for the dashboard (D1). Each chart takes opts with a pixel `width` and returns an <svg>.
// Colors come from classes in dashboard.css (tokens only); hatches are per-chart <pattern>s.
// Hovers: marks carry data-tip text (first line = heading), shown by the hover card in app.js.

const { fmt } = globalThis;
const NS = 'http://www.w3.org/2000/svg';
let uid = 0;

export function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) el.setAttribute(k, v);
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}

const root = (width, height, label) => s('svg', { class: 'chart', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });

// 45° fee hatch: --chart-fee, 1.5px lines 5px apart.
function hatch(svg) {
  const id = `pmh-hatch-${++uid}`, [gap, w, color] = [5, 1.5, 'var(--chart-fee)'];
  svg.append(s('defs', {}, s('pattern', { id, width: gap, height: gap, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
    s('rect', { width: w, height: gap, style: `fill:${color}` }))));
  return `fill:url(#${id})`;
}

// Redraws draw(width) into box whenever its width changes; {height: true} calls draw(width, height) and redraws when
// either changes (for a chart that fills a box sized by CSS).
export function fit(box, draw, { height = false } = {}) {
  let key = '';
  // redraw on the next frame: a redraw inside the callback can resize the box again ("ResizeObserver loop" error)
  const ro = new ResizeObserver(() => requestAnimationFrame(() => {
    if (!box.isConnected) return ro.disconnect();
    const cw = Math.floor(box.clientWidth), ch = Math.floor(box.clientHeight), k = height ? `${cw}x${ch}` : `${cw}`;
    if (cw && (!height || ch) && k !== key) { key = k; box.replaceChildren(height ? draw(cw, ch) : draw(cw)); }
  }));
  ro.observe(box);
  return box;
}

// Round tick values covering [lo, hi].
function ticks(lo, hi, n = 4) {
  const raw = (hi - lo || 1) / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((x) => x >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Number(v.toFixed(10)));
  return out;
}
const yMoney = (v, step) => fmt.money(v, { dp: Math.abs(step) >= 1 ? 0 : 2 });
const txt = (x, y, text, cls, anchor = 'start') => s('text', { x, y, class: cls, 'text-anchor': anchor, 'dominant-baseline': 'middle' }, text);
const hLine = (x1, x2, y, cls) => s('line', { x1, x2, y1: y, y2: y, class: cls });

function yAxis(svg, yt, Y, x1, x2, fmtY) {
  const step = yt[1] - yt[0] || 1;
  for (const v of yt) svg.append(hLine(x1, x2, Y(v), v === 0 ? 'zero' : 'gl'), txt(x1 - 8, Y(v), fmtY(v, step), 'ax', 'end'));
}

// Last 7 trading days as bars, today's slot (last) outlined even at 0. kind: money (diverging, money color) | fee
// (hatched) | loss (with a line at `limit`) | count. No axis; hovering a day's slot shows "{labels[i]}" over "{format(v)}".
export function dayStrip({ values, kind, limit, labels = [], format = (v) => fmt.money(v), width, height = 28 }) {
  const svg = root(width, height, `${kind} by day, last ${values.length} trading days`);
  const slots = 7, gap = 4, bw = (width - gap * (slots - 1)) / slots, n = Math.min(values.length, slots);
  const vals = values.slice(-n), fee = kind === 'fee' && hatch(svg);
  let y0 = height, scale;
  if (kind === 'money') {
    const pos = Math.max(0, ...vals), neg = Math.max(0, ...vals.map((v) => -v)), tot = pos + neg || 1;
    y0 = (height * pos) / tot; scale = height / tot;
    svg.append(hLine(0, width, Math.round(y0) + 0.5, 'zero'));
  } else scale = height / (Math.max(...vals, limit ?? 0) || 1);
  vals.forEach((v, i) => {
    const x = (slots - n + i) * (bw + gap), hgt = v ? Math.max(1, Math.abs(v) * scale) : 0;
    const y = kind === 'money' && v < 0 ? y0 : y0 - hgt;
    const cls = kind === 'money' ? (v > 0 ? 'bar-gain' : 'bar-loss') : kind === 'loss' ? 'bar-loss' : kind === 'count' ? 'bar-count' : null;
    svg.append(s('g', { 'data-tip': `${labels[i + values.length - n] ?? ''}\n${format(v)}` },
      s('rect', { x, y: 0, width: bw, height, class: 'slot' }), // hover target, also for a 0 bar
      s('rect', { x, y, width: bw, height: hgt, class: cls, style: fee || null })));
  });
  svg.append(s('rect', { x: (slots - 1) * (bw + gap) + 0.5, y: 0.5, width: bw - 1, height: height - 1, class: 'today' }));
  if (kind === 'loss' && limit) svg.append(hLine(0, width, Math.round(height - limit * scale) + 0.5, 'limit'));
  return svg;
}

// P&L curve: points = stats.curve() (cumulative gross/net/fees by completion time t, ms), drawn in trading time: a gap
// over 30 min between points takes 12px, marked by a dashed line. Gross faint dotted, net solid, both as steps; a point
// with p.dot (a tag key) gets a .tagdot.tag-{dot} on the net line. The totals live in the card header, not on the chart. xUnit 'hour' | 'day'
// picks the labels (session start times and whole hours, or the date at each new day's first session).
// onHover({point, x, y} | null) for the page's hover card.
const GAP_MS = 30 * 60e3, GAP_PX = 12, PAD_MS = 5 * 60e3;
export function lineChart({ width, height, points, xUnit = 'hour', onHover }) {
  const svg = root(width, height, 'Cumulative P&L before and after fees');
  const m = { l: 52, r: 16, t: 12, b: 28 }, W = width - m.l - m.r, H = height - m.t - m.b;
  // sessions, each widened by PAD_MS (half before its first point) so a one-bet session still has a width
  const runs = [];
  points.forEach((p, i) => { if (!i || p.t - points[i - 1].t > GAP_MS) runs.push({ t0: p.t, t1: p.t }); runs.at(-1).t1 = p.t; });
  const k = (W - GAP_PX * (runs.length - 1)) / runs.reduce((a, r) => a + r.t1 - r.t0 + PAD_MS, 0);
  runs.reduce((x, r) => { r.x = x; return x + (r.t1 - r.t0 + PAD_MS) * k + GAP_PX; }, m.l);
  const X = (t) => { const r = runs.findLast((q) => q.t0 <= t) ?? runs[0]; return r.x + (t - r.t0 + PAD_MS / 2) * k; };
  const pts = [{ t: runs[0].t0 - PAD_MS / 2, gross: 0, net: 0, fees: 0 }, ...points], last = pts.at(-1);
  const ys = pts.flatMap((p) => [p.gross, p.net]);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = (hi - lo || 1) * 0.1; lo -= pad; hi += pad;
  const Y = (v) => m.t + ((hi - v) / (hi - lo)) * H;
  yAxis(svg, ticks(lo, hi, 5), Y, m.l, m.l + W, yMoney);

  const xt = [];
  runs.forEach((r, i) => {
    if (i) svg.append(s('line', { x1: r.x - GAP_PX / 2, x2: r.x - GAP_PX / 2, y1: m.t, y2: m.t + H, class: 'sep' }));
    if (xUnit === 'hour') {
      xt.push([X(r.t0), fmt.clock(r.t0)]);
      for (let t = Math.ceil(r.t0 / 3600e3) * 3600e3; t <= r.t1; t += 3600e3) xt.push([X(t), fmt.clock(t).replace(':00', '')]);
    } else if (!i || fmt.date(r.t0) !== fmt.date(runs[i - 1].t0)) xt.push([X(r.t0), fmt.date(r.t0)]);
  });
  let lastX = -Infinity; // labels at least 72px apart
  for (const [x, label] of xt.sort((a, b) => a[0] - b[0])) {
    if (x - lastX < 72) continue;
    lastX = x;
    svg.append(s('line', { x1: x, x2: x, y1: m.t + H, y2: m.t + H + 4, class: 'gl' }), txt(x, m.t + H + 16, label, 'ax', 'middle'));
  }

  const corners = (key) => {
    const out = [];
    pts.forEach((p, i) => { if (i) out.push([X(p.t), Y(pts[i - 1][key])]); out.push([X(p.t), Y(p[key])]); });
    out.push([m.l + W, Y(last[key])]);
    return out;
  };
  const d = (c) => `M${c.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}`;
  const g = corners('gross'), n = corners('net');
  // net split at $0 so a theme can color it by sign: each copy is clipped to its side of the zero line
  const y0 = Math.min(m.t + H, Math.max(m.t, Y(0))), clip = (id, y, h) => s('clipPath', { id }, s('rect', { x: 0, y, width, height: Math.max(0, h) }));
  const up = `pmh-up-${++uid}`, dn = `pmh-dn-${uid}`;
  svg.append(
    s('defs', {}, clip(up, 0, y0), clip(dn, y0, height - y0)),
    s('path', { d: `${d(g)}L${d([...n].reverse()).slice(1)}Z`, class: 'fee-area' }), // what fees cost: the band between the lines
    s('path', { d: d(g), class: 'line-gross' }),
    s('path', { d: d(n), class: 'line-net pos', 'clip-path': `url(#${up})` }),
    s('path', { d: d(n), class: 'line-net neg', 'clip-path': `url(#${dn})` }),
    ...points.filter((p) => p.dot).map((p) => s('circle', { cx: X(p.t), cy: Y(p.net), r: 4.5, class: `tagdot tag-${p.dot}` })));

  if (onHover && points.length) {
    const guide = s('line', { y1: m.t, y2: m.t + H, class: 'guide', visibility: 'hidden' });
    const dot = s('circle', { r: 4, class: 'hover-dot', visibility: 'hidden' });
    const hit = s('rect', { x: m.l, y: m.t, width: W, height: H, class: 'hit' });
    hit.addEventListener('pointermove', (e) => {
      const p = points.reduce((a, b) => (Math.abs(X(b.t) - e.offsetX) < Math.abs(X(a.t) - e.offsetX) ? b : a));
      const x = X(p.t), y = Y(p.net);
      guide.setAttribute('x1', x); guide.setAttribute('x2', x); dot.setAttribute('cx', x); dot.setAttribute('cy', y);
      guide.setAttribute('visibility', 'visible'); dot.setAttribute('visibility', 'visible');
      onHover({ point: p, x, y });
    });
    hit.addEventListener('pointerleave', () => { guide.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); onHover(null); });
    svg.append(guide, dot, hit);
  }
  return svg;
}

// Grouped bars around a zero line. groups: [{label, bars: [{value, kind: 'money'|'fee'}], tick?, tip?}]; hovering
// anywhere in a group's column shows its tip.
// money bars take the money color of their sign, fee bars the fee hatch (pass fees as negative values: money lost).
// Bars are 40% of the day slot, 16–40px; `tick` draws a 2px line across the group at that value (the day's net).
export function barChart({ width, height, groups }) {
  const svg = root(width, height, 'Bars by day');
  const m = { l: 52, r: 8, t: 8, b: 28 }, W = width - m.l - m.r, H = height - m.t - m.b;
  const vals = groups.flatMap((g) => [...g.bars.map((b) => b.value), ...(g.tick != null ? [g.tick] : [])]);
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const pad = (hi - lo || 1) * 0.08; lo -= pad; hi += pad;
  const Y = (v) => m.t + ((hi - v) / (hi - lo)) * H;
  yAxis(svg, ticks(lo, hi, 4), Y, m.l, m.l + W, yMoney);
  const fee = hatch(svg), gw = W / (groups.length || 1), every = Math.max(1, Math.ceil(56 / gw));
  groups.forEach((g, i) => {
    const bw = Math.min(Math.max(16, gw * 0.4), 40, (gw - 4) / g.bars.length), inner = bw * g.bars.length, gx = m.l + i * gw + (gw - inner) / 2;
    const col = s('g', { 'data-tip': g.tip }, s('rect', { x: m.l + i * gw, y: m.t, width: gw, height: H, class: 'slot' }));
    g.bars.forEach((b, j) => {
      const y = Y(Math.max(0, b.value)), hgt = Math.abs(Y(b.value) - Y(0));
      col.append(s('rect', { x: gx + j * bw, y, width: Math.max(1, bw - 1), height: Math.max(b.value ? 1 : 0, hgt),
        class: b.kind === 'fee' ? null : b.value > 0 ? 'bar-gain' : 'bar-loss', style: b.kind === 'fee' ? fee : null }));
    });
    if (g.tick != null) col.append(s('rect', { x: gx - 3, y: Y(g.tick) - 1, width: inner + 5, height: 2, class: 'net-tick' }));
    svg.append(col);
    if (i % every === 0) svg.append(txt(m.l + i * gw + gw / 2, m.t + H + 16, g.label, 'ax', 'middle'));
  });
  return svg;
}

// Price scatter on x = 0–100¢ (values in $). points [{x, y, tip}] (y above yMax: a half-dot on the top edge, counted
// in a "+N above" label),
// curve(x) → y as a line (hover: curveTip), band {x0, x1, label, tip} shaded, ref {y, label, tip} as a dashed line.
// y is a fraction shown as %.
export function scatter({ width, height, points, curve, curveTip, band, ref, yMax }) {
  const svg = root(width, height, 'Fee share of the stake by entry price');
  const m = { l: 44, r: 16, t: 12, b: 28 }, W = width - m.l - m.r, H = height - m.t - m.b;
  const X = (x) => m.l + x * W, Y = (y) => m.t + (1 - Math.min(y, yMax) / yMax) * H;
  if (band) svg.append(s('rect', { x: X(band.x0), y: m.t, width: X(band.x1) - X(band.x0), height: H, class: 'band', 'data-tip': band.tip }),
    s('text', { x: X(band.x0) + 8, y: m.t + 14, class: 'ax', 'data-tip': band.tip }, band.label));
  yAxis(svg, ticks(0, yMax, 4), Y, m.l, m.l + W, (v) => fmt.pct(v));
  for (const c of [0, 0.25, 0.5, 0.75, 1]) svg.append(txt(X(c), m.t + H + 16, fmt.cents(c, { dp: 0 }), 'ax', 'middle'));
  if (ref) svg.append(hLine(m.l, m.l + W, Y(ref.y), 'ref'), s('line', { x1: m.l, x2: m.l + W, y1: Y(ref.y), y2: Y(ref.y), class: 'hit-line', 'data-tip': ref.tip }),
    s('text', { x: m.l + W, y: Y(ref.y) - 6, class: 'ax', 'text-anchor': 'end', 'data-tip': ref.tip }, ref.label));
  if (curve) {
    const c = Array.from({ length: 101 }, (_, i) => [X(i / 100), Y(curve(i / 100))]), d = `M${c.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}`;
    svg.append(s('path', { d, class: 'curve' }), s('path', { d, class: 'hit-line', 'data-tip': curveTip }));
  }
  const above = points.filter((p) => p.y > yMax).length;
  for (const p of points) {
    svg.append(p.y > yMax ? s('path', { d: `M${X(p.x) - 2.5},${m.t}a2.5,2.5 0 0 0 5,0Z`, class: 'pt', 'data-tip': p.tip })
      : s('circle', { cx: X(p.x), cy: Y(p.y), r: 2.5, class: 'pt', 'data-tip': p.tip }));
  }
  if (above) svg.append(s('text', { x: m.l + W, y: m.t - 4, class: 'ax', 'text-anchor': 'end', 'data-tip': `${above} ${above === 1 ? 'bet' : 'bets'} above the chart\nFees over ${fmt.pct(yMax)} of the stake, so drawn as half-dots on the top edge.` }, `+${above} above`));
  return svg;
}

// Grid of labelled cells. rows/cols: [{key, label, tip?}]; cell(row, col) → null | {text, sub, tip?}; fillOf(cell) →
// {cls: 'neg' | 'pos' | '', t: 0–1, deep: bool, dashed: bool} (ui.js heat()). onCell(row, col, cell) makes cells buttons.
// Hover: a cell's tip, else "{row} · {col}" over its text; an empty cell shows emptyText.
export function heatmap({ rows, cols, cell, fillOf, width, cellH = 56, labelW = 88, headH = 24, gap = 4, onCell, selected, emptyText = 'No data' }) {
  const cw = (width - labelW - gap * (cols.length - 1)) / cols.length, height = headH + rows.length * (cellH + gap) - gap;
  const svg = root(width, height, 'Heatmap');
  const tipped = (el, tip) => { if (tip) el.setAttribute('data-tip', tip); return el; };
  cols.forEach((c, j) => svg.append(tipped(txt(labelW + j * (cw + gap) + cw / 2, headH / 2, c.label, 'ax head', 'middle'), c.tip)));
  rows.forEach((r, i) => {
    const y = headH + i * (cellH + gap);
    svg.append(tipped(txt(0, y + cellH / 2, r.label, 'row-label'), r.tip));
    cols.forEach((c, j) => {
      const v = cell(r, c), x = labelW + j * (cw + gap);
      if (!v) return void svg.append(s('rect', { x, y, width: cw, height: cellH, rx: 4, class: 'cell-none', 'data-tip': `${r.label} · ${c.label}\n${emptyText}` }));
      const f = fillOf(v), sel = selected && selected.row === r.key && selected.col === c.key;
      const g = s('g', { class: ['cell', onCell && 'click', sel && 'sel', f.deep && !f.dashed && 'deep', f.cls].filter(Boolean).join(' '), 'data-tip': v.tip ?? `${r.label} · ${c.label}\n${v.text}${v.sub ? ` · ${v.sub}` : ''}` },
        s('rect', { x, y, width: cw, height: cellH, rx: 4, class: f.dashed ? 'cell-hollow' : 'cell-base' }),
        f.cls && !f.dashed && s('rect', { x, y, width: cw, height: cellH, rx: 4, class: `heat-fill ${f.cls}`, style: `--t:${f.t.toFixed(3)}` }),
        s('text', { x: x + cw / 2, y: y + cellH / 2 - (v.sub ? 7 : 0), class: 'cell-text num', 'text-anchor': 'middle', 'dominant-baseline': 'middle' }, v.text),
        v.sub && s('text', { x: x + cw / 2, y: y + cellH / 2 + 11, class: 'cell-sub num', 'text-anchor': 'middle', 'dominant-baseline': 'middle' }, v.sub),
        sel && s('rect', { x: x + 0.75, y: y + 0.75, width: cw - 1.5, height: cellH - 1.5, rx: 4, class: 'cell-sel' }));
      if (onCell) {
        g.setAttribute('tabindex', '0'); g.setAttribute('role', 'button');
        g.setAttribute('aria-label', `${r.label}, ${c.label}: ${v.text}${v.sub ? `, ${v.sub}` : ''}`);
        g.addEventListener('click', () => onCell(r, c, v));
        g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onCell(r, c, v); } });
      }
      svg.append(g);
    });
  });
  return svg;
}

// One 10px histogram per row of seconds between bets: 30s bins over 0–max (longer gaps in the last bin), bars in the
// row's class, the median as a 2×14px tick. rows: [{label, values: sec[], median, cls}]
export function gapHist({ width, rows, max = 600, bin = 30, rowH = 24, labelW = 84 }) {
  const axisH = 18, height = rows.length * rowH + axisH, n = max / bin;
  const svg = root(width, height, 'Seconds between bets'), W = width - labelW - 8, X = (v) => labelW + (Math.min(v, max) / max) * W, bw = W / n;
  rows.forEach((r, i) => {
    const base = i * rowH + rowH / 2 + 5, counts = Array(n).fill(0);
    for (const v of r.values) counts[Math.min(n - 1, Math.floor(v / bin))]++;
    const top = Math.max(...counts, 1);
    svg.append(txt(0, base - 5, r.label, 'row-label'), hLine(labelW, labelW + W, base + 0.5, 'gl'));
    // each non-empty bin is hoverable over the full bar height, so a 1-bet bar is not a 1px target
    counts.forEach((c, j) => c && svg.append(s('g', { 'data-tip': `${c} ${c === 1 ? 'bet' : 'bets'} ${r.label}\nPlaced ${j === n - 1 ? `${j * bin}s or more` : `${j * bin}–${(j + 1) * bin}s`} after the previous bet ended` },
      s('rect', { x: X(j * bin), y: base - 12, width: bw, height: 13, class: 'slot' }),
      s('rect', { x: X(j * bin) + 0.5, y: base - (c / top) * 10, width: bw - 1, height: (c / top) * 10, class: r.cls }))));
    if (r.median != null) svg.append(s('rect', { x: X(r.median) - 2, y: base - 12, width: 4, height: 14, class: 'tick-median', 'data-tip': `Median wait ${r.label}: ${Math.round(r.median)}s\nHalf your bets ${r.label} came sooner than this.` }));
  });
  for (let m = 0; m <= max / 60; m += 2) svg.append(txt(X(m * 60), rows.length * rowH + axisH / 2 + 2, m ? `${m}m` : '0', 'ax', 'middle'));
  return svg;
}

// Average width of one character of an axis label in the current theme (px); 7 (the widest theme font) with no layout.
function axChar(sample, size) {
  const t = s('text', { class: 'ax', style: size ? `font-size:${size}px` : null }, sample);
  const probe = s('svg', { class: 'chart', style: 'position:absolute;visibility:hidden' }, t);
  document.body.append(probe);
  const w = t.getComputedTextLength();
  probe.remove();
  return w ? w / sample.length : 7;
}

// Stats slices: net after fees per slice from a zero line, the part lost to fees striped inside each loss bar (at its
// outer end), the value above or below the bar, the label and "N bets" under it. Slices under minN bets are faded,
// empty ones grey. slices: [{n, net, fees}] (engine/stats.js slicesBy); tips[i] per slice; onSlice(i) makes bars clickable.
export function sliceBars({ width, height = 240, slices, labels, tips = [], values = true, minN = 20, onSlice }) {
  const svg = root(width, height, 'Net after fees by slice');
  if (onSlice) svg.setAttribute('role', 'group'); // role img would hide the clickable bars from screen readers
  const m = { l: 44, r: 8, t: 18, b: 44 }, W = width - m.l - m.r, H = height - m.t - m.b, gw = W / (slices.length || 1);
  const vals = slices.filter((x) => x.n).map((x) => x.net);
  // narrow slots (laptop widths): whole-dollar values and bare counts beside a "bets" row label, so neighbors never
  // overlap (widths from character counts at the theme's measured axis font: Obsidian's mono is about 25% wider)
  const mc = axChar('−$1,234.56'), bc = axChar('1234 bets', 11);
  const tight = slices.some((x) => x.n && Math.max(fmt.money(x.net).length * mc, `${x.n} bets`.length * bc) + 4 > gw);
  const val = (v) => fmt.money(v, tight ? { dp: 0 } : undefined);
  const lo = Math.min(0, ...vals) * 1.12, hi = Math.max(0, ...vals) * 1.12 || 1;
  const Y = (v) => m.t + ((hi - v) / (hi - lo || 1)) * H;
  yAxis(svg, ticks(lo, hi, 4), Y, m.l, m.l + W, yMoney);
  const id = `pmh-feepart-${++uid}`; // light stripes over the loss color (--on-strong: white in every theme)
  svg.append(s('defs', {}, s('pattern', { id, width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
    s('rect', { width: 1.5, height: 4, class: 'fee-stripe' }))));
  const bw = Math.min(56, gw * 0.6);
  slices.forEach((sl, i) => {
    const x = m.l + i * gw + (gw - bw) / 2, cx = x + bw / 2, click = onSlice && sl.n > 0;
    const g = s('g', { 'data-tip': tips[i], class: click ? 'click' : null, tabindex: click ? 0 : null, role: click ? 'button' : null },
      s('rect', { x: m.l + i * gw, y: m.t, width: gw, height: height - m.t, class: 'slot' }));
    if (sl.n) {
      const y0 = Y(0), y1 = Y(sl.net), y = Math.min(y0, y1), hh = Math.max(1, Math.abs(y1 - y0));
      const bar = s('g', { class: sl.n < minN ? 'thin' : null }, s('rect', { x, y, width: bw, height: hh, class: sl.net < 0 ? 'bar-loss' : 'bar-gain' }));
      if (sl.net < 0 && sl.fees > 0) { const fh = Math.min(hh, (sl.fees / -sl.net) * hh); bar.append(s('rect', { x, y: y + hh - fh, width: bw, height: fh, rx: 3, fill: `url(#${id})`, class: 'fee-part' })); }
      g.append(bar);
      if (values) g.append(s('text', { x: cx, y: sl.net < 0 ? y + hh + 12 : y - 6, class: 'ax', 'text-anchor': 'middle', style: 'fill:var(--text-2)' }, val(sl.net)));
    }
    // inline fills: the themes' .chart .ax rule outranks any class here
    g.append(s('text', { x: cx, y: m.t + H + 20, class: 'ax', 'text-anchor': 'middle', style: sl.n ? null : 'fill:var(--text-off)' }, labels[i]),
      sl.n ? s('text', { x: cx, y: m.t + H + 35, class: 'ax', 'text-anchor': 'middle', style: 'font-size:11px;fill:var(--text-3)' }, tight ? sl.n : `${sl.n} ${sl.n === 1 ? 'bet' : 'bets'}`) : null);
    if (click) {
      g.setAttribute('aria-label', `${labels[i]}: ${fmt.money(sl.net)}, ${sl.n} ${sl.n === 1 ? 'bet' : 'bets'}`);
      g.addEventListener('click', () => onSlice(i));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSlice(i); } });
    }
    svg.append(g);
  });
  if (tight && vals.length) svg.append(s('text', { x: m.l - 8, y: m.t + H + 35, class: 'ax', 'text-anchor': 'end', style: 'font-size:11px;fill:var(--text-3)' }, 'bets'));
  return svg;
}

// Underwater strip: how far the running total sat below its best at each trading day's end (values = [[day, v ≤ 0]]
// from betStats().uw), as an area hanging from a zero line, with a dot at the lowest day.
export function underwater({ width, height = 28, values }) {
  const svg = root(width, height, 'How far below your best total you were each day');
  svg.append(hLine(0, width, 1, 'zero'));
  const lo = Math.min(0, ...values.map((x) => x[1]));
  if (!values.length || lo === 0) return svg;
  const n = values.length, X = (i) => (n > 1 ? (i / (n - 1)) * width : width), Y = (v) => 1 + (v / lo) * (height - 4);
  const k = values.findIndex((x) => x[1] === lo);
  svg.append(s('path', { d: `M0 1${values.map((x, i) => `L${X(i).toFixed(1)} ${Y(x[1]).toFixed(1)}`).join('')}L${width} 1Z`, class: 'uw-area' }),
    s('circle', { cx: X(k), cy: Y(lo), r: 3, class: 'uw-low' }));
  return svg;
}
