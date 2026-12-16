// Panel gallery (P): every fixture at each width and as the rail, through pmhPanel.create(el, {embedded: true}).
// Extras: connecting = render(null), lost = flat with {lost: true}, pm-flat / pm-holding = the "pm" palette.
// &t=frost|obsidian|instrument shows every panel in that theme (setTheme). The aid states (aids15m, aidsHalf, aids5m,
// aidsNoCount, aidsFinal, aidsFinal5m, aidsEth, aidsNearLine, aidsFarBox, aidsLate) come from aid-fixtures.json
// (node dev/make-aid-fixtures.mjs); &a=waves,project picks the aid keys that start on (default both, &a= none).
globalThis.chrome ??= {};
chrome.runtime?.getURL || (chrome.runtime = { getURL: (f) => `../${f}` }); // served outside the extension
const fx = { ...(await (await fetch('fixtures.json')).json()), ...(await (await fetch('aid-fixtures.json')).json()) };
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
