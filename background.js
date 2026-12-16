// Service worker: keeps the offscreen engine alive, relays settings to it, installs the signed WebSocket header rule,
// shows notifications, opens the dashboard and re-injects content scripts. It never opens sockets,
// polls or holds state, and it never registers runtime.onConnect (the engine owns every port).
import { saveKey } from './engine/keystore.js';
import { SETTINGS_KEY, withDefaults } from './lib/settings.js';

const OFFSCREEN = chrome.runtime.getURL('offscreen.html');
const DASHBOARD = chrome.runtime.getURL('dashboard.html');
const CONTENT = ['ui/format.js', 'ui/icons.js', 'content/chart.js', 'content/ticket.js', 'content/deck.js', 'content/panel.js'];
const PM_TABS = 'https://polymarket.us/*';
const RULE_ID = 1;
const WS_HEADERS = ['X-PM-Access-Key', 'X-PM-Timestamp', 'X-PM-Signature'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let creating = null;
function ensureEngine() {
  creating ??= (async () => {
    const have = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [OFFSCREEN] });
    if (!have.length) {
      await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS', 'AUDIO_PLAYBACK'], justification: 'Live market feeds and alert sounds' });
    }
  })().finally(() => { creating = null; });
  return creating;
}

async function openDashboard(hash) {
  const url = DASHBOARD + (/^#[a-z]+(\/[\w-]+)?$/.test(hash ?? '') ? hash : '#today');
  const tab = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] })).find((c) => c.documentUrl?.startsWith(DASHBOARD));
  if (tab) {
    await chrome.tabs.update(tab.tabId, { active: true, url });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else await chrome.tabs.create({ url });
  return { ok: true };
}

const setRule = (headers) => {
  if (!WS_HEADERS.every((h) => typeof headers?.[h] === 'string' && headers[h])) throw new Error('bad headers');
  return chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [{
      id: RULE_ID, priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: WS_HEADERS.map((header) => ({ header, operation: 'set', value: headers[header] })) },
      // tabIds [-1] (no tab) keeps the signed headers off every page's own sockets
      condition: { urlFilter: '|wss://api.polymarket.us/v1/ws/markets', resourceTypes: ['websocket'], tabIds: [-1] },
    }],
  });
};

// engine-only handlers check the sender is offscreen.html; the rest serve any extension context
const ENGINE = {
  'sw.getSettings': async () => withDefaults((await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY]),
  'sw.wsHeaders': async (m) => { await setRule(m.headers); return { ok: true }; },
  'sw.wsClear': async () => { await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [RULE_ID] }); return { ok: true }; },
  'sw.notify': async (m) => {
    await chrome.notifications.create(String(m.id), {
      type: 'basic', iconUrl: 'icons/128.png', title: String(m.title), message: String(m.message), silent: true, requireInteraction: !!m.sticky,
    });
    await chrome.storage.session.set({ [`notify:${m.id}`]: m.pageSlug ?? null });
    return { ok: true };
  },
  'sw.clearNotify': async (m) => { await chrome.notifications.clear(String(m.id)); return { ok: true }; },
};
const ANY = {
  'sw.ensureEngine': async () => { await ensureEngine(); return { ok: true }; },
  'sw.openDashboard': (m) => openDashboard(m.hash),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !String(msg?.t).startsWith('sw.')) return false; // eng.* belongs to the engine
  const handler = ANY[msg.t] || (sender.url?.startsWith(OFFSCREEN) && ENGINE[msg.t]);
  if (!handler) return false;
  handler(msg).then(reply, (e) => reply({ ok: false, error: e.message }));
  return true;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[SETTINGS_KEY]) {
    chrome.runtime.sendMessage({ t: 'eng.settings', settings: withDefaults(changes[SETTINGS_KEY].newValue) }).catch(() => {});
  }
});

chrome.notifications.onClicked.addListener(async (id) => {
  const k = `notify:${id}`, pageSlug = (await chrome.storage.session.get(k))[k];
  const tab = pageSlug ? (await chrome.tabs.query({ url: PM_TABS })).find((t) => t.url?.includes(pageSlug)) : null;
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else await openDashboard(id === 'rec-export' ? '#settings' : '#today');
  chrome.notifications.clear(id);
  chrome.storage.session.remove(k);
});

chrome.action.onClicked.addListener(() => openDashboard('#today'));

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  ensureEngine().catch(() => {});
  chrome.action.setBadgeText({ text: '' }).catch(() => {}); // the day-total badge was removed (2026-12-14): clear any left over
  if (reason !== 'install' && reason !== 'update') return;
  if (reason === 'install') openDashboard('#welcome');
  // old content scripts clean themselves up on their next tick; fresh ones take over the open tabs
  for (const tab of await chrome.tabs.query({ url: PM_TABS })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT }).catch(() => {});
  }
});
chrome.runtime.onStartup.addListener(() => { ensureEngine().catch(() => {}); });

chrome.alarms.get('ensureEngine').then((a) => a || chrome.alarms.create('ensureEngine', { periodInMinutes: 0.5 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'ensureEngine') ensureEngine().catch(() => {}); });

// Test harness only (tests/harness.mjs): store a key and tell the engine. The secret is never logged or returned.
self.__testSetKey = async (keyId, secret) => {
  await saveKey(keyId, secret);
  await ensureEngine();
  for (let i = 0; i < 20; i++) { // the engine may still be booting
    if (await chrome.runtime.sendMessage({ t: 'eng.keyChanged' }).catch(() => null)) return;
    await sleep(250);
  }
};
