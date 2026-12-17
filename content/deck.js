// BetterBet deck (plan §2.5–2.6, §3.5, §4, §10, §11): one 720–896×416 plate above Polymarket's chart (which moves down below it), in the panel's
// theme (Instrument as approved in docs/v2-mocks/deck.js). Three cells: BTC order book (Coinbase and Kraken waiting
// orders over time, the book now), Reading, Big trades. Classic script: content script on polymarket.us, plain
// <script> on extension pages (dev/deck.html).
//   globalThis.pmhDeck.create(hostEl, {onFold, onOpen, mode = 'open', theme = 'frost'}) -> {update(d | null),
//     setPalette('default'|'pm'), setTheme('frost'|'obsidian'|'instrument'|'classic'), setFold(folded, reason),
//     setLost(bool), setLabel(text), destroy()}
// It draws the engine's deck message `d` (plan §3.5) and computes no domain numbers: only layout (rows in view, ticks,
// bar widths). Read-only: nothing here places orders. mount() at the end runs only on polymarket.us: the 'deck' port,
// the fold state, the palette, the theme and the placement over the chart.
(() => {
  const F = globalThis.fmt;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const tip = (t) => ` data-tip="${esc(t)}"`;
  const usd = (v) => (v >= 999.5e3 ? `$${(v / 1e6).toFixed(1)}M` : v >= 999.5 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`);
  const dol = (v) => `$${Math.round(v).toLocaleString('en-US')}`;
  const px$ = (p) => Math.round(p).toLocaleString('en-US');
  const pc = (x) => `${Math.round(x * 100)}%`;
  const c0 = (x) => F.cents(x, { dp: 0 }); // whole cents
  const VENUE = { coinbase: 'Coinbase', kraken: 'Kraken', both: 'Coinbase and Kraken' };

  // book geometry: heat | price axis | now, inside a 440×282 plot at 896 wide; the heat (HW = width − 548, 172–348 px)
  // takes all the slack of a narrower deck (plan §10)
  const MIN_W = 720, MAX_W = 896, NW = 42, AX = 42, PH = 282, WH = 10;
  // heat ramps, one per theme: a haze for ordinary depth, blue where it thickens; no amber (the market's). The per-frame
  // P20–P98 scale (plan §2.5) puts real cells at t ≈ .47 median, .72 P80, .8 P90, .9 P95, .98 P98 (deck-fixture and B1's
  // real message, rows in view), so the stops sit there. Instrument keeps r6-deck.png's heat colors at those percentiles
  // (pixel blue 37 · 64 · 83 · 98 · 112); the other dark themes start from their own well, Frost runs from its light
  // well to a deep blue. more: the word the book tip uses for the end with more dollars; op: the NOW bars' faintest
  // opacity (Frost keeps every bar at full strength so each clears 3:1 on its light card).
  const LOOK = {
    instrument: { more: 'brighter', op: 0.5, stops: [[0, [10, 16, 34]], [0.47, [10, 17, 37]], [0.65, [12, 22, 51]], [0.72, [13, 27, 64]], [0.8, [15, 34, 83]], [0.9, [17, 42, 98]], [0.98, [20, 49, 112]], [1, [27, 74, 160]]] },
    classic: { more: 'brighter', op: 0.5, stops: [[0, [13, 14, 18]], [0.47, [13, 15, 22]], [0.65, [13, 20, 38]], [0.72, [13, 25, 53]], [0.8, [14, 32, 73]], [0.9, [16, 40, 91]], [0.98, [19, 48, 107]], [1, [26, 74, 158]]] },
    obsidian: { more: 'brighter', op: 0.5, stops: [[0, [21, 22, 26]], [0.47, [21, 23, 29]], [0.65, [21, 27, 42]], [0.72, [21, 32, 56]], [0.8, [22, 39, 75]], [0.9, [24, 47, 93]], [0.98, [27, 55, 109]], [1, [36, 82, 160]]] },
    frost: { more: 'darker', op: 1, stops: [[0, [221, 228, 240]], [0.47, [214, 222, 237]], [0.65, [194, 208, 235]], [0.72, [172, 192, 232]], [0.8, [140, 168, 226]], [0.9, [100, 134, 214]], [0.98, [62, 98, 198]], [1, [30, 62, 166]]] },
  };
  const lerp = (S, t) => { for (let i = 1; i < S.length; i++) if (t <= S[i][0]) { const [a, ca] = S[i - 1], [b, cb] = S[i], k = (t - a) / (b - a); return ca.map((c, j) => c + (cb[j] - c) * k); } return S.at(-1)[1]; };
  // the legend swatch: the ramp from the median cell (t .47) to the top
  const swatch = (S) => `linear-gradient(90deg, ${S.filter(([t]) => t >= 0.47).map(([t, c]) => `rgb(${c.join(' ')}) ${Math.round(((t - 0.47) / 0.53) * 100)}%`).join(', ')})`;
  // NOW bar lengths: the same percentiles mapped back to the mock's own t (r6: a few bars, full length only at wall size,
  // which is t = 1 since b ≥ W_min), so the column shows where the book is thick rather than a full ladder
  const TM = [[0, [0]], [0.47, [0]], [0.65, [0.09]], [0.72, [0.16]], [0.8, [0.25]], [0.9, [0.33]], [0.98, [0.38]], [1, [1]]];

  const since = (t) => `since ${F.clock(t * 1000)}`;
  const TIPS = {
    deck: 'BetterBet deck\nSits above Polymarket\'s chart, which moves down below it. Fold it to bring their chart back up.',
    // who: the venues live now, as the book's meta names them (VENUE.both when both or neither are, or after the close);
    // more: 'brighter' on the dark themes, 'darker' on Frost
    book: (who, more) => `BTC order book\nEach cell is the dollars of BTC orders waiting at that price at that moment on ${who}; ${more} means more. Sell orders sit above BTC, buy orders below, and a bar marks one big amount that stayed.`,
    unwatched: 'Not watched yet\nThe order book is recorded only while a deck is open on screen. No public history exists before then.',
    now: (ok, closed) => (closed ? (ok ? 'Order book at close\nDollars waiting at each price when the window closed: sell orders above BTC, buy orders below.' : 'Order book at close\nNo fresh order book was recorded at the close.')
      : ok ? 'Order book now\nDollars waiting at each price right now: sell orders above BTC, buy orders below.' : 'Order book now\nNo fresh order book in the last 9 seconds.'),
    ptb: (p, final) => `Price to beat${final ? '' : ', not final yet'}\n$${p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${final ? '' : ' so far'}. BTC must finish above it for Up to win.`,
    btc: (v, closed) => `BTC ${closed ? 'at close' : 'now'}\n$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    // clip: when watching began, for a wall already there then (its real start is unknown). Only walls still waiting
    // (b ≥ now) are drawn, so "to now" is always true; a closed window's walls run to the close.
    wall: (w, btc, ptb, clip, closed) => `${w.side === 'bid' ? 'Buy' : 'Sell'} wall · $${px$(w.p)}\n${usd(w.usd)} waiting${VENUE[w.venue] ? ` on ${VENUE[w.venue]}` : ''} ${ptb != null && (w.p - btc) * (w.p - ptb) < 0 ? 'between BTC and the price to beat' : w.p < btc ? 'below BTC' : 'above BTC'} ${clip != null ? `since watching began at ${F.clock(clip * 1000)}` : since(w.a)}. The bar runs from then to ${closed ? 'the close' : 'now'}.`,
    finish: 'Reading\nThe chance each side wins from the four lines below alone, without the market\'s odds. Each line counts as much as it has called past windows, relearned after every window BetterBet watches.',
    // apart: how the needle's side did in past windows when the needle and the market were as far apart as now (history.js
    // fitReading record), shown from the 30 windows the Track record also waits for
    gauge: (f) => `Reading: ${f.side === 'down' ? 'Down' : 'Up'} ${f.score}%\nThe needle is the lines' chance; the tick is the market's${f.market == null ? ', which has no odds right now.' : ` ${pc(f.market)}.`}${
      f.apart?.n >= 30 && f.apart.won != null && f.market != null ? ` When the needle sat ${f.apart.lo >= 0.1 ? '10 or more points' : f.apart.lo >= 0.05 ? '5 to 10 points' : 'under 5 points'} from the market in past windows, the side it rated higher (${(f.score / 100 >= f.market) === (f.side === 'up') ? 'Up' : 'Down'} now) won ${pc(f.apart.won)}; the market had given it ${pc(f.apart.market)}.`
        : f.learned ? ` Learned from ${f.learned.windows.toLocaleString('en-US')} past windows${f.learned.live ? `, ${f.learned.live.toLocaleString('en-US')} of them watched by you` : ''}.` : ''}`,
    value: (v) => `Worth vs cost\nThe market's odds, moved as far as the lines have earned in past windows, value a ${v.side === 'up' ? 'Up' : 'Down'} share at ${c0(v.worth)}. Buying one now costs ${c0(v.cost)}: the ask plus the fee.`,
    record: (r) => (r.n >= r.need
      ? `Track record\nWith ${r.at}, in ${r.n} past windows, the reading picked the winner ${pc(r.right)} of the time. The market's favorite won ${pc(r.market)}.`
      : `Track record\nEach window is graded with ${r.at}. The record shows once ${r.need} windows are graded; ${r.n} so far.`),
    bt: 'Big trades\n$50 or more in this window\'s Up and Down shares, newest first. A bar on the left marks $200 or more; a band marks $500, $1,000 and $2,500 or more, stronger as the trade grows (filled for a buy, outlined for a sell). Polymarket\'s trade feed misses 10–32% of trading.',
  };

  // Classic (tokens only) is the base; each theme restyles the same parts after the panel in that theme
  // (content/themes/*.css), with the tokens of dashboard/themes/<theme>.css. Geometry is the same in every theme.
  // --dk-* are the deck's own: what the svg marks and the gauge draw with, so each theme can set them.
  const CSS = `
  :host { display: block; width: 896px; }
  .dk { position: relative; width: 100%; height: 416px; border-radius: 12px; background: var(--bg-0); box-shadow: 0 0 0 1px var(--line), 0 12px 30px rgba(0,0,0,.45); font-family: var(--font-sans); color: var(--text-1); -webkit-font-smoothing: antialiased;
    --dk-cap: var(--font-sans); --dk-num: var(--font-sans); --dk-up: var(--up-solid); --dk-down: var(--down-solid);
    --dk-mk: var(--aid-wave); --dk-mk-hi: var(--aid-wave-hi); --dk-glow: none;
    --dk-ink: var(--text-1); --dk-dot: #fff; --dk-ring: #0e0e10; --dk-halo: rgba(0,0,0,.8); --dk-ref: var(--chart-ref); --dk-start: rgba(255,255,255,.2);
    --dk-track: #0e0e10; --dk-mid: var(--line-strong); --dk-rule: var(--line-subtle); --dk-sw: rgba(255,255,255,.14);
    --dk-wall-bid: #3dd68c; --dk-wall-ask: #f2555a; --dk-wall-op: .42; --dk-well: transparent; --dk-well-r: 0; }
  .dk.col { height: 48px; }
  .dk.col .scr { display: none; }
  .hd { height: 40px; display: flex; align-items: center; gap: 12px; padding: 0 8px 0 16px; }
  .hd b { flex: none; font: 600 15px/20px var(--font-sans); color: var(--text-1); cursor: help; }
  .hd span { font: 500 12px/16px var(--font-sans); color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hd .sp { flex: 1; }
  .ck { flex: none; width: 28px; height: 26px; border: 0; border-radius: 6px; display: grid; place-items: center; color: var(--text-2); background: none; cursor: pointer; }
  .ck:hover { color: var(--text-1); background: var(--bg-2); }
  .ck[hidden] { display: none; }
  .dk.col .ck svg { transform: rotate(180deg); }
  .ck:focus-visible, .lnk:focus-visible { outline: 2px solid var(--focus-color); outline-offset: 2px; }
  .scr { position: absolute; left: 8px; right: 8px; top: 40px; bottom: 8px; border-radius: 10px; padding: 10px; display: grid; grid-template-columns: minmax(0, 1fr) 168px 212px; gap: 10px; }
  .scr > .one { grid-column: 1 / -1; align-self: center; text-align: center; font-size: 13px; line-height: 20px; color: var(--text-3); }
  .cell { position: relative; border-radius: 8px; padding: 10px; background: var(--bg-1); min-width: 0; }
  .cell .one { margin-top: 4px; font-size: 12.5px; line-height: 18px; color: var(--text-3); }
  .lnk { margin-top: 6px; padding: 0; border: 0; background: none; font: inherit; color: var(--text-1); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
  .ttl { position: relative; height: 16px; margin-bottom: 8px; display: flex; align-items: center; gap: 8px; font: 600 11px/16px var(--dk-cap); letter-spacing: .06em; text-transform: uppercase; color: var(--text-2); white-space: nowrap; }
  .ttl .m { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--text-3); }
  .ttl [data-tip] { cursor: help; }
  .colh { position: absolute; top: 0; display: flex; justify-content: center; font: 600 10.5px/16px var(--dk-cap); letter-spacing: .08em; color: var(--text-3); } /* "AT CLOSE" overhangs both sides evenly */
  /* heat legend: the theme's ramp, less to more; render() drops "$ waiting", then the whole legend, before the meta is cut */
  .lg { flex: none; margin-left: auto; display: flex; align-items: center; gap: 4px; font-size: 10px; letter-spacing: .04em; color: var(--text-3); }
  .lg .lw { margin-right: 4px; }
  .lg i { width: 26px; height: 8px; border-radius: 2px; box-shadow: inset 0 0 0 1px var(--dk-sw); }
  .ttl[data-lg="1"] .lw, .ttl[data-lg="0"] .lg { display: none; }
  /* book */
  .plot { position: relative; height: ${PH}px; }
  .plot canvas, .plot svg { position: absolute; top: 0; }
  .plot canvas { border-radius: var(--dk-well-r); background: var(--dk-well); }
  .ax, .tax span { font: 500 10.5px/1 var(--dk-num); font-variant-numeric: tabular-nums; color: var(--text-3); }
  .ax { position: absolute; left: 0; transform: translateY(-50%); }
  .ax.now, .ax.ptb { left: -4px; padding: 2px 4px; border-radius: 3px; font-weight: 700; color: var(--text-1); cursor: help; }
  .ax.now { color: var(--bg-0); background: var(--text-1); }
  .ax.ptb { padding: 1px 3px; border: 1px dashed var(--dk-ref); }
  .tax { position: relative; height: 18px; }
  .tax span { position: absolute; top: 5px; transform: translateX(-50%); }
  /* finish */
  .fin { display: flex; flex-direction: column; }
  .gauge { display: block; margin: 0 auto; overflow: visible; cursor: help; }
  .score { text-align: center; font: 600 26px/30px var(--font-sans); color: var(--down-text); }
  .score.up { color: var(--up-text); }
  .mk { display: flex; align-items: center; justify-content: center; gap: 6px; height: 18px; font: 600 12px/1 var(--font-sans); color: var(--dk-mk-hi); }
  .mk i { width: 3px; height: 12px; border-radius: 1px; background: var(--dk-mk); }
  .val { text-align: center; height: 18px; font: 500 12px/18px var(--font-sans); color: var(--text-2); white-space: nowrap; cursor: help; }
  .val b { font-weight: 600; color: var(--text-1); }
  .val.gain b { color: var(--gain); }
  .val.loss b { color: var(--loss); }
  .why { margin-top: 12px; border-top: 1px solid var(--dk-rule); }
  .why div { display: flex; align-items: center; gap: 6px; height: 27px; font-size: 12.5px; color: var(--text-2); border-bottom: 1px solid var(--dk-rule); cursor: help; }
  .why svg { flex: none; }
  .why div > span:not(.fig) { white-space: nowrap; }
  .why .fig { margin-left: auto; font-size: 11px; font-weight: 600; color: var(--text-1); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .why .fig.up { color: var(--up-text); }
  .why .fig.down { color: var(--down-text); }
  .rec { margin-top: auto; white-space: nowrap; font: 500 11px/17px var(--font-sans); letter-spacing: -.01em; color: var(--text-3); cursor: help; }
  .rec b { color: var(--text-1); font-weight: 600; }
  /* big trades */
  .bt { display: flex; flex-direction: column; contain: size; overflow: hidden; } .bt > * { flex: none; } /* the book sets the row's height; a whale card pushes older trades out of view */
  /* Whales signal: four short lines on the side's fill; the disagree state is three lines, outlined in warn */
  .wh { flex: none; margin: -2px -4px 8px; padding: 6px 8px; border-radius: 6px; border: 1px solid transparent; cursor: help; font-size: 12px; line-height: 17px; color: var(--text-2); }
  .wh.sig[data-s="up"] { background: color-mix(in srgb, var(--dk-up) 16%, transparent); border-color: color-mix(in srgb, var(--dk-up) 55%, transparent); }
  .wh.sig[data-s="down"] { background: color-mix(in srgb, var(--dk-down) 16%, transparent); border-color: color-mix(in srgb, var(--dk-down) 55%, transparent); }
  .wh.mix { border-color: color-mix(in srgb, var(--warn) 60%, transparent); }
  .wl { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .wl + .wl:not(.wh-h) { margin-top: 2px; }
  .wh-h, .mix .wl { white-space: nowrap; }
  .mix .wl .wq { white-space: normal; color: var(--text-3); }
  .wl .wt { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .wl .wt b { color: var(--text-1); font-weight: 700; }
  .wh-h { height: 22px; justify-content: space-between; }
  .wh .a { color: var(--text-3); font: 500 11px/1 var(--dk-cap); }
  .wgo { display: inline-flex; align-items: center; gap: 6px; font: 700 15px/1 var(--dk-cap); letter-spacing: .04em; text-transform: uppercase; color: var(--text-1); }
  .ws { display: inline-flex; align-items: center; gap: 3px; font-weight: 700; }
  .ws.up { color: var(--up-text); } .ws.down { color: var(--down-text); }
  .wk { font: 700 11px/16px var(--dk-cap); letter-spacing: .06em; text-transform: uppercase; color: var(--warn); }
  .r { display: grid; grid-template-columns: 22px 10px minmax(0, 1fr) 26px 46px; align-items: center; column-gap: 6px; height: 22px; padding: 0 8px 0 4px; margin: 0 -4px; font-size: 12.5px; font-variant-numeric: tabular-nums; cursor: help; }
  .r + .r { margin-top: 2px; }
  .r svg { display: block; }
  .r .a { text-align: right; color: var(--text-3); font: 500 11px/1 var(--dk-cap); white-space: nowrap; }
  .r .v { white-space: nowrap; overflow: hidden; color: var(--text-2); }
  .r .v b { font-weight: 600; }
  .r .p { text-align: right; color: var(--text-3); }
  .r .d { text-align: right; color: var(--text-2); font-weight: 500; }
  .r.big { box-shadow: inset 2px 0 0 var(--dk-mk); }
  .r.big .d { color: var(--text-1); font-weight: 700; }
  /* size bands, $500 / $1,000 / $2,500 or more (TIERS) in the traded side's color: filled for a buy, outlined for a sell */
  .r[data-s="up"] { --bs: var(--dk-up); } .r[data-s="down"] { --bs: var(--dk-down); }
  .r.t1 { --bf: 13%; --br: 50%; } .r.t2 { --bf: 24%; --br: 80%; } .r.t3 { --bf: 44%; --br: 100%; }
  .r.t1, .r.t2, .r.t3 { border-radius: 3px; }
  .r.tb { background: color-mix(in srgb, var(--bs) var(--bf), transparent); }
  .r.ts { box-shadow: inset 2px 0 0 var(--dk-mk), inset 0 0 0 1.5px color-mix(in srgb, var(--bs) var(--br), transparent); }
  .r.t3 .d { font-weight: 800; }
  /* on a fill the quiet text steps up (on the two stronger ones all of it goes to ink, the band showing the side) to stay
     readable at 4.5:1 */
  .r.tb.t1 { --text-3: var(--text-2); }
  .r.tb.t2, .r.tb.t3 { --text-3: var(--text-1); --text-2: var(--text-1); --up-text: var(--text-1); --down-text: var(--text-1); }
  .up { color: var(--up-text); } .down { color: var(--down-text); }
  .tip { position: absolute; z-index: 10; max-width: 250px; padding: 8px 10px; border-radius: 6px; white-space: pre-line; font-size: 12px; line-height: 17px; color: var(--text-1); background: var(--bg-3); box-shadow: inset 0 0 0 1px var(--line-strong), 0 8px 20px rgba(0,0,0,.45); pointer-events: none; }
  .tip.list { max-width: 330px; } /* a tip that lists figures line by line (Whales): each line on one line */
  .tip::first-line { font-weight: 600; color: var(--text-1); }

  /* Instrument: the approved r6 plate. A machined light plate with an engraved title, a gunmetal screen, dark glass cells */
  .dk[data-theme="instrument"] { border-radius: 14px; background: var(--i-plate); box-shadow: var(--i-plate-shadow);
    --dk-cap: var(--font-cond); --dk-num: var(--font-cond); --dk-mk: #ffb321; --dk-mk-hi: #ffd27a; --dk-glow: drop-shadow(0 0 3px rgba(255,179,33,.8));
    --dk-ink: #f4f6fa; --dk-ring: #0b0e15; --dk-halo: rgba(4,8,18,.8); --dk-ref: rgba(237,238,240,.7); --dk-start: rgba(255,255,255,.22);
    --dk-track: #0b0e15; --dk-mid: #3a4152; --dk-rule: rgba(255,255,255,.06); }
  [data-theme="instrument"] .hd b { font: 700 18px/1 var(--font-cond); letter-spacing: .06em; text-transform: uppercase; color: #1f2635; text-shadow: 0 1px 0 rgba(255,255,255,.9); }
  [data-theme="instrument"] .hd span { font: 600 12px/1 var(--font-cond); letter-spacing: .06em; color: #566074; }
  [data-theme="instrument"] .ck { border-radius: 7px; color: #d6dbe5; background: var(--i-key); box-shadow: var(--i-key-shadow); }
  [data-theme="instrument"] .ck:hover { color: #fff; }
  [data-theme="instrument"] .scr { background: linear-gradient(180deg, #232939, #181c29); box-shadow: inset 0 0 0 1px #0b0e15, inset 0 14px 20px -12px rgba(0,0,0,.85); }
  [data-theme="instrument"] .cell { border-radius: 6px; background: #121624; box-shadow: inset 0 0 0 1px rgba(255,255,255,.04); }
  [data-theme="instrument"] .ttl { font-size: 11.5px; letter-spacing: .12em; }
  [data-theme="instrument"] .ttl .m { letter-spacing: .08em; }
  [data-theme="instrument"] .colh { letter-spacing: .12em; }
  [data-theme="instrument"] .ax, [data-theme="instrument"] .tax span { font-size: 11px; }
  [data-theme="instrument"] .ax.now { color: #0d1018; }
  [data-theme="instrument"] .score { font: 700 28px/30px var(--font-cond); letter-spacing: .03em; }
  [data-theme="instrument"] .mk, [data-theme="instrument"] .val { font-family: var(--font-cond); letter-spacing: .05em; }
  [data-theme="instrument"] .mk i { box-shadow: 0 0 4px rgba(255,179,33,.7); }
  [data-theme="instrument"] .why div { border-bottom-color: rgba(255,255,255,.04); }
  [data-theme="instrument"] .rec { font-family: var(--font-cond); font-size: 12px; letter-spacing: .02em; }
  [data-theme="instrument"] .r .a { font-size: 11.5px; }
  [data-theme="instrument"] .tip { color: var(--text-2); background: linear-gradient(180deg, #262c3c, #1d2232); box-shadow: inset 0 0 0 1px #0b0e15, inset 0 0 0 2px rgba(255,255,255,.08), 0 10px 24px rgba(0,0,0,.5); }

  /* Obsidian: a charcoal plate lit from the top left, raised slabs, the heat in a pressed well, figures in mono */
  .dk[data-theme="obsidian"] { border-radius: 22px; box-shadow: inset 1px 1px 0 rgba(255,255,255,.06), 0 0 0 1px rgba(0,0,0,.55), 0 16px 40px rgba(0,0,0,.5);
    background: radial-gradient(520px 420px at 16% 0%, rgba(80,86,96,.3), transparent 62%), radial-gradient(480px 560px at 92% 100%, rgba(0,0,0,.34), transparent 65%), linear-gradient(165deg, #26292d 0%, #222428 38%, #1c1d20 75%, #18191b 100%);
    --dk-num: var(--ob-mono); --dk-glow: drop-shadow(0 0 3px rgba(232,212,74,.55)); --dk-ring: #151619; --dk-track: #151619; --dk-mid: #3a3d44;
    --dk-rule: rgba(255,255,255,.05); --dk-wall-bid: #38d892; --dk-wall-ask: #ff5a5f; --dk-wall-op: .45; --dk-well: #17181b; --dk-well-r: 10px; }
  [data-theme="obsidian"] .hd b { font-weight: 700; letter-spacing: -.01em; }
  [data-theme="obsidian"] .hd span { font-family: var(--ob-mono); font-size: 11px; letter-spacing: -.02em; }
  [data-theme="obsidian"] .ck { border-radius: 9px; background: var(--ob-knob); box-shadow: var(--ob-raise-sm); }
  [data-theme="obsidian"] .ck:hover { background: var(--ob-knob-hi); }
  [data-theme="obsidian"] .cell { border-radius: 16px; background: var(--ob-surf); box-shadow: inset 1px 1px 0 rgba(255,255,255,.07), -3px -3px 8px rgba(255,255,255,.022), 5px 7px 14px rgba(0,0,0,.5); }
  [data-theme="obsidian"] .ttl { font-size: 10.5px; font-weight: 700; letter-spacing: .09em; }
  [data-theme="obsidian"] .colh { font-weight: 700; letter-spacing: .09em; }
  [data-theme="obsidian"] .ax, [data-theme="obsidian"] .tax span { font-size: 10px; letter-spacing: -.02em; }
  [data-theme="obsidian"] .ax.now { color: #1c1d21; }
  [data-theme="obsidian"] .score { font-weight: 800; letter-spacing: -.03em; text-shadow: 0 0 18px color-mix(in srgb, currentColor 45%, transparent); }
  [data-theme="obsidian"] .mk { font-weight: 700; }
  [data-theme="obsidian"] .r .p, [data-theme="obsidian"] .r .d { font-family: var(--ob-mono); font-size: 11.5px; letter-spacing: -.03em; }
  [data-theme="obsidian"] .tip { border-radius: 11px; background: var(--ob-surf); box-shadow: var(--ob-raise-md); }

  /* Frost: a light frosted plate, raised slabs, the heat in a light well; ink lines, darker side and wall shades for 3:1 */
  .dk[data-theme="frost"] { color-scheme: light; border-radius: 26px; box-shadow: 0 0 0 1px rgba(255,255,255,.6), 0 14px 34px rgba(20,30,60,.35);
    background: radial-gradient(420px 340px at 0% -6%, rgba(255,255,255,.9), transparent 70%), radial-gradient(520px 620px at 110% 40%, rgba(188,208,244,.35), transparent 70%), radial-gradient(420px 360px at 30% 108%, rgba(255,255,255,.55), transparent 70%), linear-gradient(160deg, #e8eff9 0%, #dfe7f4 48%, #d6e0f0 100%);
    --dk-up: color-mix(in srgb, var(--up-solid) 55%, var(--up-text)); --dk-down: color-mix(in srgb, var(--down-solid) 55%, var(--down-text));
    --dk-mk: #665c00; --dk-mk-hi: #544c00; --dk-ink: #1f2b45; --dk-dot: #1f2b45; --dk-ring: #fff; --dk-halo: rgba(255,255,255,.85); --dk-ref: #4a5877; --dk-start: rgba(31,43,69,.35);
    --dk-track: #cdd7e7; --dk-mid: #a7b5cc; --dk-rule: rgba(130,152,194,.3); --dk-sw: rgba(31,43,69,.2);
    --dk-wall-bid: #067a48; --dk-wall-ask: #c4283e; --dk-wall-op: .85; --dk-well: #dbe3ef; --dk-well-r: 10px; }
  [data-theme="frost"] .hd b { font-size: 16px; font-weight: 500; color: var(--fr-ink); }
  [data-theme="frost"] .ck { width: 26px; border-radius: 50%; background: var(--fr-surf-btn); box-shadow: var(--fr-raise-xs); }
  [data-theme="frost"] .ck:hover { color: var(--fr-ink); background: linear-gradient(145deg, #f8fafe, #e6edf7); }
  [data-theme="frost"] .cell { border-radius: 16px; background: var(--fr-surf); box-shadow: -4px -4px 10px var(--fr-sl), 5px 6px 13px var(--fr-sd), inset 1px 1px 0 rgba(255,255,255,.75); }
  [data-theme="frost"] .ttl { letter-spacing: .08em; color: var(--fr-label); }
  [data-theme="frost"] .ttl .m { letter-spacing: .04em; }
  [data-theme="frost"] .colh { letter-spacing: .1em; color: var(--fr-label); }
  [data-theme="frost"] .score { font-weight: 500; }
  [data-theme="frost"] .tip { border-radius: 12px; background: var(--bg-4); box-shadow: var(--fr-raise-sm); }`;

  // σ$ per √second from the line's own 60 s moves: only a fallback for a message with no `sigma` (plan §10)
  function sigmaOf(line) {
    let s = 0, n = 0;
    for (let i = 0, j = 0; i < line.length; i++) {
      while (j < line.length && line[j][0] < line[i][0] + 60) j++;
      if (j < line.length && line[j][0] - line[i][0] <= 62) { s += (line[j][1] - line[i][1]) ** 2; n++; }
    }
    return n ? Math.sqrt(s / n / 60) : 0;
  }

  // per-frame geometry: time across HW px, the spec's lo/hi rule for the rows in view (plan §3.5), with the engine's σ$
  function frameOf(d, cols, HW) {
    const B = d.book, start = d.start, T_LO = -B.lead, T_HI = Math.max(d.now - start, T_LO + B.col);
    const line = (d.px || []).filter(([t, p]) => t - start >= T_LO && Number.isFinite(p));
    const btc = line.at(-1)?.[1];
    if (btc == null) return null;
    const reach = 1.25 * (d.sigma ?? sigmaOf(line)) * Math.sqrt(Math.max(0, d.end - d.now));
    const ps = line.map((p) => p[1]).concat(d.ptb ?? []);
    const lo = Math.floor((Math.min(btc - reach, ...ps) - 12) / B.row) * B.row;
    const hi = Math.max(lo + 8 * B.row, Math.ceil((Math.max(btc + reach, ...ps) + 12) / B.row) * B.row);
    const nr = Math.round((hi - lo) / B.row), r0 = Math.round(lo / B.row) - B.base; // visible row j is band row r0 + j
    const X = (s) => ((s - T_LO) / (T_HI - T_LO)) * HW, Y = (p) => ((hi - p) / (hi - lo)) * PH;
    // only walls still waiting are drawn: bookView sets b = now for those, an ended one has b < now (canceled walls never
    // reach here), so no tip says "to now" for a wall that has gone
    const walls = (B.walls || []).filter((w) => w.b >= d.now && w.p > lo && w.p < hi);
    return { B, start, T_LO, T_HI, line, btc, lo, hi, nr, r0, X, Y, walls, cols, HW, rowH: PH / nr, rowY: (j) => Y(lo + (j + 1) * B.row) };
  }

  function paintHeat(cv, f, stops) {
    const g = cv.getContext('2d'), { cols, nr, B, HW } = f, n = cols.length, sc = f.B.scale;
    g.clearRect(0, 0, cv.width, cv.height);
    if (!n || !sc || !(sc.b > sc.a)) return;
    const lg = (v) => clamp(Math.log(Math.max(v, 1) / sc.a) / Math.log(sc.b / sc.a), 0, 1);
    const off = document.createElement('canvas');
    off.width = n; off.height = nr;
    const img = off.getContext('2d').createImageData(n, nr);
    cols.forEach((col, x) => {
      if (!col) return; // not watched: left see-through
      const h = Array.from({ length: nr }, (_, j) => col[f.r0 + j] ?? 0), t = B.t0 + x * B.col;
      // a wall fills the two rows either side of its price; the bar draws it, so the heat there shows the haze around it
      for (const w of f.walls) { const k = Math.round(w.p / B.row) - f.r0 - B.base; if (t >= w.a && t < w.b && k >= 2 && k + 1 < nr) h[k - 1] = h[k] = (h[k - 2] + h[k + 1]) / 2; }
      h.forEach((v, j) => img.data.set([...lerp(stops, lg(v)), 255], ((nr - 1 - j) * n + x) * 4));
    });
    off.getContext('2d').putImageData(img, 0, 0);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(off, 0, 0, (f.X(f.T_LO + n * B.col) / HW) * cv.width, cv.height);
  }

  // ---------------- BTC book ----------------
  function bookCell(d, f, closed, look) {
    const { B, X, Y, btc, lo, hi, nr, r0, rowY, rowH, HW } = f, x0a = HW + 8, x0n = x0a + AX;
    // one venue down halves the picture: say so where the meta sits, and in the tips
    const cb = d.feeds?.coinbase === 'live', kr = d.feeds?.kraken === 'live', who = closed || cb === kr ? VENUE.both : cb ? VENUE.coinbase : VENUE.kraken;
    const pts = f.line.map(([t, p], i) => `${i && t - f.line[i - 1][0] > 6 ? 'M' : i ? 'L' : 'M'}${X(t - f.start).toFixed(1)} ${Y(p).toFixed(1)}`).join('');
    const yb = d.ptb != null ? Y(d.ptb) : null, ny = Y(btc), ptbTip = d.ptb != null ? TIPS.ptb(d.ptb, d.ptbFinal) : '', nowTip = TIPS.now(!!B.now, closed), bookTip = TIPS.book(who, look.more);
    const vis = (rows) => Array.from({ length: nr }, (_, j) => rows?.[r0 + j] ?? 0);
    const lgN = B.scale ? (v) => lerp(TM, clamp(Math.log(Math.max(v, 1) / B.scale.a) / Math.log(B.scale.b / B.scale.a), 0, 1))[0] : () => 0;
    // columns from before the feeds opened (or while they were down): see-through, with their own tip
    let gaps = '';
    for (let i = 0; i < f.cols.length;) {
      if (f.cols[i]) { i++; continue; }
      const a = i; while (i < f.cols.length && !f.cols[i]) i++;
      const xa = X(f.T_LO + a * B.col), xb = Math.min(HW, X(f.T_LO + i * B.col));
      gaps += `<rect${tip(TIPS.unwatched)} x="${xa.toFixed(1)}" y="0" width="${(xb - xa).toFixed(1)}" height="${PH}" style="fill:transparent;cursor:help"/>`;
    }
    const i0 = f.cols.findIndex(Boolean), watched = i0 > 0 ? B.t0 + i0 * B.col : null;
    const wall = (w) => {
      const xa = clamp(X(w.a - f.start), 0, HW), xb = clamp(X(w.b - f.start), 0, HW), y = Y(w.p);
      return `<g${tip(TIPS.wall(w, btc, d.ptb, watched != null && w.a <= watched + B.col ? watched : null, closed))} style="cursor:help"><rect x="${xa.toFixed(1)}" y="${(y - WH / 2).toFixed(1)}" width="${Math.max(2, xb - xa).toFixed(1)}" height="${WH}" rx="2" style="fill:var(--dk-wall-${w.side === 'ask' ? 'ask' : 'bid'});fill-opacity:var(--dk-wall-op)"/></g>`;
    };
    // the window start, the price to beat, the walls, BTC with a halo, the live dot, in the theme's --dk-* colors. The svg
    // covers the heat canvas, so it carries the book's tip; the gaps, walls and price to beat inside it keep their own
    const svg = `<svg width="${HW}" height="${PH}" style="left:0"${tip(bookTip)}>${gaps}`
      + `<path d="M${X(0).toFixed(1)} 0V${PH}" style="stroke:var(--dk-start);stroke-dasharray:1 3"/>`
      + (yb != null ? `<g${tip(ptbTip)} style="cursor:help"><path d="M0 ${yb.toFixed(1)}H${HW}" style="stroke:transparent;stroke-width:8"/><path d="M0 ${yb.toFixed(1)}H${HW}" style="stroke:var(--dk-ref);stroke-width:1;stroke-dasharray:5 4"/></g>` : '')
      + f.walls.map(wall).join('')
      + `<path d="${pts}" style="fill:none;stroke:var(--dk-halo);stroke-width:4;stroke-linejoin:round"/>`
      + `<path d="${pts}" style="fill:none;stroke:var(--dk-ink);stroke-width:1.6;stroke-linejoin:round"/>`
      + `<circle cx="${Math.min(HW - 1, X(f.line.at(-1)[0] - f.start)).toFixed(1)}" cy="${ny.toFixed(1)}" r="3.5" style="fill:var(--dk-dot);stroke:var(--dk-ring);stroke-width:1.5"/></svg>`;
    // book now: sell orders in Down's color, buy orders in Up's; bars under 15% of the longest are left out
    const bid = vis(B.now?.bid), ask = vis(B.now?.ask), nw = bid.map((v, j) => (v + ask[j] ? 2 + lgN(v + ask[j]) * (NW - 2) : 0)), nmax = Math.max(0, ...nw);
    let now = `<svg width="${NW}" height="${PH}" style="left:${x0n}px"${tip(nowTip)}>`;
    nw.forEach((w, j) => {
      if (w <= 2 || w < nmax * 0.15) return; // 2px: at or under the median, not a thick row
      const t = lgN(bid[j] + ask[j]), y = rowY(j) + 0.5, hh = Math.max(1, rowH - 1);
      now += `<rect x="0" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${hh.toFixed(1)}" style="fill:var(--dk-${ask[j] > bid[j] ? 'down' : 'up'});fill-opacity:${(look.op + (1 - look.op) * t * t).toFixed(2)}"/>`;
    });
    now += '</svg>';
    const from = B.tradedSince > d.start ? B.tradedSince : null; // the engine's start of watching this window's book
    // price axis every $25 (wider on a wide range, $10 under $100 so the final minutes keep labels beside the chips)
    // beside the heat; BTC's price in a chip, the price to beat in a dashed one, and no label within 14px of a chip
    // (the chips are 15px tall)
    let ax = '', step = hi - lo < 100 ? 10 : 25;
    while ((hi - lo) / step > 12) step *= 2;
    for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) if (Math.abs(Y(p) - ny) > 14 && (yb == null || Math.abs(Y(p) - yb) > 14) && Y(p) > 6 && Y(p) < PH - 6) ax += `<span class="ax" style="top:${Y(p).toFixed(1)}px">${px$(p)}</span>`;
    if (yb != null) ax += `<span class="ax ptb"${tip(ptbTip)} style="top:${yb.toFixed(1)}px">${px$(d.ptb)}</span>`;
    ax += `<span class="ax now"${tip(TIPS.btc(btc, closed))} style="top:${ny.toFixed(1)}px">${px$(btc)}</span>`;
    // time ticks every fifth of the window counted from its start, doubled until 34px apart on a narrow deck, none past
    // the close or under the end label ("Now", or the close time once the window has closed). The lead-in's first label
    // is left-aligned, so it needs 44px to the next one.
    const L = d.end - d.start;
    let ts = L / 5, times = '';
    while ((ts / (f.T_HI - f.T_LO)) * HW < 34) ts *= 2;
    const room = (ts / (f.T_HI - f.T_LO)) * HW;
    for (let s = Math.ceil(f.T_LO / ts) * ts; s <= Math.min(f.T_HI, L); s += ts) if (X(s) < HW - 40 && (s > f.T_LO || room >= 44)) times += `<span style="left:${X(s).toFixed(1)}px${s === f.T_LO ? ';transform:none' : ''}">${F.clockShort((d.start + s) * 1000)}</span>`;
    times += `<span style="left:${(HW - 12).toFixed(1)}px;color:var(--text-2)">${closed ? F.clockShort(d.end * 1000) : 'Now'}</span>`;
    // no meta while all is well: the legend's "$ waiting" says what the cells are
    const meta = closed ? `Window closed at ${F.clock(d.end * 1000)}` : cb && kr ? (from ? `Watched ${since(from)}` : '') : cb ? 'Coinbase only' : kr ? 'Kraken only' : 'Order book not live';
    // the title row stops 10px before the NOW header (18px before the wider AT CLOSE); the legend sits at its end, and a meta still too long for a narrow
    // deck ends in "…" (render fits the legend first and adds the meta's tip)
    return `<div class="cell"><div class="ttl" style="padding-right:${NW + (closed ? 18 : 10)}px"><span${tip(bookTip)}>BTC order book</span><span class="m">${esc(meta)}</span>`
      + `<span class="lg"${tip(bookTip)}><span class="lw">$ waiting</span><span>less</span><i style="background:${swatch(look.stops)}"></i><span>more</span></span>`
      + `<span class="colh"${tip(nowTip)} style="left:${x0n}px;width:${NW}px">${closed ? 'AT CLOSE' : 'NOW'}</span></div>`
      + `<div class="plot"><canvas width="${HW * 2}" height="${PH * 2}" style="left:0;width:${HW}px;height:${PH}px"></canvas>${svg}`
      + `<div style="position:absolute;left:${x0a}px;width:${AX}px;top:0;bottom:0">${ax}</div>${now}</div>`
      + `<div class="tax" style="width:${HW}px">${times}</div></div>`;
  }

  // ---------------- Reading (the engine's Finish score) ----------------
  const arrow = (dir) => (dir === 'up'
    ? '<svg width="11" height="11" viewBox="0 0 11 11"><path d="M5.5 1.5 10 9.5H1z" style="fill:var(--up-text)"/></svg>'
    : dir === 'down' ? '<svg width="11" height="11" viewBox="0 0 11 11"><path d="M5.5 9.5 10 1.5H1z" style="fill:var(--down-text)"/></svg>'
      : '<svg width="11" height="11" viewBox="0 0 11 11"><path d="M2 5.5h7" style="stroke:var(--text-3);stroke-width:1.6"/></svg>');
  function finishCell(f, closed) {
    // after the close the engine sends the last reading before the end, frozen, or null (plan §10)
    const head = `<div class="cell fin"><div class="ttl"><span${tip(TIPS.finish)}>Reading</span>${f && closed ? '<span class="m">At close</span>' : ''}</div>`;
    if (!f) return `${head}<div class="one">${closed ? 'The window has closed, so the score has stopped.' : 'No score yet: it needs a few minutes of BTC prices.'}</div></div>`;
    const W = 148, cx = W / 2, cy = 72, R = 60, SW = 12;
    // p: 0 = all the way Down (left), 1 = all the way Up (right), the same way round as the panel's lead meter
    const ang = (p) => Math.PI * (1 - p), pt = (p, r) => [cx + r * Math.cos(ang(p)), cy - r * Math.sin(ang(p))];
    const xy = (p, r) => pt(p, r).map((v) => v.toFixed(1)).join(' ');
    const arc = (a, b, col) => `<path d="M${xy(a, R)}A${R} ${R} 0 0 1 ${xy(b, R)}" style="fill:none;stroke:${col};stroke-width:${SW}"/>`;
    const up = f.side === 'up', sp = f.score == null ? null : up ? f.score / 100 : 1 - f.score / 100, mp = f.market == null ? null : up ? f.market : 1 - f.market;
    // end labels centred under the arc ends; the half letter-space nudge offsets the trailing space SVG counts in the width
    const end = (p, txt, col) => `<text x="${(pt(p, R)[0] + 0.44).toFixed(1)}" y="${cy + 18}" text-anchor="middle" style="font:600 11px var(--dk-cap);letter-spacing:.08em;fill:${col}">${txt}</text>`;
    const g = `<svg class="gauge" width="${W}" height="94" viewBox="0 0 ${W} 94"${tip(TIPS.gauge(f))}>`
      + `<path d="M${xy(0, R)}A${R} ${R} 0 0 1 ${xy(1, R)}" style="fill:none;stroke:var(--dk-track);stroke-width:${SW + 4}"/>`
      + arc(0.006, 0.394, 'var(--dk-down)') + arc(0.406, 0.594, 'var(--dk-mid)') + arc(0.606, 0.994, 'var(--dk-up)')
      + (mp == null ? '' : `<path d="M${xy(mp, R - SW / 2 - 3)}L${xy(mp, R + SW / 2 + 3)}" style="stroke:var(--dk-mk);stroke-width:3;stroke-linecap:round;filter:var(--dk-glow)"/>`)
      + (sp == null ? '' : `<path d="M${cx} ${cy}L${xy(sp, R - 15)}" style="stroke:var(--dk-ink);stroke-width:3;stroke-linecap:round"/>`) + `<circle cx="${cx}" cy="${cy}" r="5.5" style="fill:var(--dk-ink);stroke:var(--dk-ring);stroke-width:1.5"/>`
      + end(0, 'DOWN', 'var(--down-text)') + end(1, 'UP', 'var(--up-text)') + '</svg>';
    const rows = (f.rows || []).map(([l, dir, t, fig]) => `<div${tip(`${l}\n${t}`)}>${arrow(dir)}<span>${esc(l)}</span>${fig ? `<span class="fig ${dir}">${esc(fig)}</span>` : ''}</div>`).join('');
    const r = { n: 0, need: 30, at: 'the checkpoint', ...f.record };
    const rec = r.n >= r.need && r.right != null
      ? `Picked the winner <b>${pc(r.right)}</b><br>Market’s favorite won <b>${r.market == null ? F.DASH : pc(r.market)}</b>`
      : `Not enough windows yet<br>${r.n} of ${r.need} graded so far`;
    // worth vs cost: the side whose share the reading values furthest above its price, in whole cents
    const v = f.value, vd = v && Math.round(v.worth * 100) - Math.round(v.cost * 100);
    const val = !v ? '<div class="val"></div>' : `<div class="val ${vd > 0 ? 'gain' : vd < 0 ? 'loss' : ''}"${tip(TIPS.value(v))}>${v.side === 'up' ? 'Up' : 'Down'} worth <b>${c0(v.worth)}</b> · costs ${c0(v.cost)}</div>`;
    return `${head}${g}<div class="score${up ? ' up' : ''}">${f.score == null ? F.DASH : `${up ? 'UP' : 'DOWN'} ${f.score}%`}</div>`
      + `<div class="mk">${mp == null ? `Market: no odds right now` : `<i></i>Market: ${up ? 'Up' : 'Down'} ${pc(f.market)}`}</div>${val}`
      + `<div class="why">${rows}</div><div class="rec"${tip(TIPS.record(r))}>${rec}</div></div>`;
  }

  // ---------------- Big trades ----------------
  // a filled triangle in the side's color is a buy, an outlined grey one a sell; it points the way of the side traded
  const tri = (side, buy) => `<svg width="10" height="10" viewBox="0 0 10 10"><path d="${side === 'up' ? 'M5 1.5 9 8.5H1z' : 'M5 8.5 9 1.5H1z'}" style="${buy ? `fill:var(--${side}-text)` : 'fill:none;stroke:var(--text-2);stroke-width:1.3;stroke-linejoin:round'}"/></svg>`;
  const ageOf = (a) => { a = Math.max(0, Math.floor(a)); return a < 60 ? `${a}s` : `${Math.floor(a / 60)}m`; }; // short, as the user asked (2026-12-16)
  const EMPTY = {
    nokey: 'Big trades need your API key.',
    refused: 'Polymarket refused the trade feed. BetterBet tries again later.',
    off: 'The trade feed is not connected yet.',
    live: 'No trades of $50 or more in this window yet.',
  };
  const TIERS = [500, 1000, 2500]; // the size bands: about 8%, 2% and 0.3% of $50+ trades (24 recorded windows, 2026-12-12)
  // Whales: the newest whale signal (engine d.whale; research/whale_copy.mjs) pinned above the trades it comes from.
  // sig: what to buy and why; other: a second kind pointing the other way, so both show, flagged. Gone when the window is.
  const WH_TIP = 'Whales\nBig bets on polymarket.com that were worth copying in past windows, bought at Polymarket US prices after the fee and held to the close. BetterBet never places a bet for you.';
  function whaleCard(W, nowSec) {
    const A = W?.sig, B = W?.other;
    if (!A) return '';
    const sd = (k) => `<span class="ws ${k}">${tri(k, true)}${k === 'up' ? 'UP' : 'DOWN'}</span>`;
    const rec = (r) => `${F.cents(r.cents, { sign: true, dp: 1 })} a share`;
    const why = (x) => `${x.rec.two ? 'When two kinds agreed' : x.kind}: ${rec(x.rec)} after fees over ${F.num(x.rec.n)} past windows (won ${pc(x.rec.won)} at ${c0(x.rec.paid)} on average).\n${x.kindTip}`;
    if (B) {
      const one = (x) => `<div class="wl">${sd(x.side)}<span class="wt">${esc(x.tag)}</span></div>`;
      return `<div class="wh mix"${tip(`${WH_TIP}\n\nWhales disagree: two kinds of whale move point opposite ways.\n\n${why(A)}\n\n${why(B)}`)}><div class="wl wh-h"><span class="wk">Whales disagree</span><span class="a" data-t="${Math.max(A.at, B.at)}">${ageOf(nowSec - Math.max(A.at, B.at))}</span></div>${one(A)}${one(B)}<div class="wl"><span class="wt wq">In past windows like this, neither side clearly did better.</span></div></div>`;
    }
    const S = A.side === 'up' ? 'Up' : 'Down';
    return `<div class="wh sig" data-s="${A.side}"${tip(`${WH_TIP}\n\n${A.what} ${S} costs ${c0(A.ask)} now. Buy ${S} at market and hold to the close, as the test did.\n\n${why(A)}`)}>`
      + `<div class="wl wh-h"><span class="wgo">Buy ${sd(A.side)}</span><span class="a" data-t="${A.at}">${ageOf(nowSec - A.at)}</span></div>`
      + `<div class="wl"><span class="wt">${esc(A.short)}</span></div>${A.also ? `<div class="wl"><span class="wt"><b>${esc(A.also)}</b></span></div>` : ''}<div class="wl"><span class="wt">${S} costs <b>${c0(A.ask)}</b> now.</span></div><div class="wl"><span class="wt">Hold to the close.</span></div>`
      + `<div class="wl"><span class="wt">${A.rec.two ? 'When two kinds agreed, copying' : 'Copying'} made <b>${rec(A.rec)}</b> over ${F.num(A.rec.n)} past windows.</span></div></div>`;
  }
  function tradesCell(d, nowSec, closed) {
    const list = (d.big || []).slice(0, 12), feed = d.feeds?.trades || 'off';
    const rows = list.map((b) => {
      const S = b.share === 'up' ? 'Up' : 'Down', c = Math.round(b.px * 100);
      const t = `${b.buy ? 'Bought' : 'Sold'} ${S} · ${dol(b.usd)}\n${F.qty(b.qty)} shares at ${c}¢ at ${F.clockSec(b.t * 1000)}${b.fills > 1 ? `, filled in ${b.fills} parts` : ''}.`;
      const k = TIERS.findLastIndex((u) => b.usd >= u) + 1;
      return `<div class="r${b.mark || b.usd >= 200 ? ' big' : ''}${k ? ` t${k} ${b.buy ? 'tb' : 'ts'}` : ''}" data-s="${b.share}"${tip(t)}><span class="a" data-t="${b.t}">${ageOf(nowSec - b.t)}</span>${tri(b.share, b.buy)}<span class="v">${b.buy ? 'Buy' : 'Sell'} <b${b.buy ? ` class="${b.share}"` : ''}>${S}</b></span><span class="p">${c}¢</span><span class="d">${dol(b.usd)}</span></div>`;
    }).join('') || `<div class="one">${EMPTY[feed] || EMPTY.off}${feed === 'nokey' ? '<br><button class="lnk" type="button" data-open="#settings">Settings → API key</button>' : ''}</div>`;
    // a closed window's ages count back from the close (nowSec stands there): the meta says so, its tip says from when
    const late = d.bigSince > d.start, meta = closed ? 'Before the close' : late ? since(d.bigSince) : '$50 or more';
    const mTip = closed ? tip(`Before the close\nEach age counts back from the close at ${F.clock(d.end * 1000)}${late ? `; trades were recorded ${since(d.bigSince)}` : ''}.`) : '';
    return `<div class="cell bt"><div class="ttl"><span${tip(TIPS.bt)}>Big trades</span><span class="m"${mTip}>${esc(meta)}</span></div>${closed ? '' : whaleCard(d.whale, nowSec)}${rows}</div>`;
  }

  const LINES = {
    pre: (d) => `This window opens at ${F.clock(d.start * 1000)}.`,
    warming: () => 'Opening the Coinbase and Kraken order books. The first columns appear within a few seconds.',
    offline: () => 'The Coinbase and Kraken order books are offline. Retrying.',
    eth: () => 'BTC windows only.',
  };

  function create(host, opts = {}) {
    const root = host.attachShadow({ mode: opts.mode || 'open' }); // mount() passes 'closed' on polymarket.us
    const dk = document.createElement('section'), style = Object.assign(document.createElement('style'), { textContent: CSS });
    let pending = 0, theme = '', themeCss = [];
    // a stylesheet before the deck's own rules, as panel.js does: the plate stays hidden until every sheet has loaded, so
    // it never shows unstyled or half in the old theme; then it redraws (the heat ramp and fonts follow the theme).
    // settle() also runs if the sheet is removed before it loads.
    const css = (href) => {
      const l = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: chrome.runtime.getURL(href) });
      pending++;
      dk.style.visibility = 'hidden';
      l.onload = l.onerror = l.settle = () => { l.onload = l.onerror = l.settle = null; if (--pending === 0) { dk.style.visibility = ''; render(); } };
      root.insertBefore(l, style);
      return l;
    };
    root.append(style);
    css('ui/tokens.css');
    dk.className = 'dk';
    dk.setAttribute('aria-label', 'BetterBet deck');
    dk.innerHTML = `<div class="hd"><b${tip(TIPS.deck)}>BetterBet deck</b><span></span><i class="sp"></i>`
      + '<button class="ck" type="button" aria-expanded="true" aria-label="Fold the deck"><svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 10l4-4 4 4" style="fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round"/></svg></button></div>'
      + '<div class="scr"></div><div class="tip" hidden></div>';
    root.append(dk);
    const sub = dk.querySelector('.hd span'), btn = dk.querySelector('.ck'), scr = dk.querySelector('.scr'), tipEl = dk.querySelector('.tip');
    let d = null, cols = [], slug = null, recvAt = 0, folded = false, reason = '', lost = false, label = '', dirty = false, shown = [], width = 0, look = LOOK.frost;
    // a closed window's time stands at its close (the engine caps `now` at the end), so Big trades ages stay put
    const nowSec = () => (d ? d.now + (d.status === 'closed' ? 0 : (Date.now() - recvAt) / 1000) : 0);

    function render() {
      paint();
      // a shown tip follows the redraw: its element, or the replacement under the pointer, with the new values
      if (cur) { const n = cur.isConnected ? cur : under(); if (n?.hasAttribute('data-tip')) show(n, false); else hide(); }
    }

    function paint() {
      if (document.hidden) { dirty = true; return; }
      dirty = false;
      sub.textContent = reason || label || (d ? `${d.label} · ${F.timeRange(d.start, d.end)} ${F.ZONE}` : '');
      const col = folded || !!reason;
      dk.classList.toggle('col', col);
      btn.hidden = !!reason;
      btn.setAttribute('aria-expanded', String(!col));
      btn.setAttribute('aria-label', col ? 'Open the deck' : 'Fold the deck');
      if (col) return;
      const one = (t) => { scr.innerHTML = `<div class="one">${esc(t)}</div>`; shown = []; };
      if (lost) return one('Lost contact with BetterBet. Reconnecting…');
      if (!d) return one('Connecting to BetterBet…');
      const closed = d.status === 'closed'; // plan §10: now is capped at the end, px and columns stop there
      if (d.status !== 'ok' && !closed) return one((LINES[d.status] || LINES.warming)(d));
      width = dk.offsetWidth;
      const f = d.book && frameOf(d, cols, clamp(width || MAX_W, MIN_W, MAX_W) - 548);
      if (!f) return one('Waiting for BTC prices.');
      // only the cells that changed are replaced, so a focused link (Settings → API key) keeps focus through the redraws
      const cells = [bookCell(d, f, closed, look), finishCell(d.finish, closed), tradesCell(d, nowSec(), closed)];
      if (shown.length !== 3) scr.innerHTML = cells.join('');
      else cells.forEach((h, i) => { if (h !== shown[i]) scr.children[i].outerHTML = h; });
      shown = cells;
      // the legend gives way before the book's meta: "$ waiting" goes first, then the whole legend (fonts can load late)
      const ttl = scr.querySelector('.ttl'), m = ttl.querySelector('.m'), lg = ttl.querySelector('.lg');
      const cut = () => m.scrollWidth > m.clientWidth || lg.offsetLeft + lg.offsetWidth > ttl.clientWidth - parseFloat(ttl.style.paddingRight) + 1; // 1px for rounding
      delete ttl.dataset.lg; // an unchanged cell keeps its old level: start from the full legend each time
      for (let k = 2; k && cut();) ttl.dataset.lg = --k;
      if (m.scrollWidth > m.clientWidth) m.dataset.tip = `BTC order book\n${m.textContent}.`; else delete m.dataset.tip;
      paintHeat(scr.querySelector('canvas'), f, look.stops);
    }

    // hover tips: a heading line, then a short body; placed inside the deck so a scaled page keeps them in place. The 1 s
    // redraw replaces cells under the pointer, so a shown tip moves to the replacement and updates in place (render());
    // it used to close and reopen every second while the values changed
    let tt = 0, cur = null, at = null, rel = null; // cur: the element whose tip shows; at: the pointer; rel: where the tip points
    const under = () => (at ? root.elementFromPoint(at[0], at[1])?.closest?.('[data-tip]') ?? null : null);
    const hide = () => { clearTimeout(tt); cur = null; tipEl.hidden = true; };
    function show(t, fresh) {
      cur = t;
      tipEl.textContent = t.getAttribute('data-tip');
      tipEl.classList.toggle('list', tipEl.textContent.split('\n').length > 5);
      tipEl.hidden = false;
      const D = dk.getBoundingClientRect(), sc = D.width / dk.offsetWidth || 1;
      if (fresh || !rel) { // under the element, or over it if there is no room; a tall one (the heat) by the pointer instead
        const b = t.getBoundingClientRect(), r = b.height > 60 && at ? { left: at[0], width: 0, top: at[1] - 12, bottom: at[1] + 12 } : b;
        rel = { x: (r.left + r.width / 2 - D.left) / sc, top: (r.top - D.top) / sc, bottom: (r.bottom - D.top) / sc };
      }
      const w = tipEl.offsetWidth, hh = tipEl.offsetHeight, top = rel.bottom + 6; // always inside the deck
      tipEl.style.left = `${clamp(rel.x - w / 2, 8, dk.offsetWidth - w - 8)}px`;
      tipEl.style.top = `${clamp(top + hh > dk.offsetHeight ? rel.top - hh - 6 : top, 4, dk.offsetHeight - hh - 4)}px`;
    }
    root.addEventListener('pointermove', (e) => { at = [e.clientX, e.clientY]; });
    root.addEventListener('pointerover', (e) => {
      at = [e.clientX, e.clientY];
      const t = e.target.closest?.('[data-tip]') ?? null;
      if (t === cur) return; // moving inside the same element (the gauge's parts)
      hide();
      if (t) tt = setTimeout(() => { const n = t.isConnected ? t : under(); if (n) show(n, true); }, 300);
    });
    dk.addEventListener('pointerleave', hide); // leaving the deck itself; each element's own leave used to close the tip
    root.addEventListener('click', (e) => {
      if (e.target.closest?.('.ck')) return opts.onFold ? opts.onFold(!folded) : api.setFold(!folded, reason);
      const o = e.target.closest?.('[data-open]');
      if (o) opts.onOpen?.(o.getAttribute('data-open'));
    });
    const onVis = () => { if (!document.hidden && dirty) render(); };
    document.addEventListener('visibilitychange', onVis);
    const onFonts = () => render(); // a theme's font arrives after its sheet: refit the legend and the meta
    document.fonts?.addEventListener('loadingdone', onFonts);
    // mount() resizes the host between messages: redraw the book at the new width at once
    const ro = new ResizeObserver(() => { if (shown.length && dk.offsetWidth !== width) render(); });
    ro.observe(dk);
    // Big trades ages tick every second between engine messages
    const ages = setInterval(() => {
      if (document.hidden || !d) return;
      const n = nowSec();
      for (const a of scr.querySelectorAll('.r .a, .wh .a')) { const s = ageOf(n - Number(a.dataset.t)); if (a.textContent !== s) a.textContent = s; }
    }, 1000);

    const api = {
      // d: the engine's deck message; null clears (a new page). book.cols replaces the columns, book.add splices from `from`
      update(nd) {
        if (!nd) { d = null; cols = []; slug = null; return render(); }
        if (nd.slug !== slug) { slug = nd.slug; cols = []; }
        const B = nd.book;
        if (B?.cols) cols = B.cols.slice();
        else if (B?.add) { cols.length = Math.min(cols.length, B.add.from); while (cols.length < B.add.from) cols.push(null); cols.push(...B.add.cols); }
        d = nd; recvAt = Date.now(); lost = false;
        render();
      },
      setPalette(p) { if (p === 'pm') dk.dataset.palette = 'pm'; else delete dk.dataset.palette; },
      // the panel's themes: a dashboard theme's tokens (none for Classic) under the deck's own rules for that theme
      setTheme(t) {
        if (!LOOK[t] || t === theme) return;
        const old = themeCss; // removed after the new sheet is counted, so the deck never shows half-styled
        theme = t; look = LOOK[t]; dk.dataset.theme = t;
        themeCss = t === 'classic' ? [] : [css(`dashboard/themes/${t}.css`)];
        old.forEach((l) => { l.settle?.(); l.remove(); });
        render();
      },
      // folded: the user's choice; reason: a forced fold, shown in place of the window label (no key to open it)
      setFold(f, why = '') { if (folded === !!f && reason === why) return; folded = !!f; reason = why; hide(); render(); },
      setLost(v) { if (lost !== !!v) { lost = !!v; render(); } },
      setLabel(t) { if (label !== t) { label = t || ''; render(); } },
      destroy() { clearInterval(ages); clearTimeout(tt); ro.disconnect(); document.removeEventListener('visibilitychange', onVis); document.fonts?.removeEventListener('loadingdone', onFonts); root.replaceChildren(); },
    };
    api.setTheme(opts.theme || 'frost');
    render();
    return api;
  }

  // ---------- placement and engine port (content script on polymarket.us only) ----------
  const SLOT = '[data-polykit-slot="market-row-action-group"]'; // the Up/Down buttons in the market row (content/ticket.js, checked 2026-12-14)
  const ROW = '[data-polykit-slot="market-row"]'; // the whole row around them, full column width (checked 2026-12-14)
  const TICKET = '[role=radiogroup][aria-label="Trade outcome"]'; // the ticket's Up/Down buttons, in the right column
  const PAGE = /^\/event\/(btc|eth)-updown-(5m|15m)-(\d{4})-(\d\d)-(\d\d)-(\d\d)(\d\d)z/;
  const OPEN_H = 416, BAR_H = 48, GAP = 8; // GAP: from the deck's bottom down to Polymarket's chart (their divider brings its own space)
  const ABOVE = 5; // from the page title down to the deck
  // lib/settings.js deckPaletteOf on raw stored settings ('same' or missing follows the side colors)
  const deckPaletteOf = (s) => (s?.deckPalette === 'default' || s?.deckPalette === 'pm' ? s.deckPalette : s?.palette);
  // the panel's own rule (content/panel.js themeOf, lib/settings.js panelThemeOf): panelTheme, else the dashboard's, else Frost
  const themeOf = (s) => [s?.panelTheme, s?.theme, 'frost'].find((t) => ['frost', 'obsidian', 'instrument', 'classic'].includes(t));
  // the site's sticky or fixed top bar over x: its bottom and z-index (none: 0, 0). Our own panel and deck do not count.
  const navOf = (x) => {
    for (let e = document.elementsFromPoint(x, 1).find((el) => !el.id.startsWith('pmh-')); e && e !== document.documentElement; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.position === 'sticky' || s.position === 'fixed') return { bottom: e.getBoundingClientRect().bottom, z: parseInt(s.zIndex, 10) || 0 };
    }
    return { bottom: 0, z: 0 };
  };
  const shown = (e) => e.getClientRects().length > 0;
  const step = (e) => `${e.localName}:nth-child(${[...e.parentElement.children].indexOf(e) + 1})`;
  const pathOf = (el, to = null) => { const p = []; for (; el.parentElement && el !== to; el = el.parentElement) p.unshift(step(el)); return p.join('>'); };
  // a structural selector for the pushed block, tied to its nearest ancestor holding the market row's buttons, so a path
  // that shifts after a route change matches nothing
  function selOf(b, n) {
    let A = b;
    while (!A.contains(n)) A = A.parentElement;
    return `html>${pathOf(A)}:has(${SLOT})${A === b ? '' : `>${pathOf(b, A)}`}`;
  }

  // The block the deck opens in place of, in the market row's column c: the first one under the page title, so the title
  // stays above the deck and the chart, the Past row and the market row move below it. The title is the column's first
  // <h1> above the row, else its largest "… Up or Down …" text above the row. From the title outward, the first following
  // sibling that starts below it is taken (share buttons beside the title are skipped); without one, the row itself (the
  // deck then sits between their chart and the row). A block holding the row is entered down to its first piece.
  function blockOf(c, n, rowTop) {
    const above = (e) => shown(e) && !e.contains(n) && !n.contains(e) && e.getBoundingClientRect().bottom <= rowTop;
    let t = [...c.querySelectorAll('h1')].find(above), b = null;
    if (!t) {
      const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT), size = (e) => parseFloat(getComputedStyle(e).fontSize) || 0;
      for (let x, k = 0; (x = w.nextNode()) && k < 400; k++) if (/\bup or down\b/i.test(x.data) && above(x.parentElement) && (!t || size(x.parentElement) > size(t))) t = x.parentElement;
    }
    const tb = t?.getBoundingClientRect().bottom, flows = (e) => shown(e) && !/^(absolute|fixed)$/.test(getComputedStyle(e).position);
    const before = (e) => e.contains(n) || !!(e.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
    for (let e = t; e && e !== c && !b; e = e.parentElement) {
      for (let s = e.nextElementSibling; s && !b; s = s.nextElementSibling) if (flows(s) && before(s) && s.getBoundingClientRect().top >= tb - 1) b = s;
    }
    b ??= n;
    while (b !== n && b.contains(n)) { const k = [...b.children].find(flows); if (!k) break; b = k; }
    return b;
  }

  // The market row under Polymarket's chart: the first visible one at least 480px wide (a page can keep hidden copies,
  // and "More events" cards are narrow), the room before the ticket, and the block the deck opens in place of (blockOf),
  // its top measured with our push switched off; or { miss } saying why not, shown on the bar. left and top are page
  // positions: with the push off, the browser's scroll anchoring can move the scroll to keep the view steady, so the
  // scroll is read with each measure and put back after (all before the next paint). The chart itself is never
  // looked for: the real one did not match a svg/canvas test (2026-12-16), and the row is the part the code knows
  // (checked 2026-12-14). c: the row's column (its highest ancestor without the ticket); z: just under the site's top bar.
  function anchorOf(push) {
    let miss = 'no market row on this page';
    for (const g of document.querySelectorAll(SLOT)) {
      let n = g.closest(ROW);
      if (!n) for (n = g; n.parentElement && n.parentElement !== document.body && n.getBoundingClientRect().width < 480; n = n.parentElement);
      // wrappers holding only the row move with it, so a list's own border or spacing stays with the row
      while (n.parentElement && n.parentElement !== document.body && n.parentElement.childElementCount === 1) n = n.parentElement;
      const sx = scrollX, sy = scrollY;
      if (push) push.disabled = true;
      try {
        const r = n.getBoundingClientRect();
        if (!r.height || r.width < 480) { miss = 'the market row is hidden or narrow'; continue; }
        const left = r.left - 16, tk = document.querySelector(TICKET), t = tk?.getBoundingClientRect();
        const room = t && t.left > r.left + r.width / 2 ? t.left - 32 - left : Math.min(r.width + 32, document.documentElement.clientWidth - left);
        let c = n;
        while (c.parentElement && c.parentElement !== document.body && !c.parentElement.contains(tk)) c = c.parentElement;
        const b = blockOf(c, n, r.top);
        const top = b.getBoundingClientRect().top + scrollY + ABOVE;
        return { n, b, c, left: left + scrollX, top, room, z: Math.max(1, navOf(r.left + 8).z - 1) };
      } finally {
        if (push) { push.disabled = false; void document.documentElement.offsetHeight; if (scrollX !== sx || scrollY !== sy) scrollTo(sx, sy); }
      }
    }
    return { miss };
  }

  // mode: the shadow root's; closed on polymarket.us so the site's scripts cannot read or change the deck
  function mount(mode = 'closed') {
    const host = document.createElement('div');
    host.id = 'pmh-deck';
    let port = null, retry = 500, lastMsg = 0, dead = false, url = location.href, folded = false, open = false, push = null, booted = false, deckEth = false;
    let rail = false, anchored = false, missAt = 0, seen = false, bootAt = Date.now(), wideAt = ''; // wideAt: the size (see layout) the deck last had full room at // rail: the panel is collapsed to its 48px rail; seen: a market row was found since the page (or route) loaded
    const timers = [];
    const alive = () => !dead && !!globalThis.chrome?.runtime?.id;
    const page = () => PAGE.exec(location.pathname);
    const vis = () => !!page() && document.visibilityState === 'visible';
    const deck = create(host, {
      mode,
      onFold(f) { folded = f; try { chrome.storage.local.set({ deck: { folded } }).catch(() => {}); } catch { return cleanup(); } layout(false); },
      onOpen(hash) { try { chrome.runtime.sendMessage({ t: 'sw.openDashboard', hash }).catch(() => {}); } catch { cleanup(); } },
    });
    for (const t of ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'click', 'focusin']) host.addEventListener(t, (e) => e.stopPropagation());

    function post(m) { if (!port) return; try { port.postMessage(m); } catch { if (!alive()) cleanup(); } }
    // "BTC 15m · 12:45–1:00 PM CT" from the page's own slug, so the bar is labelled while the engine sends nothing
    function labelOf(m) {
      const start = Date.UTC(+m[3], +m[4] - 1, +m[5], +m[6], +m[7]) / 1000;
      return `${m[1].toUpperCase()} ${m[2]} · ${F.timeRange(start, start + (m[2] === '5m' ? 300 : 900))} ${F.ZONE}`;
    }

    // re-placed as soon as the page moves: on a resize of the page, the row's column, the row or the pushed block (the panel
    // docking, fonts, a late chart), and, while no row is found, on any change to the page's elements; one pass a frame
    let queued = 0, watched = [];
    const queue = () => { if (!queued && booted) queued = requestAnimationFrame(() => { queued = 0; if (!document.hidden) layout(); }); };
    const sizes = new ResizeObserver(queue), adds = new MutationObserver(queue);
    function watch(m, a) {
      const want = [document.documentElement, ...(a ? [a.c, a.n, a.b] : [])];
      if (want.length !== watched.length || want.some((e, i) => e !== watched[i])) { sizes.disconnect(); want.forEach((e) => sizes.observe(e)); watched = want; }
      if (a || !m) adds.disconnect(); else if (document.body) adds.observe(document.body, { childList: true, subtree: true });
    }

    // folded bar when the panel is a drawer, the room is under 720px or no anchor is found; otherwise open, as wide as the
    // room up to 896px (plan §10). Open or folded, it sits where Polymarket's chart starts, under the page title, and one
    // injected rule moves the chart and everything after it below the deck (pushDown). Until a market row is found, for up
    // to 4 s after the page or route loads, it stays hidden, so it never shows in a passing spot first. hold: keep the last
    // placement while the market row is missing for under 2 s (an SPA route change can render it late), so the deck does
    // not flap; a fold click skips it
    function layout(hold = true) {
      if (!alive()) return cleanup();
      const m = page(), vw = document.documentElement.clientWidth;
      const f = m ? anchorOf(push) : null, a0 = f?.n ? f : null, a = a0?.room >= 320 ? a0 : null, eth = m?.[1] === 'eth' || deckEth;
      if (hold && m && !a0 && anchored && Date.now() - (missAt ||= Date.now()) < 2000) return void deck.setLabel(labelOf(m));
      missAt = 0;
      // the panel's own dock rule (panel.js dock): a drawer when its 320px panel, or 48px rail, leaves the page under 1024px
      const drawer = vw - (rail ? 48 : 320) < 1024, wide = !!a && !drawer && a.room >= MIN_W;
      // Room only really shrinks when the window or the panel's dock margin changes (innerWidth ignores the scrollbar a
      // site dialog hides). At an unchanged size a narrow reading is the ticket re-rendering during an order: keep the last
      // placement, so the deck does not fold and reopen (2026-12-16)
      const cs = getComputedStyle(document.documentElement), size = `${innerWidth} ${cs.marginLeft} ${cs.marginRight}`;
      if (hold && m && a0 && anchored && !eth && !wide && size === wideAt) return void deck.setLabel(labelOf(m));
      if (wide) wideAt = size;
      anchored = !!(m && a);
      watch(m, a);
      if (m && !a0 && !seen && Date.now() - bootAt < 4000) { host.style.cssText = 'all:initial;display:none'; return void push?.remove(); }
      seen ||= !!a0;
      const why = eth ? 'BTC windows only' : !a0 ? `No place found for the deck: ${f?.miss ?? ''}` : !a || drawer || a.room < MIN_W ? 'Needs a wider window' : '';
      // the page's own font for Classic's --font-sans, as the panel's host gets it
      const base = `all:initial;display:block;--font-page:${document.body ? getComputedStyle(document.body).fontFamily : ''}`;
      if (!host.isConnected) document.documentElement.appendChild(host); // before the measure below: a detached host reads 0, 0 and doubled its place
      if (!m) host.style.cssText = 'all:initial;display:none';
      else if (!a) host.style.cssText = `${base};position:fixed;left:${drawer ? 56 : 8}px;bottom:8px;width:${a0 ? 400 : 720}px;z-index:1`;
      else {
        const W = Math.min(MAX_W, Math.floor(a.room));
        host.style.cssText = `${base};position:absolute;left:${a.left}px;top:${a.top}px;width:${W}px;z-index:${a.z}`;
        const r = host.getBoundingClientRect(), dx = a.left - r.left - scrollX, dy = a.top - r.top - scrollY; // a positioned or shifted <html> moves the containing block: correct once
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) host.style.cssText += `;left:${a.left + dx}px;top:${a.top + dy}px`;
      }
      pushDown(m && a, why || folded ? BAR_H : OPEN_H);
      deck.setLabel(why ? '' : m ? labelOf(m) : '');
      deck.setFold(folded, why);
      if (!document.querySelector('link[href$="dashboard/fonts.css"]')) host.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: chrome.runtime.getURL('dashboard/fonts.css') }));
      const o = !!m && !why && !folded;
      if (o !== open) { open = o; lastMsg = Date.now(); post({ t: 'deck', open }); }
    }
    // One injected rule moves the block the deck opens in place of (and all after it) below the deck. Its own margin-top,
    // measured live, is raised by what is missing; a few passes settle margin collapse. The site's elements are never edited.
    function pushDown(a, H) {
      if (!a) return void push?.remove();
      push ??= Object.assign(document.createElement('style'), { id: 'pmh-deck-push' });
      if (!push.isConnected) document.documentElement.appendChild(push);
      const sel = selOf(a.b, a.n);
      if (!push.textContent.startsWith(`${sel}{`)) push.textContent = '';
      for (let i = 0; i < 3; i++) {
        const miss = a.top + H + GAP - a.b.getBoundingClientRect().top - scrollY; // page positions (see anchorOf)
        if (Math.abs(miss) < 1) break;
        push.textContent = `${sel}{margin-top:${Math.max(0, Math.round((parseFloat(getComputedStyle(a.b).marginTop) || 0) + miss))}px!important}`;
      }
    }

    function connect() {
      if (!alive()) return cleanup();
      try { port = chrome.runtime.connect({ name: 'deck' }); } catch { return cleanup(); }
      port.onMessage.addListener(onMsg);
      port.onDisconnect.addListener(onDisconnect);
      post({ t: 'hello', v: 1, url: location.href, visible: vis(), open });
    }
    function onDisconnect() {
      void globalThis.chrome?.runtime?.lastError;
      port = null;
      if (!alive()) return cleanup();
      deck.setLost(true);
      try { chrome.runtime.sendMessage({ t: 'sw.ensureEngine' }).catch(() => {}); } catch { return cleanup(); }
      timers.push(setTimeout(() => (alive() ? connect() : cleanup()), retry));
      retry = Math.min(5000, retry * 2);
    }
    function onMsg(m) {
      if (!alive()) return cleanup();
      if (m?.t !== 'deck' || !m.d) return;
      retry = 500; lastMsg = Date.now();
      if ((m.d.status === 'eth') !== deckEth) { deckEth = !deckEth; layout(); }
      deck.update(m.d);
    }
    function onStore(ch, area) {
      if (area !== 'local') return;
      if (ch.settings) { deck.setPalette(deckPaletteOf(ch.settings.newValue)); deck.setTheme(themeOf(ch.settings.newValue)); }
      if (ch.deck && !!ch.deck.newValue?.folded !== folded) { folded = !folded; layout(); } // folded in another tab
      if (ch.panel && !!ch.panel.newValue?.collapsed !== rail) { rail = !rail; layout(); }
    }
    const onVis = () => {
      post({ t: 'visible', visible: vis() });
      if (!document.hidden) lastMsg = Date.now(); // nothing came while hidden: give the engine its usual 5 s again
      if (booted && !document.hidden) layout();
    };
    const onResize = () => layout();

    function cleanup() {
      if (dead) return;
      dead = true;
      timers.forEach(clearTimeout);
      sizes.disconnect(); adds.disconnect(); cancelAnimationFrame(queued);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVis);
      try { chrome.storage.onChanged.removeListener(onStore); } catch {}
      try { port?.disconnect(); } catch {}
      deck.destroy();
      host.remove();
      push?.remove();
    }

    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVis);
    timers.push(setInterval(() => {
      if (!alive()) return cleanup();
      if (location.href !== url) { url = location.href; deckEth = false; seen = false; bootAt = Date.now(); deck.update(null); post({ t: 'url', url }); post({ t: 'visible', visible: vis() }); layout(); }
      if (!host.isConnected) document.documentElement.appendChild(host);
      if (open && !document.hidden && Date.now() - lastMsg > 5000) deck.setLost(true); // the engine sends about once a second while open and in view
    }, 500));
    timers.push(setInterval(() => { if (booted && !document.hidden) layout(); }, 2000)); // and on resize: the site re-lays out freely
    try {
      chrome.storage.onChanged.addListener(onStore);
      chrome.storage.local.get(['deck', 'settings', 'panel']).then((r) => {
        if (!alive()) return cleanup();
        folded = !!r.deck?.folded;
        rail = !!r.panel?.collapsed;
        deck.setPalette(deckPaletteOf(r.settings));
        deck.setTheme(themeOf(r.settings));
        booted = true;
        layout();
        connect();
      }, () => cleanup());
    } catch { cleanup(); }
  }

  // mount is exported for dev/deck.html?s=page, which drives it on a fake page with a stubbed chrome
  globalThis.pmhDeck = Object.freeze({ create, mount });
  if (location.hostname === 'polymarket.us' && globalThis.chrome?.runtime?.id) mount();
})();
