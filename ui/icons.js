// Icon set (SHARED). One inline SVG sprite for the panel and the dashboard, so no Unicode glyph ever stands in for an icon.
// Classic-script safe (content scripts are classic): load it like ui/format.js, then use globalThis.pmhIcons.
//   pmhIcons.svg('stop')                    -> '<svg ... aria-hidden="true">…</svg>' (decorative; put the meaning in text next to it)
//   pmhIcons.svg('up', {size: 12, label: 'Up'}) -> role="img" aria-label="Up"
// 16px box, 1.5px stroke, currentColor. 'up'/'down' (solid triangles) mean the SIDE only; status icons never use a bare triangle.
(() => {
  const S = 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"';
  const F = 'fill="currentColor"';
  const P = {
    up: `<path ${F} d="M8 4.5 12 11.5H4z"/>`,
    down: `<path ${F} d="M4 4.5h8L8 11.5z"/>`,
    dot: `<circle ${F} cx="8" cy="8" r="3"/>`,
    ring: `<circle ${S} cx="8" cy="8" r="2.75"/>`,
    caution: `<circle ${S} cx="8" cy="8" r="6.25"/><path ${S} d="M8 4.75v4"/><circle ${F} cx="8" cy="11.1" r="0.9"/>`,
    warning: `<path ${F} fill-rule="evenodd" d="M8 1.5 15.2 14.25H.8zM7.25 5.75h1.5v4.25h-1.5zM7.25 11.1h1.5v1.5h-1.5z"/>`,
    stop: `<path ${F} fill-rule="evenodd" d="M5.1 1.25h5.8l3.85 3.85v5.8l-3.85 3.85H5.1L1.25 10.9V5.1zM7.25 4.25h1.5v4.75h-1.5zM7.25 10.25h1.5v1.5h-1.5z"/>`,
    break: `<rect ${F} x="4.5" y="4" width="2" height="8" rx="0.5"/><rect ${F} x="9.5" y="4" width="2" height="8" rx="0.5"/>`,
    stale: `<circle ${S} cx="8" cy="8" r="6.25" stroke-dasharray="2.6 2.3"/>`,
    info: `<circle ${S} cx="8" cy="8" r="6.25"/><path ${S} d="M8 7.25v4"/><circle ${F} cx="8" cy="4.9" r="0.9"/>`,
    check: `<path ${S} d="M3.5 8.5 6.5 11.5 12.5 4.5"/>`,
    chevron: `<path ${S} d="M6 3.5 10.5 8 6 12.5"/>`,
    external: `<path ${S} d="M9.5 2.75h3.75v3.75M13.25 2.75 7.75 8.25M11.25 9.5v3.75h-8.5v-8.5H6.5"/>`,
    grid: `<rect ${S} x="2.25" y="2.25" width="4.75" height="4.75" rx="1"/><rect ${S} x="9" y="2.25" width="4.75" height="4.75" rx="1"/><rect ${S} x="2.25" y="9" width="4.75" height="4.75" rx="1"/><rect ${S} x="9" y="9" width="4.75" height="4.75" rx="1"/>`,
    collapse: `<rect ${S} x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5"/><path ${S} d="M10.25 2.75v10.5M7 6 5 8l2 2"/>`,
    close: `<path ${S} d="M4 4l8 8M12 4l-8 8"/>`,
    play: `<path ${F} d="M5 3.5 12.5 8 5 12.5z"/>`,
    bell: `<path ${S} d="M4.25 11.25V7.5a3.75 3.75 0 0 1 7.5 0v3.75l1 1.25h-9.5zM6.75 13.75h2.5"/>`,
    minus: `<path ${S} d="M4 8h8"/>`,
    plus: `<path ${S} d="M4 8h8M8 4v8"/>`,
    waves: `<path ${S} d="M1.5 12.5 4.5 7.5 6.5 10 10 3.5 12 7 14.5 4"/>`,
    project: `<path ${S} d="M1.5 11 4.5 8.5 6.5 9.5"/><path ${S} stroke-dasharray="1.6 2" d="M6.5 9.5 9 7 11 8.5 14.5 4.5"/>`,
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  function svg(name, { size = 16, label = '' } = {}) {
    if (!P[name]) throw new Error(`pmhIcons: unknown icon "${name}"`);
    const a11y = label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true" focusable="false"';
    return `<svg class="ic ic-${name}" width="${size}" height="${size}" viewBox="0 0 16 16" ${a11y}>${P[name]}</svg>`;
  }
  globalThis.pmhIcons = Object.freeze({ NAMES: Object.freeze(Object.keys(P)), svg });
})();
