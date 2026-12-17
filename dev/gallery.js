// Panel gallery (P): every fixture at each width and as the rail, through pmhPanel.create(el, {embedded: true}).
// Extras: connecting = render(null), lost = flat with {lost: true}, pm-flat / pm-holding = the "pm" palette.
// &t=frost|obsidian|instrument shows every panel in that theme (setTheme). The aid states (aids15m, aidsHalf, aids5m,
// aidsNoCount, aidsFinal, aidsFinal5m, aidsEth, aidsNearLine, aidsFarBox, aidsLate) come from aid-fixtures.json
// (node dev/make-aid-fixtures.mjs); &a=waves,project picks the aid keys that start on (default both, &a= none).
globalThis.chrome ??= {};
chrome.runtime?.getURL || (chrome.runtime = { getURL: (f) => `../${f}` }); // served outside the extension
const fx = { ...(await (await fetch('fixtures.json')).json()), ...(await (await fetch('aid-fixtures.json')).json()) };
// Whales card samples (engine/whales.js words), kept out of fixtures.json, which engine.test pins to its 19 synthetic
// states; records are the 15m ones from research/whale_copy.mjs. at: the whale's bet, in seconds.
{
  const now = fx.value.now / 1000, W = { on: 4, wait: false, today: { n: 3, won: 2 } };
  const top = { kind: 'Top bettor buys in the second half', side: 'up', at: now - 12, ask: 0.63, askAt: 0.62, short: 'A top bettor bought $340 of Up at 61¢',
    what: 'A top bettor (up 31% on $12,400 of bets) bought $340 of Up at 61¢.', rec: { n: 536, cents: 0.027, won: 0.52, paid: 0.47 },
    kindTip: 'Top bettor buys in the second half\nA bettor who has made 25% or more on at least $5,000 of bets puts $50 or more on a side in the second half. You buy the same side.' };
  const crowd = { kind: 'Five bettors agree in the first half', side: 'down', at: now - 40, ask: 0.38, short: '5 bettors put $1,850 on Down', rec: { n: 329, cents: 0.006, won: 0.82, paid: 0.8 },
    kindTip: 'Five bettors agree in the first half\nFive or more bettors put $200 or more each on one side in the first half, at least twice as many as on the other side. You buy that side.' };
  const fade = { kind: 'Bet against a big bet on the cheaper side', side: 'down', at: now - 261, ask: 0.58, askAt: 0.55, short: 'Bets like $539 on Up at 28¢ usually lost',
    what: 'Someone bought $539 of Up at 28¢. Bets like that usually lost.', rec: { n: 117, cents: 0.084, won: 0.77, paid: 0.66 },
    kindTip: 'Bet against a big bet on the cheaper side\nA bettor with a better-than-average record puts $500 or more on the side priced under 50¢. You buy the other side.' };
  fx.whaleIdle = { ...fx.value, whale: { ...W, sig: null, last: 'Last signal at 7:52 PM said buy Up. Up won.' } };
  fx.whaleSignal = { ...fx.value, whale: { ...W, sig: top } };
  fx.whaleAgree = { ...fx.value, whale: { ...W, sig: { ...top, also: '5 bettors bet on Up too.', rec: { n: 78, cents: 0.141, won: 0.85, paid: 0.69, two: true } } } };
  // disagree: each side's record from windows where a later signal pointed the other way (whales.js vsFirst, vsLater, 15m)
  fx.whaleMix = { ...fx.value, whale: { ...W, sig: { ...crowd, rec: { n: 70, cents: -0.04, won: 0.53, paid: 0.55 } }, other: { ...top, rec: { n: 70, cents: 0.013, won: 0.47, paid: 0.44 } } } };
  fx.whaleLate = { ...fx.value, whale: { ...W, sig: fade } }; // 4 minutes old: still a buy, at today's price
  fx.whaleUnseen = { ...fx.value, whale: { ...W, sig: { ...fade, askAt: null, ask: null } } }; // the panel opened after 90 s, no sellers
  fx.whalePricey = { ...fx.value, whale: { ...W, sig: { ...top, ask: 0.99 } } }; // Up climbed to 99¢ since
  fx.whaleWait = { ...fx.value, whale: { ...W, wait: true, sig: null, last: null } };
}
const q = new URLSearchParams(location.search);
const names = q.get('s')?.split(',') || [...Object.keys(fx), 'connecting', 'lost', 'pm-flat', 'pm-holding'];
const widths = (q.get('w') || '320,360,440,rail').split(',');
const height = Number(q.get('h')) || 894; // the panel's height on polymarket.us at a 1000px viewport (106px nav)
const on = (q.get('a') ?? 'waves,project').split(',');

const g = document.getElementById('g');
for (const name of names) {
  const sec = Object.assign(document.createElement('section'), { className: 'st' });
  sec.innerHTML = `<h2>${name}</h2><div class="row"></div>`;
  g.appendChild(sec);
  for (const w of widths) {
    const cell = Object.assign(document.createElement('div'), { className: 'cell' });
    const host = document.createElement('div');
    // the chart height dock() would set for this panel height (panel.js: the height left by the fixed zones)
    host.style.cssText = `width:${w === 'rail' ? 48 : Number(w)}px;height:${height}px;--now-chart:${Math.min(300, Math.max(128, height - 608))}px`;
    cell.append(Object.assign(document.createElement('div'), { textContent: w }), host);
    sec.lastElementChild.appendChild(cell);
    const p = pmhPanel.create(host, { embedded: true, collapsed: w === 'rail' });
    if (name.startsWith('pm-')) p.setPalette('pm');
    if (q.get('t')) p.setTheme(q.get('t'));
    p.setAids({ waves: on.includes('waves'), project: on.includes('project') });
    const state = name === 'connecting' ? null : fx[name === 'lost' ? 'flat' : name.replace(/^pm-/, '')];
    if (state === undefined) throw new Error(`no fixture "${name}"`);
    p.render(state, { lost: name === 'lost' });
  }
}
