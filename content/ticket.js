// Live Up/Down prices. Polymarket's own Up/Down numbers sometimes stop updating until a hard refresh. While BetterBet has a
// live book for the page's window, the order ticket's two buttons and the market row's two buttons under the chart show
// its buy prices (the asks) instead, behind a small dot that turns amber once Polymarket's own ticket number sits still
// while the live price has moved. Nothing else changes size: the user rejected a warning row that moved the Buy button.
// It only adds a <style> of its own: it never edits or clicks the site's elements, and reads only their label text.
// Classic script (content scripts are classic): globalThis.pmhTicket, used by content/panel.js.
(() => {
  const G = '[role=radiogroup][aria-label="Trade outcome"]'; // the ticket's Up/Down buttons (polymarket.us, checked 2026-12-14)
  const INPUT = { up: 'yes', down: 'no' }; // each button sits next to a hidden radio input with this value
  // the market row under the chart: Up then Down, each in its own position owner (checked 2026-12-14)
  const ROW = '[data-polykit-slot="market-row-action-group"] [data-market-row-position-owner]';
  const NTH = { up: 1, down: 2 };
  const FROZEN_MS = 5000, GAP = 2; // a 1-point gap can be rounding, so it never counts as frozen
  const DOT = 'content:"";display:inline-block;width:5px;height:5px;margin:0 5px 2px 0;border-radius:50%;vertical-align:middle;';
  const WARN = '#ffc53d'; // --warn

  const pct = (ask) => (ask > 0 ? Math.round(ask * 100) : null);

  // -> {up, down} whole percents (null: nobody is selling that side), or null without a live book for this page's window
  function liveOf(state, path) {
    const m = state?.mode === 'market' ? state.market : null, s = state?.sides;
    if (!m || !path.split('/').includes(m.pageSlug) || state.feeds?.book?.status !== 'live') return null;
    if (s?.up?.source !== 'ws' || s?.down?.source !== 'ws') return null; // public 1-minute odds lag the site: never shown here
    return { up: pct(s.up.ask), down: pct(s.down.ask) };
  }

  // -> judge(site, live, now): true once Polymarket's numbers have sat unchanged for FROZEN_MS while GAP+ points off the live ones
  function tracker() {
    let seen, since = 0;
    return (site, live, now) => {
      const key = JSON.stringify(site);
      // a site price where nobody is selling is off too (2026-12-14: a frozen "Up 57%" with no Up sellers left)
      const off = Object.keys(INPUT).some((k) => site[k] != null && (live[k] == null || Math.abs(site[k] - live[k]) >= GAP));
      if (!off || key !== seen) { seen = key; since = now; }
      return now - since >= FROZEN_MS;
    };
  }

  // Polymarket's own numbers: the hidden text behind its rolling digits ("59%"), or null ("No price", not rendered)
  const siteOf = (doc) => Object.fromEntries(Object.entries(INPUT).map(([k, v]) => {
    const n = parseInt((doc.querySelector(`${G} > :has(> input[value="${v}"]) .pk-animated-label__text`)?.textContent ?? '').replace(/\D/g, ''), 10);
    return [k, Number.isFinite(n) ? n : null];
  }));

  // the row is only used when the page has exactly one, labelled Up then Down, so a reordered row never gets swapped prices
  const rowOk = (doc) => [...doc.querySelectorAll(`${ROW} .button-prefix`)].map((e) => e.textContent.trim()).join() === 'Up,Down';

  function cssOf(live, frozen, row) {
    let css = '';
    for (const [k, v] of Object.entries(INPUT)) {
      const t = `${G} > :has(> input[value="${v}"]) .pk-animated-label`, L = row ? `:is(${t}, ${ROW}:nth-child(${NTH[k]}) .pk-animated-label)` : t;
      css += `${L} .pk-animated-label__text{display:none!important}${L} .pk-animated-label__overlay{visibility:hidden!important}`
        + `${L}::before{${DOT}background:${frozen ? WARN : 'currentColor'};opacity:${frozen ? 1 : 0.6}}${L}::after{content:"${live[k] == null ? '—' : `${live[k]}%`}"}\n`; // —: nobody is selling, as Polymarket shows it when live
    }
    return css;
  }

  function create(doc = document) {
    let el = null, judge = tracker(), slug;
    const set = (css) => {
      if (!css) return void el?.remove();
      el ??= Object.assign(doc.createElement('style'), { className: 'pmh-ticket' });
      if (el.textContent !== css) el.textContent = css;
      if (!el.isConnected) doc.documentElement.appendChild(el);
    };
    return {
      // lost: the panel has had no state for over 2 s, so the numbers go back to Polymarket's own
      update(state, lost) {
        if (state?.market?.slug !== slug) { slug = state?.market?.slug; judge = tracker(); }
        const live = lost ? null : liveOf(state, location.pathname);
        if (!live) { judge = tracker(); return set(''); }
        if (doc.hidden) judge = tracker(); // a hidden tab may render late: judge only what is on screen
        set(cssOf(live, !doc.hidden && judge(siteOf(doc), live, Date.now()), rowOk(doc)));
      },
      clear: () => set(''),
    };
  }

  globalThis.pmhTicket = Object.freeze({ create, liveOf, tracker, cssOf });
})();
