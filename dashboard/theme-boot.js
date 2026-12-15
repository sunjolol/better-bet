// Runs before first paint (classic script in <head>): the saved theme from app.js's localStorage copy, so the page
// never flashes another look while chrome.storage loads. dashboard.html?dev&theme=<name> overrides it for screenshots.
(() => {
  const THEMES = ['frost', 'obsidian', 'instrument', 'classic'];
  let t = new URLSearchParams(location.search).get('theme');
  try { t ||= localStorage.getItem('udh-theme'); } catch { /* storage blocked: default */ }
  document.documentElement.dataset.theme = THEMES.includes(t) ? t : 'frost';
})();
