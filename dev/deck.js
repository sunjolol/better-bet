// Deck harness (B3, dev only): pmhDeck on a fake 1920×1040 Polymarket page placed as in docs/v2-mocks/index.html, fed
// from dev/deck-fixture.json (a real capture, BTC 5m at 2:39 in) or a variant of it. See deck.html for ?s=, ?palette=
// and ?theme= (frost, the default, obsidian, instrument or classic).
// "mock" converts the approved mock's scenario (docs/v2-mocks/scenario.js) into a deck message, for a 1:1 comparison
// with r6-deck.png. "add" feeds the fixture in increments and checks its heat against a full render (console).
globalThis.chrome ??= {};
chrome.runtime?.getURL || (chrome.runtime = { getURL: (f) => `../${f}` }); // served outside the extension
const fx = await (await fetch('deck-fixture.json')).json();
const q = new URLSearchParams(location.search);
const names = (q.get('s') || 'fixture').split(',');
const r2 = (x) => Math.round(x * 100) / 100;
const theme = () => q.get('theme') || undefined; // the deck's own default (Frost) when absent

// the approved mock's moment (BTC 15m, 12:45–1:00 PM CT, 8:20 left) as a plan §3.5 message. Its heat scale puts the
// mock's cells at the t the engine's P20–P98 scale gives real cells (median .47, P90 .8), so the heat compares with r6;
// the mock's own fixed $40K–$1.5M scale is not what the engine sends.
async function fromMock() {
  if (!globalThis.SCN) await new Promise((ok, no) => document.head.append(Object.assign(document.createElement('script'), { src: '../../docs/v2-mocks/scenario.js', onload: ok, onerror: no })));
  const L = SCN.live, B = L.book, start = L.T0, now = L.NOW, last = B.cols.at(-1);
  const px = []; for (let s = -B.LEAD; s <= L.ELAPSED; s += 2) px.push([start + s, r2(L.px(s))]);
  const mid = (r) => B.lo + r * B.ROW + B.ROW / 2;
  return {
    v: 1, slug: 'mock-btc-15m', label: 'BTC 15m', start, end: start + L.LEN, now, ptb: L.PTB, ptbFinal: true, sigma: r2(L.SIG), status: 'ok',
    feeds: { coinbase: 'live', kraken: 'live', trades: 'live' }, px,
    book: {
      col: B.COL, row: B.ROW, lead: B.LEAD, t0: start - B.LEAD, base: B.lo / B.ROW, cols: B.cols.map((c) => c.map(Math.round)), add: null,
      now: { bid: last.map((v, r) => (mid(r) < L.BTC ? Math.round(v) : 0)), ask: last.map((v, r) => (mid(r) > L.BTC ? Math.round(v) : 0)) },
      walls: B.walls.map((w) => ({ p: w.p, usd: w.usd, a: start + w.a, b: w.pulled ? start + w.b : now, side: w.side, venue: 'coinbase' })),
      traded: B.traded.map(Math.round), tradedTotal: Math.round(B.tradedTotal), tradedSince: start, scale: { a: 8e3, b: 2.2e5 },
    },
    finish: { side: L.finish.side, score: L.finish.score, market: L.finish.market, rows: L.finish.factors, record: { n: L.finish.record.n, right: L.finish.record.score, market: L.finish.record.market, need: 30, at: L.finish.record.at } },
    big: L.bigTrades.map((b) => ({ t: b.t, share: b.side, buy: b.buy, px: b.px, usd: b.usd, qty: b.qty, fills: b.fills, mark: b.usd >= 200 })), bigSince: null,
  };
}

// the engine's heat scale (engine/book.js bookView): P20 of the non-zero cells to max(W_min $500K, P98)
function scaleOf(cols) {
  const v = cols.flat().filter((x) => x > 0).sort((a, b) => a - b), q = (p) => v[Math.floor(p * (v.length - 1))];
  return { a: Math.round(q(0.2)), b: Math.round(Math.max(5e5, q(0.98))) };
}

// a made-up window of length L seen `el` seconds in: a seeded walk, a haze around the price, one live wall and one ended.
// sigma null: these states take the deck's fallback σ from the line, which suits the walk
function synth(L, el) {
  let seed = 4242;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const start = fx.start, now = start + el, t0 = start - 180, base = fx.book.base, path = new Map();
  for (let t = t0, p = fx.ptb + 8; t <= now; t++) path.set(t, (p += (rnd() - 0.5) * 3.2));
  const px = []; for (let t = t0; t <= now; t += 2) px.push([t, r2(path.get(t))]);
  const cols = [];
  for (let t = t0; t <= now; t += 3) {
    const m = path.get(t);
    cols.push(Array.from({ length: 160 }, (_, r) => { const d = Math.abs((base + r) * 5 + 2.5 - m); return d < 2.5 ? 0 : Math.round(420e3 * (0.1 + 0.9 * Math.exp(-d / 22)) * (0.6 + rnd() * 0.8)); }));
  }
  const btc = path.get(now), last = cols.at(-1), traded = new Array(160).fill(0);
  for (let t = start; t <= now; t++) traded[Math.floor(path.get(t) / 5) - base] += 9e3 * rnd();
  return {
    ...fx, slug: `synth-${L}`, label: L === 300 ? 'BTC 5m' : 'BTC 15m', end: start + L, now, px, sigma: null,
    book: {
      ...fx.book, t0, cols, now: { bid: last.map((v, r) => ((base + r) * 5 < btc ? v : 0)), ask: last.map((v, r) => ((base + r) * 5 > btc ? v : 0)) },
      walls: [{ p: r2(fx.ptb - 31), usd: 1.4e6, a: start + 20, b: now, side: 'bid', venue: 'kraken' }, { p: r2(fx.ptb + 44), usd: 9e5, a: start + 10, b: start + 90, side: 'ask', venue: 'coinbase' }],
      traded: traded.map(Math.round), tradedTotal: Math.round(traded.reduce((a, b) => a + b, 0)), scale: scaleOf(cols),
    },
    big: fx.big.map((b, i) => ({ ...b, t: now - 4 - i * 9 })),
  };
}

// sample whale signals with the 15m records from research/whale_copy.mjs (mock only; the engine sends the real ones)
const WH = {
  top: { kind: 'Top bettor, second half', tag: 'Top bettor', side: 'up', at: fx.now - 12, ask: 0.83, short: 'Top bettor bought $340 at 81¢',
    what: 'A top bettor (made 31% on $12,400 staked) bought $340 of Up at 81¢, 12 seconds ago.', rec: { n: 536, cents: 0.027, won: 0.52, paid: 0.47 },
    kindTip: 'A top bettor has made 25% or more on $5,000 or more staked. This kind follows their bets of $50 or more after the window is half over.' },
  crowd: { kind: '5+ wallets agree, first half', tag: '5 wallets agree', side: 'down', at: fx.now - 40, ask: 0.18, short: '5 wallets put $1,850 on Down',
    what: '5 wallets put $1,850 on Down, against 2 on Up.', rec: { n: 329, cents: 0.006, won: 0.82, paid: 0.80 },
    kindTip: 'Five or more wallets bet $200 or more on one side in the first half, at least twice as many as on the other.' },
  agree: { n: 78, cents: 0.141, won: 0.85, paid: 0.69, two: true },
};
const variant = {
  fixture: () => fx,
  mock: fromMock,
  nokey: () => ({ ...fx, feeds: { ...fx.feeds, trades: 'nokey' }, big: [] }),
  empty: () => ({ ...fx, big: [] }),
  whale: () => ({ ...fx, whale: { sig: WH.top } }),
  'whale-agree': () => ({ ...fx, whale: { sig: { ...WH.top, also: '5 wallets bet on Up too.', rec: WH.agree } } }),
  'whale-mix': () => ({ ...fx, whale: { sig: WH.top, other: WH.crowd } }),
  since: () => ({ ...fx, book: { ...fx.book, tradedSince: fx.start + 66 }, bigSince: fx.start + 66 }),
  nofinish: () => ({ ...fx, finish: null }),
  few: () => ({ ...fx, finish: { ...fx.finish, record: { n: 12, right: 0.58, market: 0.67, need: 30, at: '2 minutes left' } } }),
  noodds: () => ({ ...fx, finish: { ...fx.finish, score: null, market: null, value: null } }),
  cheap: () => ({ ...fx, finish: { ...fx.finish, side: 'down', score: 58, market: 0.52, value: { side: 'down', worth: 0.58, cost: 0.5574 } } }), // Down ask 53¢ + fee
  pre: () => ({ ...fx, status: 'pre' }),
  warming: () => ({ ...fx, status: 'warming' }),
  offline: () => ({ ...fx, status: 'offline', feeds: { ...fx.feeds, coinbase: 'down', kraken: 'down' } }),
  eth: () => ({ ...fx, status: 'eth' }),
  lost: () => fx,
  connecting: () => null,
  folded: () => fx,
  narrow: () => fx,
  '5m-end': () => synth(300, 299), // a second before the close: now = end is 'closed'
  '15m-end': () => synth(900, 899),
  '15m-early': () => synth(900, 40),
  // plan §10: after the close the engine sends status 'closed', now capped at the end, px and columns up to the end, and
  // the last score before the end (or null)
  closed: () => ({ ...synth(300, 300), status: 'closed' }),
  // no deck was open at the close: the engine keeps no score, book now, walls or traded for it
  'closed-unseen': () => { const d = synth(300, 300); return { ...d, status: 'closed', finish: null, book: { ...d.book, now: null, walls: [], traded: null, tradedTotal: null, tradedSince: null } }; },
  add: () => fx,
  // every size band, bought and sold, on both sides: $2,500+, $1,000+, $500+, the $200 bar, and plain rows
  tiers: () => ({ ...fx, big: [[3120, 'up', 1, 0.61], [2865, 'down', 1, 0.96], [2640, 'down', 0, 0.96], [1418, 'up', 1, 0.62], [1336, 'down', 0, 0.43], [792, 'up', 1, 0.58],
    [640, 'down', 1, 0.41], [512, 'up', 0, 0.57], [243, 'down', 1, 0.4], [97, 'up', 1, 0.6], [66, 'down', 0, 0.42], [58, 'up', 0, 0.6]]
    .map(([usd, share, buy, px], i) => ({ t: fx.now - 4 - i * 9, share, buy: !!buy, px, usd, qty: usd / px, fills: 1, mark: usd >= 200 })) }),
};

async function show(name, host) {
  if (!variant[name]) throw new Error(`no deck state "${name}"`);
  const d = await variant[name]();
  if (q.get('w')) host.style.width = `${q.get('w')}px`; // the deck is 720–896 wide (plan §10)
  const deck = pmhDeck.create(host, { onOpen: (h) => console.warn('open', h), theme: theme() });
  if (q.get('palette') === 'pm') deck.setPalette('pm');
  if (name === 'folded') deck.setFold(true);
  if (name === 'narrow') deck.setFold(false, 'Needs a wider window');
  if (name === 'eth') deck.setFold(false, 'BTC windows only');
  if (name === 'add') {
    // the first message of a slug carries every column; later ones resend from the last column on
    const cut = (k) => ({ ...fx, now: fx.book.t0 + (k - 1) * 3, book: { ...fx.book, cols: null, add: null } });
    let have = 100;
    deck.update({ ...cut(have), book: { ...cut(have).book, cols: fx.book.cols.slice(0, have) } });
    for (let k = have + 3; k <= fx.book.cols.length; have = k, k += 3) deck.update({ ...cut(k), book: { ...cut(k).book, add: { from: have - 1, cols: fx.book.cols.slice(have - 1, k) } } });
    deck.update({ ...fx, book: { ...fx.book, cols: null, add: { from: have - 1, cols: fx.book.cols.slice(have - 1) } } });
    const ref = document.createElement('div');
    document.body.append(ref);
    pmhDeck.create(ref, { theme: theme() }).update(fx);
    const png = (h) => h.shadowRoot.querySelector('canvas').toDataURL();
    console.warn(png(host) === png(ref) ? 'deck add check: same heat as the full message' : 'deck add check: FAILED, heat differs');
    ref.remove();
  } else if (d) deck.update(d);
  if (name === 'lost') deck.setLost(true);
  return d;
}

// ?s=page: mount() itself on a stand-in for Polymarket's market page, laid out as the real one at 1920×1040 with the
// panel docked (2026-12-15): a sticky nav to y 189, the title block 225–285, a "Polymarket" divider at 303, the price
// header 335–385 with a countdown circle, the chart 395–640, the Past row 655–690, a divider at 718, the market row
// 730–770 (the polykit slots around its Up/Down group), More events; the ticket from x 918. The countdown circle and a
// chart layer carry z-indexes, as chart libraries do, so a shot shows whether the deck covers them. A stubbed chrome's
// 'deck' port answers with the fixture once a second while the deck is open and in view (as main.js pushDecks does).
// &push=612 adds the panel's push margin (&push=48&rail=1: its collapsed rail); &theme= the panel theme in settings;
// &noslot=1 drops the market row's slot; &nochart=1 draws the chart as a plain div; &hidden=1 adds a hidden copy of the
// market row first in the page, as responsive layouts do; &folded=1 starts folded; &short=1 hides the chart;
// &h1=1 makes the title an <h1> with share buttons beside it; &late=1500 shows the market row only after that many ms and &dock=800 adds the panel's push margin then, as a page
// refresh does; &trace=1 logs every place the deck was drawn in its first 3.5 s; &tk=20 is how far the ticket's Up/Down buttons sit inside its card (the
// deck's room ends 32px before them). Logs where the deck landed against the chart and the market row. pmhStore(changes)
// fires a storage change, as another tab or the dashboard would (a theme or palette switch, a fold).
function fakePage() {
  const ok = (v) => Promise.resolve(v);
  let timer = 0, open = false, visible = false;
  const port = {
    onMessage: { l: [], addListener(f) { this.l.push(f); } }, onDisconnect: { addListener() {} },
    postMessage(m) {
      console.warn('deck → engine', JSON.stringify(m).slice(0, 120));
      if ('open' in m) open = m.open;
      if ('visible' in m) visible = m.visible;
      if (open && visible && !timer) { const send = () => port.onMessage.l.forEach((f) => f({ t: 'deck', d: fx })); send(); timer = setInterval(send, 1000); }
      if (!(open && visible)) { clearInterval(timer); timer = 0; }
    },
    disconnect() {},
  };
  const here = location.href;
  history.replaceState(null, '', `/event/btc-updown-5m-2026-12-15-2250z${location.search}`); // mount() only acts on a market page's path
  Object.assign(chrome.runtime, { id: 'harness', getURL: (f) => new URL(`../${f}`, here).href, connect: () => port, sendMessage: (m) => { console.warn('sendMessage', JSON.stringify(m)); return ok(); } });
  chrome.storage = { local: { get: () => ok({ deck: { folded: q.get('folded') === '1' }, settings: { palette: q.get('palette') || 'default', panelTheme: q.get('theme') || 'frost' }, panel: { collapsed: q.get('rail') === '1' } }), set: ok }, onChanged: { l: [], addListener(f) { this.l.push(f); }, removeListener() {} } };
  globalThis.pmhStore = (ch) => chrome.storage.onChanged.l.forEach((f) => f(ch, 'local')); // e.g. pmhStore({ settings: { newValue: { panelTheme: 'frost' } } })
  if (q.get('push')) document.head.append(Object.assign(document.createElement('style'), { textContent: `html{margin-right:${q.get('push')}px!important}` }));
  document.body.style.cssText = 'margin:0;background:#15191f;color:#e6e8ec;font:15px/1.4 Inter,"Segoe UI",sans-serif';
  const slot = q.get('noslot') ? '' : ' data-polykit-slot="market-row-action-group"', row = q.get('noslot') ? '' : ' data-polykit-slot="market-row"';
  const btn = (t, c) => `<div data-market-row-position-owner><button style="height:40px;width:96px;border:0;border-radius:8px;background:${c};color:#fff;font:600 15px sans-serif"><span class="button-prefix">${t}</span></button></div>`;
  const chart = q.get('nochart') ? '<div style="height:245px;background:linear-gradient(#1a1408,#15191f)"></div>'
    : '<div style="position:relative;height:245px"><svg width="100%" height="245" style="display:block"><path d="M0 120H2000" style="stroke:#555;stroke-dasharray:4 6"/><path d="M0 140 C 200 60, 400 200, 860 80" style="fill:none;stroke:#f0a030;stroke-width:2"/></svg>'
      + '<div style="position:absolute;right:0;top:0;bottom:0;width:60px;z-index:2;color:#888;font-size:11px;text-align:right">$89,200<br><br><br>$89,150<br><br><br>$89,100</div></div>';
  const hidden = q.get('hidden') ? `<div${row} style="display:none"><div${slot}>${btn('Up', '#22a05a')}</div></div>` : '';
  const hr = (mt) => `<div style="margin-top:${mt}px;height:1px;background:#2a2f38"></div>`;
  document.body.insertAdjacentHTML('afterbegin', `<div id="fake">${hidden}<nav style="position:sticky;top:0;z-index:20;height:189px;background:#11141a;border-bottom:1px solid #222"><div style="height:106px;border-bottom:1px solid #222"></div></nav>
    <main style="max-width:1293px;margin:0 auto;padding:0 24px;display:grid;grid-template-columns:minmax(0,1fr) 352px;column-gap:38px">
      <div style="padding-top:36px">
        <div style="height:60px"><div style="font-size:14px;color:#8b90a0">Bitcoin · Up or Down · 15m</div>${q.get('h1') ? '<div style="display:flex;align-items:center"><h1 style="margin:0;font:700 28px/36px sans-serif">BTC Up or Down 15m</h1><span style="margin-left:auto">🔗 ⤴</span></div>' : '<div style="font:700 28px/36px sans-serif">BTC Up or Down 15m</div>'}</div>
        <div style="margin-top:12px;height:12px;display:flex;align-items:center;gap:12px;font-size:11px;color:#777"><i style="flex:1;height:1px;background:#2a2f38"></i>Polymarket<i style="flex:1;height:1px;background:#2a2f38"></i></div>
        <div style="margin-top:26px;height:50px;display:flex;gap:40px;align-items:center"><div><div style="font-size:12px;color:#8b90a0">Price to beat</div><b>$89,164.02</b></div><div><div style="font-size:12px;color:#8b90a0">Current price</div><b style="color:#f0a030">$89,140.55</b></div>
          <div style="margin-left:auto;position:relative;z-index:3;width:50px;height:50px;border-radius:50%;border:4px solid #f0a030;display:grid;place-items:center;font-size:13px">8:20</div></div>
        <div id="chart" style="margin-top:10px">${chart}</div>
        <div style="margin-top:15px;height:35px;display:flex;align-items:center;gap:10px">Past ● ● ●<span style="margin-left:auto">Live · 15M · 1H</span></div>
        ${hr(28)}
        <div id="row"${row} style="margin-top:11px;height:40px;display:flex;justify-content:space-between;align-items:center"><span>BTC Up or Down 15m</span><div${slot} style="display:flex;gap:8px">${btn('Up', '#22a05a')}${btn('Down', '#d8434a')}</div></div>
        <div style="margin-top:24px;border-top:1px solid #2a2f38;padding:24px 0;height:700px">More events</div></div>
      <div style="padding-top:36px"><div style="position:sticky;top:210px;height:380px;border-radius:14px;background:#1c2028;padding:20px;padding-left:${Number(q.get('tk') ?? 20)}px"><div role="radiogroup" aria-label="Trade outcome" style="display:flex;gap:12px"><button>Up</button><button>Down</button></div></div></div>
    </main></div>`);
  if (q.get('short')) document.getElementById('chart').style.display = 'none';
  if (q.get('late')) { const r = document.getElementById('row'); r.style.display = 'none'; setTimeout(() => { r.style.display = 'flex'; }, +q.get('late')); }
  if (q.get('dock')) setTimeout(() => document.head.append(Object.assign(document.createElement('style'), { textContent: 'html{margin-right:612px!important}' })), +q.get('dock'));
  if (q.get('trace')) { // "ms:left,top" each time the deck's place changes ("-": not shown)
    const t0 = performance.now(), log = [];
    const tick = () => {
      const h = document.getElementById('pmh-deck'), b = h?.getBoundingClientRect(), at = h && b.height ? `${Math.round(b.left)},${Math.round(b.top)}` : '-';
      if (log.at(-1)?.split(':')[1] !== at) log.push(`${Math.round(performance.now() - t0)}:${at}`);
      if (performance.now() - t0 < 3500) requestAnimationFrame(tick); else console.warn('trace', log.join(' '));
    };
    tick();
  }
  pmhDeck.mount('open'); // open, so this log and the review scripts can read the deck
  setTimeout(() => {
    const host = document.getElementById('pmh-deck'), h = host.getBoundingClientRect(), c = document.querySelector('#chart').getBoundingClientRect(), r = document.getElementById('row').getBoundingClientRect();
    console.warn(`deck ${Math.round(h.left)},${Math.round(h.top)} to ${Math.round(h.bottom)} w ${Math.round(h.width)} ${host.style.display || host.style.position}; chart ${Math.round(c.top)}; row ${Math.round(r.top)}`);
    console.warn(`bar "${host.shadowRoot.querySelector('.hd span')?.textContent ?? ''}"; title bottom ${Math.round(document.querySelector('#fake main > div > div').getBoundingClientRect().bottom)}`);
    console.warn(`push ${document.getElementById('pmh-deck-push')?.textContent.slice(-60) || 'none'}`);
  }, 2200);
}

if (names[0] === 'page') fakePage();
else if (names.length === 1) {
  document.getElementById('screen').hidden = false;
  const d = await show(names[0], document.getElementById('deck'));
  // Polymarket's own chart and labels, for the page around the deck
  if (d?.px) {
    const W = 864, H = 300, pts = d.px.filter(([t]) => t >= d.start), ys = pts.map((p) => p[1]).concat(d.ptb), lo = Math.min(...ys) - 10, hi = Math.max(...ys) + 10;
    const X = (t) => ((t - d.start) / (d.end - d.start)) * W, Y = (v) => ((hi - v) / (hi - lo)) * H;
    document.getElementById('sitechart').innerHTML = `<path d="M0 ${Y(d.ptb).toFixed(1)}H${W}" style="stroke:#4a4f5c;stroke-dasharray:4 6"/><path d="M${pts.map(([t, v]) => `${X(t).toFixed(1)} ${Y(v).toFixed(1)}`).join('L')}" style="fill:none;stroke:#f0a030;stroke-width:2"/>`;
    document.getElementById('crumb').textContent = `${d.label.split(' ')[0]} · Up or Down · ${d.label.split(' ')[1]} · ${fmt.date(d.start * 1000)}, ${fmt.timeRange(d.start, d.end)} ${fmt.ZONE}`;
    document.getElementById('title').textContent = `${d.label.split(' ')[0]} Up or Down ${d.label.split(' ')[1]}`;
    document.getElementById('ptb').textContent = fmt.usd(d.ptb);
    document.getElementById('cur').textContent = fmt.usd(d.px.at(-1)[1]);
  }
} else {
  const g = document.getElementById('g');
  g.hidden = false;
  for (const name of names) {
    const sec = document.createElement('section');
    sec.innerHTML = `<h2>${name}</h2><div class="host"></div>`;
    g.append(sec);
    await show(name, sec.querySelector('.host'));
  }
}
