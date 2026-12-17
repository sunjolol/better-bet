// Docked panel (P). Classic script: content script on polymarket.us, plain <script> on extension pages.
//   globalThis.pmhPanel.create(hostEl, {embedded = false, collapsed = false, onAction = null})
//     -> {render(state, {lost = false} = {}), setWidth(px), setPalette('default'|'pm'), setTheme('classic'|'frost'|…), setAids({waves, project}), destroy()}
// render(null) draws Connecting; {lost: true} draws Engine lost over the given state. The panel only picks a layout
// from the engine's PanelState (spec G4) and formats it; it computes no domain numbers. Docking, the engine port,
// storage and the ticket hint run only when this script is a content script on polymarket.us (mount() at the end).
(() => {
  const F = globalThis.fmt, IC = globalThis.pmhIcons, CH = globalThis.pmhChart;
  const MAIN_MAX = 1293, PAGE_MIN = 1024, W_MIN = 320, W_MAX = 480, W_DEF = 360, RAIL = 48;
  const SERIES = ['btc-5m', 'btc-15m', 'eth-5m', 'eth-15m'];
  const RANK = { calm: 0, info: 1, caution: 2, stale: 3, warning: 4, break: 5, stop: 6 };
  const FLASH = { caution: 'warn', stale: 'warn', warning: 'warn', stop: 'bad' };
  const SIDE = { up: 'Up', down: 'Down' };
  const OPT = { skipWindow: 'Skip this window', break15: '15 min break', break30: '30 min break', doneToday: 'Done for today' };
  const BRK = { timed: 'ON A BREAK', window: 'SKIPPING THIS WINDOW', day: 'DONE FOR TODAY' };
  const FEEDS = [['brti', 'BTC price', 'BTC'], ['book', 'Share prices', 'Shares'], ['fills', 'Your trades', 'Trades']];
  const FEED_RANK = { live: 0, off: 1, delayed: 2, stale: 3, down: 4 };
  const TIP = {
    race: 'Leading side\nUp while BTC is above the price to beat, Down while below. In the final minute it goes by where the 60-second average is on pace to close.',
    meter: 'Lead safety\nThe middle is a coin flip; the dot moves toward the leading side as its lead grows. Past a faint mark, only a bigger-than-usual move flips it.',
    page: 'Page price lags\nPolymarket\'s page shows BTC\'s average over the last 60 seconds, so it trails the live price here. The result is that same average at the close.',
    start: 'Price to beat\nUp wins if BTC closes above it, Down if below. Both are 60-second averages of BTC: the minute before the start and the final minute.',
    lockIn: 'Final-minute bars\nOne bar a second, up or down from the price to beat. The line is their running average; at the close it decides the result.',
    countdown: 'Time left\nCountdown to this window\'s close.',
    chance: 'Chance\nThe market\'s odds for this side: halfway between the Ask and Bid below (or whichever exists). A share pays $1 if its side wins, $0 if not.',
    bid: 'Bid\nThe highest price a buyer is waiting at; selling now gets this, minus a fee. A limit buy here pays no fee but fills only if someone sells to you, maybe never.',
    pnl: 'Sell-now result\nWhat you\'d make or lose selling every share right now, after all fees.',
    outcome: 'Held to the close\nYou end with one of these amounts, after fees; "pays" is your cash back, $1 a share. Each % is the market\'s chance of that side winning.',
    target: 'Sell target\nA price to watch; nothing is ordered. It starts where Settings says (2× your money after fees unless you change it). The % is the best-case chance you can sell there before the close.',
    log: 'Results log\nThis market\'s last 10 windows, newest first: profit, loss, still open or no bet, after fees. The ringed box is this window.',
    feeds: 'Data feeds\nLive means all data is fresh. Otherwise each late feed is listed with its age, or offline: BTC price, share prices or your trades.',
    flag: 'Bet tags\nfast: placed within your re-entry window (Settings) after a loss. revenge: also at least 1.5× the stake of the bet that lost. break: placed during a break.',
    cool: 'Cool-down\nA pause for your re-entry window (Settings) after a losing bet. Nothing is blocked.',
    whales: 'Whales\nBig bets on polymarket.com worth following, or betting against, in past windows. Past results count buys here within 90 seconds of the bet, held until the window ended.',
    lights: 'Indicators\nHow many of 28 charts agree with the underdog, or with your side while you hold (the arrow). Past tests found no proven edge in more agreement.',
    value: 'Value snipe\nYour own rules from Settings. The bar fills as the favorite\'s chance nears your odds line, and it chimes when every check passes (at most once a minute).',
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const I = (n, size = 16) => IC.svg(n, { size });
  const tip = (t) => ` data-tip="${esc(t)}"`;
  // one inline box, so the unit's vertical-align works inside the flex .hv
  const U = (s) => `<span>${F.units(s).map((p, i, a) => (p.unit ? `<span class="unit${p.text === '¢' ? ' cent' : /[+−]$/.test(a[i - 1]?.text ?? '') ? ' signed' : ''}">${p.text}</span>` : esc(p.text))).join('')}</span>`;
  const mc = (x) => { const r = Math.round((x ?? 0) * 100); return r > 0 ? 'gain' : r < 0 ? 'loss' : 'zero'; };
  const c0 = (p) => F.cents(p, { dp: 0 });
  const c1 = (p) => F.cents(p, { dp: 1 });
  const usd = (x) => F.money(x, { sign: false });
  const isStale = (f) => f?.status === 'stale' || f?.status === 'down';
  const staleChip = (f) => `<span class="chip warn num fx">${f.status === 'down' ? 'offline' : `${esc(F.age(f.ageMs))} old`}</span>`;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const railMoney = (x) => { const t = F.moneyShort(x), n = /^[+−]/.test(t) ? 1 : 0; return `${t.slice(0, n)}<span class="unit${n ? ' signed' : ''}">$</span>${t.slice(n)}`; }; // "+0.8" → "+$0.8"
  const spokenSecs = (s) => { s = Math.max(0, Math.round(s || 0)); const m = Math.floor(s / 60); return [m ? plural(m, 'minute') : '', s % 60 || !m ? plural(s % 60, 'second') : ''].filter(Boolean).join(' '); };
  const spokenMoney = (x) => { const a = Math.round(Math.abs(x) * 100), d = Math.floor(a / 100), c = a % 100; return `${x < 0 ? 'minus ' : x > 0 ? 'plus ' : ''}${[d ? plural(d, 'dollar') : '', c || !d ? plural(c, 'cent') : ''].filter(Boolean).join(' ')}`; };

  // Minimal DOM morph: keeps elements (focus, hover, typed input) when only text or attributes change.
  // data-keep elements (charts) keep their children; data-k forces a replacement; data-fl (flash) survives renders.
  const tpl = document.createElement('template');
  function sync(a, b) {
    const bn = [...b.childNodes];
    bn.forEach((y, i) => {
      const x = a.childNodes[i];
      if (!x) return a.appendChild(y);
      if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName || (x.nodeType === 1 && x.getAttribute('data-k') !== y.getAttribute('data-k'))) return a.replaceChild(y, x);
      if (x.nodeType !== 1) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; return; }
      for (const { name } of [...x.attributes]) if (!y.hasAttribute(name) && name !== 'data-fl' && name !== 'viewBox') x.removeAttribute(name); // charts own their viewBox
      for (const { name, value } of y.attributes) if (x.getAttribute(name) !== value) x.setAttribute(name, value);
      if (!x.hasAttribute('data-keep')) sync(x, y);
    });
    while (a.childNodes.length > bn.length) a.lastChild.remove();
  }

  function create(hostEl, { embedded = false, collapsed = false, onAction = null } = {}) {
    const root = hostEl.attachShadow({ mode: embedded ? 'open' : 'closed' });
    const el = (tag, cls) => Object.assign(document.createElement(tag), { className: cls });
    const pmh = el('div', 'pmh'), box = el('div', 'in'), live = el('span', 'sr-only'), tipEl = el('div', 'tip');
    pmh.setAttribute('role', 'complementary');
    pmh.setAttribute('aria-label', 'BetterBet');
    pmh.dataset.dock = embedded ? 'embedded' : 'right';
    pmh.style.visibility = 'hidden';
    live.setAttribute('aria-live', 'polite');
    tipEl.setAttribute('role', 'tooltip');
    tipEl.hidden = true;
    let pending = 0;
    // a stylesheet for the shadow root: the panel stays hidden until all have loaded, then redraws (a chart measured
    // before its CSS applied would keep its unstyled size). settle() also runs if the sheet is removed before it loads.
    const css = (href) => {
      const l = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: chrome.runtime.getURL(href) });
      pending++;
      pmh.style.visibility = 'hidden';
      l.onload = l.onerror = l.settle = () => { l.onload = l.onerror = l.settle = null; if (--pending === 0) { pmh.style.visibility = ''; draw(); } };
      root.appendChild(l);
      return l;
    };
    css('ui/tokens.css');
    css('content/panel.css');
    let theme = 'classic', themeCss = [];
    const grip = embedded ? null : el('div', 'grip');
    pmh.append(box, live, tipEl, ...(grip ? [grip] : []));
    root.appendChild(pmh);

    const ui = { aids: { waves: true, project: true }, collapsed, picker: false, reason: false, bad: false, err: '', fit: 12, lastSides: null, vt: null, vid: null, rows: null, nl: '', nlAt: -Infinity, nlKind: '' };
    const flashAt = new Map();
    let S = null, L = false;
    const st = (b) => (b && !L ? ' stale' : ''); // lost mode dims whole blocks instead

    // ---------- blocks ----------
    const btns = () => `<button class="ib" data-act="dash" aria-label="Open the dashboard">${I('grid')}</button><button class="ib" data-act="collapse" aria-label="Collapse panel">${I('collapse')}</button>`;
    function header(s) {
      if (!s) return `<div class="hd"><span class="hd-ttl l">BetterBet</span><span class="sp"></span>${btns()}</div>`;
      // no-break spaces: a window across noon or midnight ("11:45 AM–12:00 PM CT") wraps after the dash instead of cutting
      const m = s.market, when = `<span class="hd-t num">${esc(`${F.timeRange(m.start, m.end)} ${F.ZONE}`).replace(/ /g, '\u00a0')}</span>`;
      if (s.mode !== 'follow') return `<div class="hd"><span class="hd-m fx">${esc(m.label)}</span>${when}<span class="sp"></span>${aidKeys(s)}${btns()}</div>`;
      const menu = ui.picker ? `<div class="menu" role="menu" aria-label="Follow series">${SERIES.map((k) => `<button role="menuitemradio" aria-checked="${k === s.follow}" data-act="follow" data-arg="${k}">${esc(k.replace('-', ' ').replace(/^\w+/, (a) => a.toUpperCase()))}</button>`).join('')}</div>` : '';
      return `<div class="hd"><button class="pick" data-act="picker" aria-haspopup="menu" aria-expanded="${ui.picker}" aria-label="Follow ${esc(m.label)}, change series">${esc(m.label)}${I('chevron', 14)}</button>${when.replace('class="hd-t', 'class="hd-t w-only')}<button class="txt" data-act="open">Go to market${I('external', 14)}</button><span class="sp"></span>${btns()}${menu}</div>`;
    }

    // the two reading-aid keys (BTC only; the engine sends aids null otherwise); icon only in a narrow panel. Their past
    // record (data/aid-records.json plus every graded watched window) sits in the tip: it never changes during a window, so it has no row.
    function aidKeys(s) {
      if (!s.aids) return '';
      const R = s.aids.record ?? {}, pc = (v) => `${Math.round(v * 100)}%`, w = R.waves, p = R.project, n = (x) => x.toLocaleString('en-US');
      const T = {
        waves: `Waves\nNumbers this window's swings and draws the box Elliott rules give for the next one. ${w ? `In ${n(w.n)} past windows it hit its target ${pc(w.hit)} of the time; a random target hit ${pc(w.luck)}.` : 'Its past record is not available.'}`,
        project: `Project\nThe cone shows where BTC stayed 8 times in 10, sized to this chart's swings. ${p?.picks ? `In ${n(p.picks)} past windows the past charts' majority picked the winner ${pc(p.right)} of the time. BTC's side at half-time won ${pc(p.side)}.` : 'Its past record is not available.'}`,
      };
      const key = (k, c, name) => `<button class="ak ${c}" data-act="aid" data-arg="${k}" aria-pressed="${!!ui.aids[k]}" aria-label="${name}"${tip(T[k])}>${I(k, 14)}<span class="ak-l">${name}</span><i></i></button>`;
      return `${key('waves', 'w', 'Waves')}${key('project', 'p', 'Project')}<span class="hd-sep"></span>`;
    }

    function strip(v) {
      const ic = `<span class="v-ic">${I(v.icon)}</span>`;
      const cnt = v.count > 1 ? `<span class="v-n num fx">×${v.count}</span>` : '';
      const note = v.staleNote ? `<span class="v-note">${I('stale')}<span class="num">${esc(v.staleNote)}</span></span>` : '';
      const btn = v.ack ? ['ack', v.ack.label, v.ack.key] : v.action ? [v.action.kind, v.action.label, ''] : null;
      if (!btn) return `<div class="vd t-${v.tier}" data-k="1">${ic}<span class="v-tx l">${esc(v.text)}</span>${cnt}<span class="sp"></span>${v.figure ? `<span class="v-fig num fx">${esc(v.figure)}</span>` : ''}${note}</div>`;
      return `<div class="vd t-${v.tier}" data-k="2">${ic}<div class="v-ln"><div class="v-row"><span class="v-tx l">${esc(v.text)}</span>${cnt}</div>${v.figure ? `<div class="v-fig num">${esc(v.figure)}</div>` : ''}</div>${note}<button class="btn" data-act="${btn[0]}" data-arg="${esc(btn[2])}">${esc(btn[1])}</button></div>`;
    }

    // the race: which side is ahead, how safe the lead is (meter) and the countdown; the live gap is tagged on the chart
    function hero(s) {
      const P = s.position, idx = s.index, m = s.market, brti = s.feeds.brti, A = m.asset.toUpperCase();
      const lab = (t, extra = '') => `<span class="h-lab"><span class="micro l">${t}</span>${extra}</span>`;
      const usdPtb = (x) => esc(F.usd(x, x >= 10000 ? 0 : 2));
      if (s.phase === 'pre') {
        return lab('STARTS IN') + `<span class="h-rt">${esc(m.horizon)} window</span>`
          + `<div class="h-val wide"><span class="hv num">${F.countdown(s.clock.secsToStart)}</span></div>`
          + `<div class="h-s1 l"${tip(TIP.start)}>Price to beat set at ${esc(F.clock(m.start * 1000))} ${F.ZONE}</div>`;
      }
      if (s.phase === 'settling') {
        const o = P && (P.side === 'up' ? 'down' : 'up');
        const sub = P ? `If ${SIDE[P.side]} won: <span class="${mc(P.ifWin)}">${F.money(P.ifWin)}</span> · if ${SIDE[o]} won: <span class="${mc(P.ifLose)}">${F.money(P.ifLose)}</span>` : 'Result in a few seconds';
        return lab('WINDOW CLOSED') + `<div class="h-val wide sm"><span class="hv">Settling</span></div><div class="h-s1 l num">${sub}</div>`;
      }
      if (s.phase === 'settled' && s.result) {
        const r = s.result, w = r.upWon ? 'up' : 'down', won = `${w.toUpperCase()} WON`;
        const chip = r.official ? `<span class="chip ol h-rt">official${I('check', 12)}</span>` : '<span class="chip ol h-rt">not official yet</span>';
        const s1 = r.margin == null ? '' : `<div class="h-s1 l num"${tip(TIP.start)}>${A} closed ${esc(F.gap(r.margin, r.ptb))} the price to beat</div>`;
        // the user's own result is the hero; the market's winner moves to the label
        if (r.mine) return lab('YOUR RESULT ·', `<span class="micro h-w ${w}">${I(w, 12)}${won}</span>`) + chip + `<div class="h-val wide"><span class="hv num ${mc(r.mine.net)}">${U(F.money(r.mine.net))}</span><span class="h-af">after fees</span></div>` + s1;
        return lab('RESULT') + chip + `<div class="h-val wide"><span class="hv ${w}">${I(w, 36)}${won}</span><span class="h-af">you had no bet</span></div>` + s1;
      }
      // live or final minute
      const cd = `<span class="h-cd num"${tip(TIP.countdown)}><span>${F.countdown(s.clock.secsLeft)}</span><span class="micro">LEFT</span></span>`;
      if (!idx?.leader) return `<div class="h-val"><span class="hv">${F.DASH}</span></div>${cd}<div class="h-wait l">Waiting for the ${A} price</div>`;
      const bs = isStale(brti), ld = idx.leader, li = s.phase === 'final' ? s.lockIn : null;
      const val = `<div class="h-val"><span class="hv ${ld}${st(bs)}"${tip(TIP.race)}>${I(ld, 36)}${ld.toUpperCase()}</span>${bs ? staleChip(brti) : ''}</div>`;
      // at most one line: Polymarket's lagging number, else a price to beat not final yet. The final minute has no line:
      // what it takes to flip it there can't be said without the 60-second average (two cold reads misread every version)
      const flip = !li && idx.avgGap != null && (idx.avgGap >= 0) !== (idx.gap >= 0);
      const note = flip ? `<div class="h-s1 warn l${st(bs)}"${tip(TIP.page)}><span class="w-only">Polymarket's page still shows ${SIDE[idx.avgGap >= 0 ? 'up' : 'down']}: its BTC price lags</span><span class="w-hide">Page still shows ${SIDE[idx.avgGap >= 0 ? 'up' : 'down']}: its BTC price lags</span></div>`
          : idx.projected && !li ? `<div class="h-s1 warn l num${st(bs)}"${tip(TIP.start)}>Price to beat not final yet: about ${usdPtb(idx.ptb)}</div>` : '';
      return val + cd + meter(idx, bs) + note;
    }

    // how safe the lead is: the dot slides from the middle (coin flip) toward the leader; the faint marks are one usual move
    function meter(idx, bs) {
      if (idx?.z == null) return '<div class="h-mtr"></div>';
      const z = clamp(idx.z, -3, 3), side = z >= 0 ? 'up' : 'down', p = 50 + (z / 3) * 50, [a, b] = z >= 0 ? [50, p] : [p, 50];
      return `<div class="h-mtr${st(bs)}"${tip(TIP.meter)}><span class="mtr-e down">DOWN</span><div class="mtr"><div class="mtr-t"></div><div class="mtr-f" style="left:${a}%;width:${b - a}%;background:var(--${side}-tint)"></div>`
        + `<div class="mtr-s" style="left:33.3%"></div><div class="mtr-s" style="left:66.7%"></div><div class="mtr-c"></div><div class="mtr-m" style="left:${p}%;background:var(--${side}-solid)"></div></div><span class="mtr-e up">UP</span></div>`;
    }

    // The trailing side's way back in the final minute, in plain price terms. The rest of the window must average past
    // flipGap (vs the start) to flip the result; from the live price that is this move, made now and held to the close.
    function nowCard(s, dz) {
      const li = s.phase === 'final' ? s.lockIn : null, lb = s.phase === 'pre' || s.phase === 'settling' || (s.phase === 'settled' && !!s.result);
      let part = `<svg class="kn" data-keep aria-hidden="true"></svg>`;
      if (li) part += `<div class="li-cap micro"${tip(TIP.lockIn)}>FINAL MINUTE · 1 BAR A SECOND</div><svg class="li${st(isStale(s.feeds.brti))}" data-keep aria-hidden="true"${tip(TIP.lockIn)}></svg>`;
      if (!s.chart) part += `<div class="ch-wait">Waiting for the ${esc(s.market.asset.toUpperCase())} price</div>`;
      // shorter decision cards hand their height to the chart (--dz), so nothing below moves
      return `<section class="card now" style="--dz:${dz}px" aria-label="${esc(nowLabel(s))}"><div class="hero${lb ? ' lab' : ''}${L ? ' stale' : ''}">${hero(s)}</div><div class="ch${li ? ' fin' : ''}">${part}</div></section>`;
    }

    function nowLabel(s) {
      const P = s.position, idx = s.index, kind = `${s.phase}${P ? 'h' : ''}`;
      if (kind === ui.nlKind && s.now - ui.nlAt < 10000) return ui.nl;
      const left = `${spokenSecs(s.clock.secsLeft)} left`;
      let t;
      if (s.phase === 'pre') t = `Window starts in ${spokenSecs(s.clock.secsToStart)}`;
      else if (s.phase === 'settling') t = 'Window closed, settling';
      else if (s.phase === 'settled') t = s.result ? `${SIDE[s.result.upWon ? 'up' : 'down']} won${s.result.mine ? `, you ${spokenMoney(s.result.mine.net)} after fees` : ''}` : 'Window closed';
      else if (P) t = `Holding ${plural(Math.round(P.qty), 'share')} of ${SIDE[P.side]}, ${P.sellNow ? `${P.sellNow.net >= 0 ? 'profit' : 'loss'} now ${spokenMoney(P.sellNow.net)} after fees` : 'no live prices'}, ${left}`;
      else if (idx?.leader) t = `${SIDE[idx.leader]} ahead, ${s.market.asset.toUpperCase()} ${plural(Math.round(Math.abs(idx.gap)), 'dollar')} ${idx.gap >= 0 ? 'above' : 'below'} the price to beat, ${left}`;
      else t = `Waiting for the price, ${left}`;
      Object.assign(ui, { nl: t, nlAt: s.now, nlKind: kind });
      return t;
    }

    function allInTip(x) {
      let t = `Ask\nCheapest buy now: ${c0(x.ask)} + ${c1(x.fee)} fee = ${c1(x.allIn)} a share${x.feeShare >= 0.05 ? ' (amber fee: 5%+ of the price)' : ''}.\nHeld to the close, it must win ${F.pct(x.allIn, 1)} of the time to break even.`;
      if (x.ask != null && x.bid != null) t += `\nSelling straight back gets ${c0(x.bid)}, minus a fee.`;
      return t;
    }

    // one box per side, the side's color down its left edge: its chance big, then buy price, bid and share value
    function sideBox(k, x, chance, s, cool, np) {
      const old = x.source === 'history' && !(x.ageMs <= 90000), v = st(x.source === 'ws' && isStale(s.feeds.book)), has = x.ask != null && !old;
      const big = `<div class="sb-p"${tip(TIP.chance)}><span class="sb-c num ${k}${v}">${chance == null ? F.DASH : F.pct(chance)}</span><span class="ms${v}">chance</span></div>`;
      const buy = `<div class="sb-r num l${v}"${has ? tip(allInTip(x)) : ''}><span class="ms">Ask</span> ${has ? `<b>${c0(x.ask)}</b> <span class="${x.feeShare >= 0.05 ? 'warn' : 'ms'}">+ ${c1(x.fee)}<span class="n-hide"> fee</span></span>` : old ? `prices ${F.age(x.ageMs)} old` : 'no sellers'}</div>`;
      const bid = `<div class="sb-r num l${v}"${tip(TIP.bid)}><span class="ms">Bid</span> ${x.bid != null && !old ? `<b>${c0(x.bid)}</b>` : F.DASH}</div>`;
      return `<div class="card sc s-${k}${cool ? ' stale' : ''}"><div class="row"><span class="sd ${k}">${I(k, 14)}${k.toUpperCase()}</span><span class="sp"></span>${v ? staleChip(s.feeds.book) : ''}</div>`
        + `${big}${buy}${bid}${np ? '' : valueRow(x, has, s, v)}</div>`;
    }

    // share value: what a share bought here returned in past windows minus its cost (fee included);
    // pink only when the whole likely range is below zero, green when above; under 10 wins or losses is too few (h.few)
    function valueRow(x, has, s, v) {
      const h = has ? x.hist : null, A = s.market.asset.toUpperCase();
      if (!h) return `<div class="sb-r l"${x.ask == null ? tip('No sellers\nNobody is selling this side right now, so there is no price to judge.') : ''}><span class="ms">Share value</span> <span class="ms">${x.ask == null ? F.DASH : 'no history here'}</span></div>`;
      const [tone, word] = h.few ? ['', 'unclear'] : h.lo > 0 ? ['gain', 'good value'] : h.hi < 0 ? ['loss', 'overpriced'] : ['', 'unclear'];
      const where = h.scope === 'cell' ? `${A} ${s.market.horizon} windows at about this price and time left` : h.scope === 'price' ? `${A} ${s.market.horizon} windows at about this price, any time left` : `${A} 15m windows at about this price, any time left`;
      const t = `Share value\nPast ${where}: won ${F.pct(h.win)} of ${F.num(h.n)} windows, ${F.cents(h.ev, { sign: true, dp: 1 })} a share after fees (likely ${F.cents(h.lo, { sign: true })} to ${F.cents(h.hi, { sign: true })}).\n${word === 'unclear' ? 'Unclear: could be luck (the range crosses 0, or too few results).' : word === 'overpriced' ? 'Overpriced: reliably returned less than it cost.' : 'Good value: reliably returned more than it cost.'}`;
      return `<div class="sb-r num l${v}"${tip(t)}><span class="ms">Share value</span> <b class="${tone}">${F.cents(h.ev, { sign: true })}</b><span class="sv-w ms ${tone}"> · ${word}</span></div>`;
    }

    // holding: what you have now, what each ending pays with its chance, and a sell target you tune with − and +
    function posCard(s) {
      const P = s.position, side = P.side, o = side === 'up' ? 'down' : 'up', bs = isStale(s.feeds.book), v = st(bs), T = P.target, sn = P.sellNow;
      const pct = (x) => (x == null ? '?%' : F.pct(x)); // no odds: say so, never an amount without its chance
      const wo = P.winOdds == null ? null : Math.round(P.winOdds * 100) / 100; // whole percents, so the two add to 100
      const wt = T.touch == null ? null : Math.round(T.touch * 100) / 100;
      const plLab = !sn ? '<span class="n-hide">SHARE </span>PRICES OFFLINE' : sn.partial ? `ONLY ${F.qty(sn.qtyFilled)} OF ${F.qty(P.qty)} SELL` : `${sn.net >= 0 ? 'PROFIT' : 'LOSS'}<span class="pc-now"> NOW</span>`;
      const plTip = `${TIP.pnl}${sn ? ` Selling ${F.qty(sn.qtyFilled)} now gets ${c0(sn.avgPx)} each, minus a ${usd(sn.fee)} fee.` : ''}`;
      const avg = P.avgEntry == null ? '' : ` (${F.pct(P.avgEntry)})`;
      const avgTip = P.avgEntry == null ? '' : tip(`Your entry\nYou paid ${c0(P.avgEntry)} a share on average (${F.pct(P.avgEntry)} odds), fees not included.${P.exitBE != null ? ` With fees, you break even selling at ${c0(P.exitBE)}.` : ''}`);
      const head = `<div class="pc-h"><span class="pc-s ${side}"${avgTip}>${I(side, 16)}<span>${side.toUpperCase()} – ${F.qty(P.qty)}<span class="n-hide"> SHARES</span>${avg}</span></span><span class="sp"></span>${bs && !L && sn ? staleChip(s.feeds.book) : ''}`
        + `<span class="pc-pl"${tip(plTip)}><span class="micro${sn?.partial ? ' warn' : ''}">${plLab}</span><span class="pc-n num ${sn ? mc(sn.net) : ''}${v}">${sn ? F.money(sn.net) : F.DASH}</span></span></div>`;
      // pay: cash back at the close if this side wins ($1 a share), shown only on the held side's box
      const oc = (k, odds, amt, pay) => `<div class="pc-o"><span class="pc-ol ${k}">${I(k, 12)}${k.toUpperCase()} WINS${pay == null ? '' : `<span class="pc-pay ms num"><span class="pc-payw">pays </span>${usd(pay)}</span>`}</span><span class="pc-ov"><span class="num${v}">${pct(odds)}</span><span class="num ${mc(amt)}">${F.money(amt)}</span></span></div>`;
      const outs = `<div class="pc-oo"${tip(TIP.outcome)}>${oc(side, wo, P.ifWin, P.qty)}${oc(o, wo == null ? null : 1 - wo, P.ifLose)}</div>`;
      const ctl = `<span class="tg"><button class="ib" data-act="target" data-arg="-1" aria-label="Lower the sell target one cent">${I('minus', 14)}</button><span class="tgt-v num">${T.px == null ? F.DASH : c0(T.px)}</span><button class="ib" data-act="target" data-arg="1" aria-label="Raise the sell target one cent">${I('plus', 14)}</button></span>`;
      // price ÷ target is the most a calibrated price allows (it can jump at the close), so it is shown as a ceiling
      const res = T.px == null ? '' : T.hit ? `<span class="pc-tc gain">At target</span>` : `<span class="pc-tl${v}">up to</span><span class="pc-tc num${v}">${pct(wt)}</span><span class="pc-tl n-hide${v}">to get there</span>`;
      // never reaching the target before the close means this side lost: it has to pass the target to win
      const sub = T.px == null ? '<div class="pc-ts"><span class="ms">No default target. Press + to set one.</span></div>' : T.hit ? `<div class="pc-ts"><span class="ms">${SIDE[side]} sells for ${c0(T.px)} or more right now</span></div>`
        : `<div class="pc-ts"><span><span class="num ${mc(T.net)}">${F.money(T.net)}</span><span class="ms"> if it gets there</span></span><span><span class="num ${mc(P.ifLose)}">${F.money(P.ifLose)}</span><span class="ms"> if <span class="n-hide">it never does</span><span class="n-only">not</span></span></span></div>`;
      return `<div class="card pc s-${side}">${head}${outs}<div class="pc-t"${tip(T.note ? `${TIP.target}\n${T.note}` : TIP.target)}><div class="pc-tr"><span class="micro">TARGET</span>${ctl}<span class="sp"></span>${res}</div>${sub}</div></div>`;
    }

    // value snipe: a heat bar toward the user's odds line and one check per rule; green when all hold (engine: s.value)
    function valueBar(s) {
      const v = s.value;
      if (!v) return '';
      const on = v.timeOk && v.rangeOk === true && !v.quiet, n = on ? Math.round(v.heat * 12) : 0;
      const heat = (x) => (x < 0.5 ? `color-mix(in oklch, var(--warn) ${Math.round(x * 200)}%, var(--text-off))` : `color-mix(in oklch, var(--gain) ${Math.round((x - 0.5) * 200)}%, var(--warn))`);
      const segs = Array.from({ length: 12 }, (_, i) => `<i${i < n ? ` style="background:${heat((i + 1) / 12)}"` : ''}></i>`).join('');
      const g = (ok, t) => `<span class="g${ok === true ? ' ok' : ok === false ? ' no' : ''}">${ok === true ? I('check', 12) : ok === false ? I('close', 12) : ''}${t}</span>`;
      const time = g(v.timeOk, `${F.countdown(v.secsLeft)} left${v.timeOk ? '' : ` · over ${F.countdown(v.minSecs)}`}`);
      // "$41 above the price to beat"; "$41 above", as the chart's chips read, where the row has no room (.vb-gates.long)
      const dist = g(v.rangeOk, v.gap == null ? `${F.DASH} from the price to beat` : `${esc(F.gap(v.gap, s.index?.ptb))}<span class="pb"> the price to beat</span>${v.rangeOk === false ? ` · max ${esc(F.usd(v.maxGap, 0))}` : ''}`);
      const odds = v.quiet ? g(null, `paused · ${v.quiet}`) : !on ? '' : v.odds == null ? g(null, 'waiting for prices') : v.hit ? g(true, F.pct(v.odds)) : g(null, `${Math.round((v.minOdds - v.odds) * 100)} points to go`);
      const col = v.hit && !v.quiet ? 'var(--gain)' : on && v.odds != null ? heat(v.heat) : 'var(--text-3)', hit = v.hit && !v.quiet;
      const say = `Value: ${v.odds == null ? 'no prices' : `${SIDE[v.side]} ${F.pct(v.odds)} of ${F.pct(v.minOdds)}`}${hit ? ', value buy' : v.quiet ? `, paused for the ${v.quiet}` : ''}`;
      return `<section class="card vb${hit ? ' hit' : on ? '' : ' off'}" aria-label="${esc(say)}"${tip(TIP.value)}><div class="vb-top"><span class="micro vb-lab">${hit ? `${I('bell', 13)}VALUE BUY` : 'VALUE'}</span><div class="vb-bar">${segs}</div>`
        + `<span class="vb-odds num"><span class="sd ${v.side}">${I(v.side, 14)}${v.side.toUpperCase()}</span><span style="color:${col}">${v.odds == null ? F.DASH : F.pct(v.odds)}</span><span class="ms">/ ${F.pct(v.minOdds)}</span></span></div>`
        + `<div class="vb-gates num${v.quiet || (on && !v.hit) ? ' long' : ''}">${time}${dist}${odds}</div>${lightsRow(v.lights)}</section>`;
    }

    // Whales: one feed of whale moves worth copying (engine s.whale; research/whale_copy.mjs). Three fixed lines, so a
    // signal never moves the rest of the panel. Idle: what it watches and today's signals. A signal: the side to buy, the
    // move behind it, the price now, and that kind's record. Two kinds pointing opposite ways: both, flagged.
    function whaleCard(s) {
      const W = s.whale;
      if (!W) return '';
      const age = (t) => Math.max(0, Math.round(s.now / 1000 - t)); // at: the whale's bet, in seconds
      const ago = (t) => { const n = age(t); return n < 60 ? `${n} second${n === 1 ? '' : 's'} ago` : `${Math.floor(n / 60)} min ${n % 60} s ago`; };
      // what buying that side made in past windows like this one (engine/whales.js recordOf): per share, after fees
      const made = (x) => `buying ${SIDE[x.side]} ${x.rec.cents < 0 ? 'lost' : 'made'} ${F.cents(Math.abs(x.rec.cents), { dp: 1 })} a share`;
      const rec = (x) => `In ${F.num(x.rec.n)} past windows ${x.rec.two ? 'where two signals agreed' : 'with this signal'}, ${made(x)} on average, after fees.`;
      const recTip = (x) => `Buying ${SIDE[x.side]} won ${F.pct(x.rec.won)} of the time, at ${c0(x.rec.paid)} a share on average, bought within 90 seconds of the whale's bet and held to the end.`;
      const cost = (A) => (A.ask == null ? `${SIDE[A.side]} has no sellers right now.` : `${SIDE[A.side]} costs <b class="num">${c0(A.ask)}</b> now.`);
      // near: the price here when BetterBet first saw the signal, the price its record was bought at (none if seen late)
      const near = (A) => (A.askAt == null ? '' : ` near <b class="num">${c0(A.askAt)}</b>`);
      const side = (k) => `<span class="sd ${k}">${I(k, 14)}${k.toUpperCase()}</span>`;
      const today = W.today ? `<span class="lt-n num">${W.today.n ? `Today: ${W.today.n} signal${W.today.n === 1 ? '' : 's'}, ${W.today.won} won` : 'No signals today'}</span>` : '';
      const A = W.sig, B = W.other;
      if (!A) {
        return `<section class="card wh"${tip(TIP.whales)}><div class="wh-r"><span class="micro vb-lab">WHALES</span><span class="wh-t">No whale signal yet in this window</span><span class="sp"></span>${today}</div>`
          + `<div class="wh-r ms">${W.wait ? "Waiting for polymarket.com's bets." : `Watching ${W.on} kind${W.on === 1 ? '' : 's'} of whale move on polymarket.com.`}</div><div class="wh-r ms">${W.last ? esc(W.last) : ''}</div></section>`;
      }
      if (B) {
        // each side's record is from past windows where a later signal pointed the other way (engine/whales.js vsFirst, vsLater)
        const one = (x) => `<div class="wh-r">${side(x.side)}<span class="wh-t">${esc(x.short)}</span><span class="sp"></span><span class="ms num">${esc(made(x))}</span></div>`;
        return `<section class="card wh mix"${tip('Whales disagree\nTwo signals in this window point opposite ways. Each figure is what buying that side made a share on average, after fees, in past windows where this happened.')}><div class="wh-r"><span class="micro vb-lab">${I('caution', 13)}WHALES DISAGREE</span><span class="wh-t ms">Signals point both ways. In ${F.num(A.rec.n)} past windows like this, on average after fees:</span></div>${one(A)}${one(B)}</section>`;
      }
      return `<section class="card wh sig ${A.side}"${tip(`${A.kindTip}\n\n${recTip(A)}`)}><div class="wh-r"><span class="micro vb-lab">${I('bell', 13)}WHALES</span><span class="wh-go">Buy ${side(A.side)}</span><span class="wh-t ms">${near(A)} and hold until the window ends</span><span class="sp"></span><span class="ms num">${ago(A.at)}</span></div>`
        + `<div class="wh-r"><span class="wh-t">${A.also ? `${esc(A.short)}. <b>${esc(A.also)}</b>` : esc(A.what)} ${cost(A)}</span></div><div class="wh-r ms"><span class="wh-t">${esc(rec(A))}</span></div></section>`;
    }

    // value-snipe indicators (engine lib/lights.js): 10 dots read toward the underdog, or the side held (L.side), in groups trend · pullback · turn.
    // A dot fills with the share of its charts that agree and turns solid when all do; hollow while candles load.
    function lightsRow(L) {
      const wait = { known: false, k: 0, n: 1, lit: false, tip: 'Light\nWaiting for candles.' };
      const list = L?.lights ?? Array.from({ length: 10 }, (_, i) => ({ ...wait, group: i < 6 ? 'trend' : i < 9 ? 'pullback' : 'turn' }));
      const dots = list.map((l, i) => `${i && l.group !== list[i - 1].group ? '<b class="lt-gap"></b>' : ''}<i class="lt${l.lit ? ' on' : l.known ? '' : ' unk'}" style="--p:${l.known ? Math.round((l.k / l.n) * 55) : 0}%"${tip(l.tip)}></i>`).join('');
      const who = L ? `<span class="sd ${L.side}">${I(L.side, 12)}</span>` : '';
      return `<div class="vb-lt"><span class="micro vb-lab"${tip(TIP.lights)}>INDICATORS</span><span class="lt-row">${dots}</span><span class="lt-n num"${tip(TIP.lights)}>${who}${L ? L.k : F.DASH}<span class="ms">/${L ? L.n : 28}</span></span></div>`;
    }

    // the decision zone is sized for the holding card; the shorter side boxes give the rest to the chart
    function zoneCut(s) {
      if (s.stop || s.position) return 0;
      if (s.phase === 'settled') return 40;
      const sd = s.sides ?? (s.phase === 'settling' && ui.lastSides?.slug === s.market.slug ? ui.lastSides.sides : null);
      return !sd || noPast(sd) ? 58 : 40;
    }

    const noPast = (sd) => !sd.up?.hist && !sd.down?.hist;

    function decision(s, dz) {
      const frozen = s.phase === 'settling', dec = (html) => `<div class="dec${frozen || L ? ' stale' : ''}" style="--dz:${dz}px">${html}</div>`;
      if (s.position) return dec(posCard(s));
      const c = s.cooldown, m = s.market, cd = c && !s.brk ? (c.until - s.now) / 1000 : 0; // a break overlay outranks the cool-down
      const coolTip = tip(`${TIP.cool}${c?.typicalSecs != null ? ` You usually bet again ${c.typicalSecs}s after a loss.` : ''}`);
      const drain = cd >= 1 ? `<div class="drain"><div style="width:${clamp(cd / c.lengthSecs, 0, 1) * 100}%"></div></div>` : '';
      const lost = c ? `after losing ${usd(-c.after)}` : '';
      if (s.phase === 'settled') {
        if (cd >= 1) {
          // no loss amount here: the result right above already shows it
          return dec(`<div class="card cl"${coolTip}><div class="row"><span class="micro">COOL-DOWN</span></div>`
            + `<div class="cl-cd num">${F.countdown(cd)}</div>${drain}<div class="cl-n">${c.typicalSecs != null ? `After a loss you usually bet again within ${c.typicalSecs}s.` : 'A short pause after a loss.'}</div></div>`);
        }
        return dec(`<button class="card cl nx" data-act="next"><span class="nx-t">Next window${I('chevron', 14)}</span>`
          + `<span class="nx-s num l">${esc(`${F.timeRange(m.end, 2 * m.end - m.start)} ${F.ZONE}`)} · live now · ${F.countdown(s.clock.nextSecsLeft)} left</span></button>`);
      }
      const sides = s.sides || (frozen && ui.lastSides?.slug === s.market.slug ? ui.lastSides.sides : null);
      if (!sides) return dec(`<div class="card ph">${s.phase === 'pre' ? 'Trading opens when the window starts' : frozen ? 'Result in a few seconds' : 'Waiting for prices'}</div>`);
      const cool = cd >= 1 && !frozen;
      const over = cool ? `<div class="cd-o"${coolTip}><div class="cd-h">${I('break')}<span class="micro">COOL-DOWN</span></div><div class="cd-cd num">${F.countdown(cd)}</div><div class="cd-a num">${lost}</div>${drain}</div>` : '';
      const u = sides.up, fresh = !(u.source === 'history' && !(u.ageMs <= 90000));
      const p = !fresh ? null : u.ask != null && u.bid != null ? (u.ask + u.bid) / 2 : u.ask ?? u.bid; // one side quoted: the price that exists
      const um = p == null ? null : Math.round(p * 100) / 100; // whole percents, so the sides add to 100
      const np = noPast(sides);
      return dec(sideBox('up', sides.up, um, s, cool, np) + sideBox('down', sides.down, um == null ? null : 1 - um, s, cool, np) + over);
    }

    // one box per recent window of this market, newest on the left: green won, red lost (after fees), hollow no bet
    // the first box is the window happening now (ringed): a bet still held shows what selling now would net, every tick
    function resultsLog(log, s) {
      const len = s.market.end - s.market.start, WORD = { win: 'Won', loss: 'Lost', none: 'No bet', open: 'No result yet' };
      const say = (x) => (!x.live ? (x.net == null ? WORD[x.r] : `${F.money(x.net)} after fees`)
        : x.r === 'none' ? 'No bet yet' : x.net == null ? 'Open bet, no share price right now' : `${F.money(x.net)} after fees${x.held ? ' if you sold now' : ''}`);
      const box = (x) => `<span class="lg ${x.r}${x.live ? ' live' : ''}"${tip(`${x.live ? 'This window · ' : ''}${F.timeRange(x.start, x.start + len)} ${F.ZONE}\n${say(x)}`)}></span>`;
      const words = log.map((x) => (x.live ? `this window ${say(x)}` : WORD[x.r])).join(', ');
      return `<div class="bar"><span class="micro"${tip(TIP.log)}>RESULTS LOG</span><div class="lgs" role="img" aria-label="Newest first: ${esc(words)}">${log.map(box).join('')}</div></div>`;
    }

    function tapeRow(r, s) {
      const net = r.status === 'open' ? `<span class="tr-n open num ${r.sellNow == null ? 'zero' : mc(r.sellNow)}"${tip('Open bet\nYour profit or loss if you sold now, after all fees.')}>${F.money(r.sellNow)}</span>`
        : r.status === 'unresolved' ? '<span class="tr-n tr-u">unresolved</span>'
          : `<span class="tr-n num"><span class="dot ${mc(r.net)}"></span>${F.money(r.net)}</span>`;
      const exit = r.status === 'open' ? 'open' : r.status === 'settled' ? 'held to end' : r.exit != null ? c0(r.exit) : F.DASH;
      // 'fast' alone has cost little in real histories, so it stays neutral and amber keeps its meaning
      const flags = r.flags.map((f) => `<span class="chip ${f === 'fast' ? 'ol' : 'warn'}"${tip(TIP.flag)}>${esc(f)}</span>`).join('');
      return `<div class="tr" data-slug="${esc(r.slug)}"><span class="tr-t num">${F.clock(r.t0)}</span>`
        + `<span class="tr-s"><span class="${r.side}">${I(r.side, 12)}</span><span class="sr-only">${SIDE[r.side]}</span>${esc(r.horizon)}${r.asset !== s.market.asset ? `<span class="ac">${esc(r.asset)}</span>` : ''}</span>`
        + `<span class="tr-p num l">${c0(r.entry)} → ${exit}</span>${flags}<span class="sp"></span><span class="tr-f num">fee ${usd(r.fees)}</span>${net}</div>`;
    }

    function tape(s, empty, dim) {
      const all = s.tape || [], rows = s.position ? all.filter((r) => !(r.status === 'open' && r.slug === s.market.slug)) : all;
      const total = s.tapeTotal - (all.length - rows.length), fit = Math.max(1, ui.fit);
      const n = rows.length > fit || total > rows.length ? Math.min(rows.length, fit - 1) : rows.length;
      const more = total - n;
      const body = !rows.length && !total ? `<div class="empty">${s.position ? 'No other bets today' : empty}</div>`
        : rows.slice(0, n).map((r) => tapeRow(r, s)).join('') + (more > 0 ? `<div class="more"><span class="num">+${more} more</span>·<button data-act="journal">Journal${I('chevron', 12)}</button></div>` : '');
      const t = s.today, lab = s.key === 'ok' && t.bets > 0 ? `TODAY · <span class="num ${mc(t.net)}">${F.money(t.net)}</span> after <span class="num">${usd(t.fees)}</span> fees` : 'TODAY';
      return `<div class="tape${dim ? ' stale' : ''}"><div class="micro"><span class="l">${lab}</span></div>${body}</div>`;
    }

    function discipline(s) {
      if (s.key === 'none' || s.key === 'bad') {
        const [t, b] = s.key === 'none' ? ['Add your API key to track P&amp;L and limits', 'Add key'] : ['Your API key was rejected', 'Fix'];
        return `<div class="dis"><div class="nokey"><span class="nk-t">${t}</span><span class="sp"></span><button class="btn" data-act="settings">${b}</button></div>${tape(s, 'Your bets appear here once a key is added')}</div>`;
      }
      const dim = s.key === 'limited' || isStale(s.feeds.fills);
      // the loss, fee and losing-streak limits warn through the guard banner; the dashboard shows their bars
      return `<div class="dis">${s.log ? `<div class="bars${dim ? ' stale' : ''}">${resultsLog(s.log, s)}</div>` : ''}${tape(s, 'No bets today', dim)}</div>`;
    }

    function stopCard(s, mode) {
      const c = s.stop, secs = Math.ceil((c.unlockAt - s.now) / 1000);
      const opts = [c.primary, ...c.options.filter((o) => o !== c.primary)];
      const val = (l) => (l.kind === 'money' ? `<span class="num ${mc(l.value)}">${F.money(l.value)}</span>` : `<span class="num">${l.kind === 'fee' ? usd(l.value) : F.num(l.value)}</span>`);
      const cont = secs > 0 ? `<button class="lk" disabled>Continue anyway (${secs})</button>`
        : ui.reason ? `<input type="text" maxlength="24" placeholder="One word: why?" aria-label="One word: why?" spellcheck="false" autocomplete="off"${ui.bad ? ' aria-invalid="true"' : ''}><button class="btn" data-act="cont">Continue</button>`
          : '<button class="lk" data-act="reason">Continue anyway</button>';
      const P = s.position, name = (o) => (o === 'doneToday' && P ? 'Done after this bet' : OPT[o] || esc(o));
      return `<section class="stopc ${mode}" data-k="stop"><div class="st-h" role="alert">${I('stop')}<span>${esc(c.headline).replace(/([−+])\$/g, '$1\u2060$')}</span></div>`
        + `<div class="st-ls">${c.lines.map((l) => `<div class="st-l"><span class="l">${esc(l.label)}</span><span class="sp"></span>${val(l)}</div>`).join('')}</div>`
        + `<div class="st-b">${P ? `<div class="st-pos num">Your bet stays open · ${P.sellNow ? `${P.sellNow.net >= 0 ? 'profit' : 'loss'} now ${F.money(P.sellNow.net)}` : 'no live prices'}</div>` : ''}${opts.map((o, i) => `<button class="btn${i ? '' : ' pri'}" data-act="g" data-arg="${o}">${name(o)}</button>`).join('')}</div>`
        + `<div class="st-c">${cont}</div>${ui.err ? `<div class="st-err" role="status">${esc(ui.err)}</div>` : ''}</section>`;
    }

    function breakWrap(s, inner, grow = false) {
      const b = s.brk;
      const cd = b.kind === 'day' ? `<div class="bk-cd day num">until ${esc(F.clock(b.until))} ${F.ZONE}</div>` : `<div class="bk-cd num">${F.countdown((b.until - s.now) / 1000)}</div>`;
      return `<div class="bk${grow ? ' grow' : ''}" data-k="brk"><div class="bk-c" inert>${inner}</div><div class="bk-o"><div class="micro">${BRK[b.kind] || 'ON A BREAK'}</div>${cd}<button class="lk" data-act="g" data-arg="endBreak">End break</button></div></div>`;
    }

    // only the late feeds: nothing when every feed is live (the user's call, 2026-12-17: its room goes to the results log)
    function footer(feeds) {
      const item = (cls, icon, txt) => `<span class="fd${cls}">${I(icon)}<span class="num">${esc(txt)}</span></span>`;
      if (!feeds) return `<div class="ft">${item(' f-wait', 'stale', 'Waiting for BetterBet')}</div>`;
      const late = FEEDS.filter(([k]) => !['live', 'off', undefined].includes(feeds[k]?.status));
      return !late.length ? '' : `<div class="ft"${tip(TIP.feeds)}>${late.map(([k, name]) => {
        const f = feeds[k];
        return item(` f-${f.status}`, f.status === 'delayed' ? 'ring' : 'dot', f.status === 'down' ? `${name} offline` : `${name} ${F.age(f.ageMs)} old`);
      }).join('')}</div>`;
    }

    function skeleton() {
      const sk = (w, h, more = '') => `<span class="sk" style="width:${w};height:${h}px;${more}"></span>`;
      const card = `<div class="card sc sk-c">${sk('40%', 10)}${sk('55%', 18)}${sk('80%', 10)}${sk('60%', 10)}${sk('70%', 10)}</div>`;
      return `<div class="vd t-calm"><span class="v-ic">${I('stale')}</span><span class="v-tx l">Connecting…</span></div>`
        + `<div class="bd"><section class="card now sk-now"><div class="hero">${sk('120px', 28, 'grid-area:1/1;align-self:center')}${sk('100%', 8, 'grid-area:2/1/3/3;align-self:center')}</div><div class="ch">${sk('auto', 0, 'flex:1;margin:0 12px 12px;border-radius:var(--r-md)')}</div></section>`
        + `<div class="dec" style="--dz:40px">${card}${card}</div>`
        + `<div class="dis"><div class="bars"><div class="bar"><span class="micro">RESULTS LOG</span>${sk('156px', 12)}</div></div><div class="tape"><div class="micro">TODAY</div></div></div></div>`;
    }

    function full(s) {
      if (!s) return header(null) + skeleton() + footer(null);
      const v = L ? { tier: 'calm', icon: 'stale', text: 'Reconnecting to BetterBet…', figure: '', count: 1 } : s.verdict;
      const holding = !!s.position;
      const dz = zoneCut(s), vr = s.stop ? '' : valueBar(s), wr = s.stop ? '' : whaleCard(s), now = nowCard(s, dz) + vr + wr, dec = decision(s, dz), dis = discipline(s);
      const body = s.stop ? (holding ? now + stopCard(s, 'hold') : stopCard(s, 'fill') + dis)
        : s.brk ? (holding ? now + dec + breakWrap(s, dis, true) : breakWrap(s, now + dec) + dis)
          : now + dec + dis;
      return header(s) + strip(v) + `<div class="bd${vr ? ' vb-on' : ''}${wr ? ' wh-on' : ''}">${body}</div>` + footer(L ? null : s.feeds);
    }

    function rail(s) {
      const v = !s || L ? { tier: 'calm', icon: 'stale', text: s ? 'Reconnecting to BetterBet…' : 'Connecting…' } : s.verdict;
      const cd = !s || L ? null : s.phase === 'pre' ? s.clock.secsToStart : s.clock.secsLeft;
      const P = s?.position, sb = s?.bars?.find((b) => b.id === 'streak');
      const worst = s ? FEEDS.reduce((w, [k, n]) => ((FEED_RANK[s.feeds[k]?.status] ?? 1) > (FEED_RANK[s.feeds[w[0]]?.status] ?? 1) ? [k, n] : w), FEEDS[0]) : null;
      const ws = worst && s.feeds[worst[0]]?.status;
      return `<div class="rail t-${v.tier}" data-act="expand"><button class="r-exp" data-act="expand" aria-label="Expand panel">${I('chevron')}</button>`
        + `<span class="r-v">${I(v.icon)}<span class="sr-only">${esc(v.text)}</span></span>`
        + (cd != null ? `<span class="r-cd num">${F.countdown(cd)}</span>` : '')
        + (P ? `<span class="${P.side}">${I(P.side, 14)}<span class="sr-only">Holding ${SIDE[P.side]}</span></span>` : '')
        + (P?.sellNow ? `<span class="r-sn num ${P.tone}">${railMoney(P.sellNow.net)}</span>` : '')
        + (sb ? `<span class="r-pips b-${sb.tier}">${Array.from({ length: sb.max || 0 }, (_, i) => `<span class="pip${i < sb.value ? ' on' : ''}"></span>`).join('')}</span>` : '')
        + `<span class="sp"></span>${worst ? `<span class="fd r-fd f-${ws}">${I(ws === 'delayed' || ws === 'off' ? 'ring' : 'dot')}<span>${worst[2]}</span></span>` : ''}</div>`;
    }

    // ---------- draw ----------
    function paint() {
      tpl.innerHTML = ui.collapsed ? rail(S) : full(S);
      sync(box, tpl.content);
    }
    function draw() {
      const s = S;
      if (s?.sides) ui.lastSides = { slug: s.market.slug, sides: s.sides };
      if (!s?.stop) Object.assign(ui, { reason: false, bad: false, err: '' });
      if (s?.mode !== 'follow') ui.picker = false;
      box.className = `in${L ? ' lost' : ''}`;
      paint();
      if (!s || ui.collapsed) return;
      // the tape shows as many rows as its box holds, at the theme's row height and below its TODAY line and padding;
      // the box height never depends on its rows
      const tp = box.querySelector('.tape');
      let fit = ui.fit;
      if (tp?.clientHeight) {
        const cs = getComputedStyle(tp), row = parseFloat(cs.getPropertyValue('--tape-row')) || 28;
        const head = (tp.firstElementChild?.getBoundingClientRect().bottom ?? 0) - tp.getBoundingClientRect().top;
        fit = Math.max(1, Math.floor((tp.clientHeight - head - parseFloat(cs.paddingBottom)) / row));
      }
      if (fit !== ui.fit) { ui.fit = fit; paint(); }
      const kn = box.querySelector('.kn'), li = box.querySelector('.li');
      // a chart can change size while the panel does not (stylesheet or font load, hero reflow): watch the charts too
      if (kn !== charts[0] || li !== charts[1]) { charts = [kn, li]; ro.disconnect(); for (const e of [pmh, kn, li]) if (e) ro.observe(e); }
      if (kn) CH.knockout(kn, s.chart, { leader: s.index?.leader ?? null, axis: true, dim: L || isStale(s.feeds.brti), tag: s.phase === 'live' || s.phase === 'final', asset: s.market?.asset, aids: s.aids ?? null, on: ui.aids });
      if (li) CH.lockIn(li, s.lockIn);
      if (L) return;
      // live region and flashes: only on a real tier/id change or a new/settled tape row
      const v = s.verdict;
      if (v.tier !== ui.vt || v.id !== ui.vid) {
        live.textContent = `${v.text}${v.figure ? `, ${v.figure}` : ''}`;
        if (ui.vt != null && RANK[v.tier] > RANK[ui.vt]) flash(box.querySelector('.vd'), FLASH[v.tier] || 'n', 'vd');
        Object.assign(ui, { vt: v.tier, vid: v.id });
      }
      if (ui.rows) for (const r of s.tape || []) {
        const was = ui.rows.get(r.slug);
        if (was === undefined || (was !== r.status && (r.status === 'closed' || r.status === 'settled'))) {
          const row = [...box.querySelectorAll('.tr')].find((e) => e.dataset.slug === r.slug);
          flash(row, r.status === 'open' || mc(r.net) === 'zero' ? 'n' : mc(r.net), `tr:${r.slug}`);
        }
      }
      ui.rows = new Map((s.tape || []).map((r) => [r.slug, r.status]));
    }

    function flash(node, color, key) {
      const t = performance.now();
      if (!node || t - (flashAt.get(key) || -1e9) < 350) return;
      flashAt.set(key, t);
      node.removeAttribute('data-fl');
      void node.offsetWidth; // restart the animation
      node.setAttribute('data-fl', color);
      node.addEventListener('animationend', () => node.removeAttribute('data-fl'), { once: true });
    }

    // ---------- interaction ----------
    const emit = (m) => onAction?.(m);
    function act(a, arg) {
      const s = S;
      if (a === 'picker') { ui.picker = !ui.picker; draw(); if (ui.picker) box.querySelector('.menu [aria-checked="true"]')?.focus(); return; }
      if (a === 'follow') { ui.picker = false; draw(); box.querySelector('.pick')?.focus(); return emit({ t: 'follow', series: arg }); }
      if (a === 'reason') { ui.reason = true; draw(); return box.querySelector('.st-c input')?.focus(); }
      if (a === 'cont') return submitReason();
      if (a === 'collapse' || a === 'expand') return emit({ collapse: a === 'collapse' });
      if (a === 'aid') { ui.aids = { ...ui.aids, [arg]: !ui.aids[arg] }; draw(); return emit({ aids: ui.aids }); } // panel-local: no engine message
      if (a === 'dash') return emit({ open: '#today' });
      if (a === 'settings' || a === 'setLimits') return emit({ open: '#settings' });
      if (a === 'journal') return emit({ open: '#journal' });
      if (a === 'open' || a === 'next') return emit({ nav: a === 'open' ? s?.market.url : s?.market.nextUrl });
      if (a === 'target' && s) return emit({ t: 'target', slug: s.market.slug, step: Number(arg) });
      if (a === 'resume') return emit({ t: 'resume' });
      if (a === 'ack') return emit({ t: 'guard', action: 'ack', key: arg });
      if (a === 'g') return emit(/^break(15|30)$/.test(arg) ? { t: 'guard', action: 'break', minutes: Number(arg.slice(5)) } : { t: 'guard', action: arg });
    }
    function submitReason() {
      const input = box.querySelector('.st-c input'), reason = input?.value.trim() || '';
      if (!/^[\p{L}\p{N}'-]{2,24}$/u.test(reason)) { ui.bad = true; draw(); return input?.focus(); }
      Object.assign(ui, { reason: false, bad: false, err: '' });
      emit({ t: 'guard', action: 'continue', reason });
      draw();
    }
    pmh.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (b && !b.disabled && !(b.dataset.act === 'target' && e.detail)) act(b.dataset.act, b.dataset.arg); // a pressed target button already stepped
    });
    // target − / +: a press steps once and holding repeats (after 400 ms, then about 12 a second); Enter or Space steps once
    let rep = 0;
    const stopRep = () => { clearTimeout(rep); clearInterval(rep); rep = 0; };
    pmh.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('[data-act="target"]');
      if (!b || b.disabled || e.button !== 0) return;
      stopRep();
      const step = () => act('target', b.dataset.arg);
      step();
      rep = setTimeout(() => { rep = setInterval(step, 80); }, 400);
      b.addEventListener('pointerleave', stopRep, { once: true });
    });
    for (const ev of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(ev, stopRep);
    pmh.addEventListener('keydown', (e) => {
      if (e.target.matches?.('.st-c input') && e.key === 'Enter') { e.preventDefault(); return submitReason(); }
      if (!ui.picker) return;
      const items = [...box.querySelectorAll('.menu button')], i = items.indexOf(e.target);
      if (e.key === 'Escape') { ui.picker = false; draw(); box.querySelector('.pick')?.focus(); e.preventDefault(); return; }
      const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 }[e.key];
      if (d && i >= 0) { items[(i + d + 4) % 4].focus(); e.preventDefault(); }
    });

    // tooltips: a bold heading line, then a short body; after 400ms on hover or focus (light dots at once), never essential
    let tipT = 0, tipFor = null;
    const hideTip = () => { clearTimeout(tipT); tipFor = null; tipEl.hidden = true; };
    function armTip(t) {
      if (t === tipFor) return;
      if (t && !tipEl.hidden && t.dataset.tip === tipEl.textContent) { tipFor = t; return; } // a chart redraw swapped the element under the pointer
      hideTip();
      if (!t) return;
      tipFor = t;
      tipT = setTimeout(() => {
        if (!t.isConnected) return;
        tipEl.textContent = t.dataset.tip;
        tipEl.hidden = false;
        const r = t.getBoundingClientRect(), p = pmh.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
        let y = r.bottom - p.top + 6;
        if (y + h > p.height - 4) y = r.top - p.top - h - 6;
        tipEl.style.left = `${clamp(r.left - p.left + r.width / 2 - w / 2, 8, p.width - w - 8)}px`;
        tipEl.style.top = `${Math.max(4, y)}px`;
      }, t.classList.contains('lt') ? 0 : 400);
    }
    pmh.addEventListener('pointerover', (e) => armTip(e.target.closest('[data-tip]')));
    pmh.addEventListener('pointerleave', hideTip);
    pmh.addEventListener('focusin', (e) => armTip(e.target.closest('[data-tip]')));
    pmh.addEventListener('focusout', hideTip);

    let sizeKey = '', charts = [];
    const ro = new ResizeObserver(() => {
      const k = [pmh, ...charts].map((e) => { const r = e?.getBoundingClientRect(); return r ? `${Math.round(r.width)}x${Math.round(r.height)}` : ''; }).join();
      if (k !== sizeKey) { sizeKey = k; draw(); }
    });
    ro.observe(pmh);

    draw();
    return {
      render(state, { lost = false } = {}) { S = state || null; L = !!(state && lost); draw(); },
      setWidth(px) { hostEl.style.width = `${px}px`; },
      setPalette(p) { if (p === 'pm') pmh.dataset.palette = 'pm'; else delete pmh.dataset.palette; },
      // a dashboard theme's tokens plus the panel's own materials for it (content/themes); Classic is panel.css alone
      setTheme(t) {
        if (t === theme) return;
        const old = themeCss; // removed after the new sheets are counted, so the panel never shows half-styled
        theme = t;
        themeCss = t === 'classic' ? [] : [`dashboard/themes/${t}.css`, `content/themes/${t}.css`].map(css);
        old.forEach((l) => { l.settle?.(); l.remove(); });
        // @font-face is ignored inside a shadow root: the host's own (unrendered) light DOM holds the fonts sheet
        if (t !== 'classic' && !hostEl.querySelector('link')) hostEl.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: chrome.runtime.getURL('dashboard/fonts.css') }));
      },
      destroy() { ro.disconnect(); hideTip(); root.replaceChildren(); },
      // used by the docked mount only
      setDock(side) { if (pmh.dataset.dock !== side) pmh.dataset.dock = side; },
      setCollapsed(c) { if (ui.collapsed !== c) { ui.collapsed = c; hideTip(); draw(); } },
      setAids(a) { ui.aids = { waves: a?.waves !== false, project: a?.project !== false }; draw(); },
      error(text) { ui.err = text || ''; draw(); },
      flash(tier) { flash(box.querySelector('.vd'), FLASH[tier] || 'n', 'vd'); },
      grip,
    };
  }

  // ---------- docked mount (content script on polymarket.us only) ----------
  function mount() {
    const inst = Math.random().toString(36).slice(2, 10);
    const host = document.createElement('div');
    host.id = 'pmh-host';
    host.setAttribute('data-pmh-instance', inst);
    let prefs = { width: W_DEF, collapsed: false, followSeries: 'btc-5m', aids: { waves: true, project: true } };
    let port = null, retry = 500, lastMsg = 0, state = null, lost = false, url = location.href, dead = false;
    let push = null, pushCss = '', navTop = 0, font = '', dragW = null;
    let shown = false; // only on a market page (the engine's mode 'market'); hidden elsewhere and until the first state
    const vis = () => shown && document.visibilityState === 'visible'; // a hidden panel counts as not on screen (alert tones play)
    const timers = [];
    const alive = () => !dead && !!globalThis.chrome?.runtime?.id;
    const panel = create(host, { onAction });
    const ticket = globalThis.pmhTicket?.create(); // live prices on Polymarket's own Up/Down ticket buttons
    for (const t of ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'click', 'focusin']) host.addEventListener(t, (e) => e.stopPropagation());

    function save() { try { chrome.storage.local.set({ panel: prefs }).catch(() => {}); } catch { cleanup(); } }
    function open(hash) { try { chrome.runtime.sendMessage({ t: 'sw.openDashboard', hash }).catch(() => {}); } catch { cleanup(); } }
    function post(m) { if (!port) return; try { port.postMessage(m); } catch { if (!alive()) cleanup(); } }

    function onAction(m) {
      if ('collapse' in m) return setCollapsed(m.collapse);
      if (m.aids) { prefs.aids = m.aids; return save(); }
      if (m.open) return open(m.open);
      if (m.nav) return void location.assign(m.nav);
      if (m.t === 'follow') { prefs.followSeries = m.series; save(); }
      post(m);
    }
    function setCollapsed(c) {
      prefs.collapsed = c;
      save();
      panel.setCollapsed(c);
      dock();
      if (c && state?.stop) post({ t: 'guard', action: 'hidden' });
    }

    // widest panel: until the page's centered main column fills what is left (just short of the ticket), never under W_MAX
    const wMax = () => Math.max(W_MAX, document.documentElement.clientWidth - MAIN_MAX);
    function measure() {
      navTop = 0;
      // SPEC-ISSUE: B1 says "> 80% of the viewport", but our push margin narrows the nav (1240 of 1600), so compare to the page's own width
      const pageW = document.documentElement.getBoundingClientRect().width || innerWidth;
      for (const el of document.querySelectorAll('header, nav, [role=banner]')) {
        const pos = getComputedStyle(el).position;
        if (pos !== 'fixed' && pos !== 'sticky') continue;
        const r = el.getBoundingClientRect();
        if (r.top <= 1 && r.width > 0.8 * pageW) { navTop = Math.max(0, Math.round(r.bottom)); break; }
      }
      font = document.body ? getComputedStyle(document.body).fontFamily : '';
    }
    // dock mode per spec B1: margin when the right margin fits the panel, else push the page, else a left drawer
    function dock() {
      if (!shown) { host.style.cssText = 'all:initial;display:none'; push?.remove(); return; }
      const vw = document.documentElement.clientWidth, sbw = Math.max(0, innerWidth - vw);
      let W = prefs.collapsed ? RAIL : Math.min(dragW ?? prefs.width, wMax()), mode;
      if ((vw - MAIN_MAX) / 2 >= W + 16) mode = 'margin';
      else if (vw - W >= PAGE_MIN) mode = 'push';
      else if (!prefs.collapsed && vw - W_MIN >= PAGE_MIN) { mode = 'push'; W = W_MIN; }
      else mode = 'drawer';
      const side = mode === 'drawer' ? 'left' : 'right';
      const off = mode === 'margin' ? sbw + Math.max(0, Math.floor((vw - MAIN_MAX) / 2) - W - 24) : side === 'right' ? sbw : 0; // margin: 24px right of main, next to the ticket
      // the chart takes the height the fixed zones leave (header 40 · verdict 48 · hero 80 · cards 156 · results log 28 · 6 tape rows 188 · footer 32, only while a feed is late (otherwise the results log has it) · gaps 36);
      const nowChart = clamp(innerHeight - navTop - 608, 128, 300);
      host.style.cssText = `all:initial;position:fixed;top:${navTop}px;bottom:0;${side}:${off}px;width:${W}px;z-index:2147483646;--font-page:${font};--now-chart:${nowChart}px`;
      pushCss = mode === 'push' ? `html{margin-right:${W}px!important}` : mode === 'drawer' ? `html{margin-left:${RAIL}px!important}` : '';
      if (!pushCss) push?.remove();
      else {
        if (!push) { push = document.createElement('style'); push.setAttribute('data-pmh-instance', inst); }
        if (push.textContent !== pushCss) push.textContent = pushCss;
        if (!push.isConnected) document.documentElement.appendChild(push);
      }
      panel.setDock(side);
    }

    function connect() {
      if (!alive()) return cleanup();
      try { port = chrome.runtime.connect({ name: 'panel' }); } catch { return cleanup(); }
      port.onMessage.addListener(onMsg);
      port.onDisconnect.addListener(onDisconnect);
      post({ t: 'hello', v: 1, url: location.href, visible: vis(), follow: prefs.followSeries });
    }
    function onDisconnect() {
      void globalThis.chrome?.runtime?.lastError;
      port = null;
      if (!alive()) return cleanup();
      showLost();
      try { chrome.runtime.sendMessage({ t: 'sw.ensureEngine' }).catch(() => {}); } catch { return cleanup(); }
      timers.push(setTimeout(() => (alive() ? connect() : cleanup()), retry));
      retry = Math.min(5000, retry * 2);
    }
    function onMsg(m) {
      if (!alive()) return cleanup();
      if (m?.t === 'state') {
        retry = 500; lastMsg = Date.now(); state = m.state; lost = false;
        const m2 = state?.market, series = m2 && `${m2.asset}-${m2.horizon}`;
        if (state?.mode === 'market' && SERIES.includes(series) && series !== prefs.followSeries) { prefs.followSeries = series; save(); }
        if ((state?.mode === 'market') !== shown) { shown = !shown; dock(); post({ t: 'visible', visible: vis() }); }
        ticket?.update(state, false);
        if (document.hidden) return; // every push carries a new clock; a hidden tab draws once when shown (onVis)
        panel.render(state);
      } else if (m?.t === 'flash') panel.flash(m.tier);
      else if (m?.t === 'error') panel.error(m.text);
    }
    function showLost() { lost = true; ticket?.update(state, true); panel.render(state, { lost: true }); }

    function onKey(e) {
      if (shown && e.key === 'Enter') post({ t: 'submitClick' }); // an order can be sent from the amount field
      if (!shown || !(e.altKey && e.shiftKey && e.code === 'KeyU')) return;
      const a = document.activeElement;
      if (a && a !== host && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
      e.preventDefault();
      setCollapsed(!prefs.collapsed);
    }
    function onDocClick(e) { // ticket submit hint: read-only, never prevents or touches anything
      if (state?.mode !== 'market') return;
      // any button: matching labels (Buy/Sell…) missed sells made from Positions or a confirm step, leaving the 30 s poll
      if (e.target.closest?.('button, [role=button]')) post({ t: 'submitClick' });
    }
    function onVis() {
      post({ t: 'visible', visible: vis() });
      ticket?.update(state, lost);
      if (!document.hidden && state) panel.render(state, { lost });
    }
    function onResize() { measure(); dock(); }
    function onStore(ch, area) {
      if (area !== 'local' || !ch.settings) return;
      panel.setPalette(ch.settings.newValue?.palette);
      panel.setTheme(themeOf(ch.settings.newValue));
    }
    // lib/settings.js panelThemeOf on raw stored settings: panelTheme, else the dashboard's theme, else the default
    const themeOf = (s) => [s?.panelTheme, s?.theme, 'frost'].find((t) => ['frost', 'obsidian', 'instrument', 'classic'].includes(t));

    function cleanup() {
      if (dead) return;
      dead = true;
      timers.forEach(clearTimeout);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('visibilitychange', onVis);
      try { chrome.storage.onChanged.removeListener(onStore); } catch {}
      try { port?.disconnect(); } catch {}
      panel.destroy();
      ticket?.clear();
      host.remove();
      push?.remove();
    }

    // resize from the inner edge: 320px up to wMax(), live, saved on release; double-click resets to 360
    const grip = panel.grip;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('on');
      const x0 = e.clientX, w0 = host.offsetWidth, right = host.style.right !== '';
      const move = (ev) => { dragW = clamp(Math.round(w0 + (right ? x0 - ev.clientX : ev.clientX - x0)), W_MIN, wMax()); dock(); };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.classList.remove('on');
        if (dragW != null) { prefs.width = dragW; dragW = null; save(); }
        dock();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up, { once: true });
      grip.addEventListener('pointercancel', up, { once: true });
    });
    grip.addEventListener('dblclick', () => { prefs.width = W_DEF; save(); dock(); });

    measure();
    dock();
    document.documentElement.appendChild(host);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('click', onDocClick, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onVis);
    timers.push(setInterval(() => {
      if (!alive()) return cleanup();
      if (location.href !== url) { url = location.href; post({ t: 'url', url }); }
      if (!host.isConnected) document.documentElement.appendChild(host);
      if (state && !lost && Date.now() - lastMsg > 2000) showLost();
    }, 500));
    timers.push(setInterval(() => { if (!alive()) return cleanup(); measure(); dock(); }, 2000));
    try {
      chrome.storage.onChanged.addListener(onStore);
      chrome.storage.local.get(['panel', 'settings']).then((r) => {
        if (!alive()) return cleanup();
        prefs = { ...prefs, ...r.panel, width: clamp(Number(r.panel?.width) || W_DEF, W_MIN, Infinity) }; // dock() caps it to this window
        panel.setPalette(r.settings?.palette);
        panel.setTheme(themeOf(r.settings));
        panel.setCollapsed(!!prefs.collapsed);
        panel.setAids(prefs.aids);
        dock();
        connect();
      }, () => cleanup());
    } catch { cleanup(); }
  }

  // onAction lets an embedded panel (gallery, harness) see what its buttons would send
  globalThis.pmhPanel = Object.freeze({ create: (hostEl, opts = {}) => create(hostEl, { embedded: opts.embedded ?? false, collapsed: opts.collapsed ?? false, onAction: opts.onAction ?? null }) });
  if (location.hostname === 'polymarket.us' && globalThis.chrome?.runtime?.id) mount();
})();
