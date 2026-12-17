// Signed market-data WebSocket, opened from the offscreen document. A browser socket cannot set headers, so before every
// attempt the service worker installs a DNR session rule with freshly signed headers (sw.wsHeaders) and drops it on open
// or error (sw.wsClear). The server caps subscriptions per socket, so at most two are live: one MARKET_DATA over every
// watched or recorded slug and one TRADE over the recorded slugs and those of open decks (their Big trades), each replaced on
// its own when its list changes.
import { parseMarket } from '../lib/markets.js';

const WS_URL = 'wss://api.polymarket.us/v1/ws/markets';
const WS_PATH = '/v1/ws/markets';
const STALL_MS = 60e3, TRADE_STALL_MS = 15e3, GIVE_UP_WAIT_MS = 5 * 60e3, MAX_BACKOFF_MS = 60e3, OFFLINE_RETRY_MS = 2000, HELD_MS = 60e3;

const trading = (slug, now) => { const m = parseMarket(slug); return !m || (now >= m.start * 1000 && now < m.end * 1000); };
const num = (x) => Number(x?.value ?? x);
const levels = (xs) => (xs || []).map((l) => ({ px: num(l.px), qty: Number(l.qty) })).filter((l) => l.px >= 0 && l.qty > 0);
const norm = (xs) => [...new Set(xs)].sort().slice(0, 100);

// marketData -> {bids, offers}: Up terms, best first, numbers
export const parseBook = (md) => ({ bids: levels(md.bids), offers: levels(md.offers) });

// getSigner() -> sign(method, path) | null; sw(msg) -> Promise<reply>. Times are Date.now() ms.
// Whether one window's TRADE subscription should be renewed at second now (engine/main.js tradesStep says why): it
// opened [open, end) and trades; subscribed at sub, last trade seen at seen, renewed `renews` times so far.
export const renewDue = ({ open, end, sub, seen = -Infinity, renews = 0 }, now, quiet = 60, max = 3) =>
  open != null && now >= open && now < end && renews < max && ((sub < open && seen < open) || now - Math.max(open, sub, seen) >= quiet);

export function createMarketSocket({ getSigner, sw, onBook, onTrade = () => {}, onError = () => {}, onStatus, onGiveUp }) {
  let ws = null, status = 'off', slugs = [], trSlugs = [], mdId = null, trId = null, n = 0, busy = false, synced = false;
  let failed = 0, backoff = 1000, retryAt = 0, lastMsgAt = 0, stalled = false;
  const st = { wireBytes: 0, busyMs: 0, staleSubMsgs: 0, ext: '' };

  const setStatus = (s) => { if (s !== status) { status = s; onStatus(s, failed); } };
  const send = (o) => ws?.readyState === 1 && ws.send(JSON.stringify(o));
  const clearRule = () => sw({ t: 'sw.wsClear' }).catch(() => {});

  function sub(type, list, old) { // unsubscribe the old id, then subscribe the new list (none when empty)
    if (old) send({ unsubscribe: { request_id: old } });
    if (!list.length) return null;
    const id = `${type}-${++n}`;
    send({ subscribe: { requestId: id, subscriptionType: `SUBSCRIPTION_TYPE_${type}`, marketSlugs: list } });
    return id;
  }
  const subMd = () => { mdId = sub('MARKET_DATA', slugs, mdId); synced = false; };
  const subTr = () => { trId = sub('TRADE', trSlugs, trId); };

  // held: the socket worked for a minute. Anything less counts as a failed attempt.
  function retryLater(held) {
    if (!held && globalThis.navigator?.onLine === false) { // offline: not the key's fault, so not counted
      retryAt = Date.now() + OFFLINE_RETRY_MS; setStatus('down');
      return;
    }
    if (!held && ++failed >= 3) { // three attempts in a row failed: let the caller probe the key, retry in 5 min
      failed = 0; retryAt = Date.now() + GIVE_UP_WAIT_MS; setStatus('down'); onGiveUp();
      return;
    }
    retryAt = Date.now() + backoff;
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    setStatus('down');
  }
  globalThis.addEventListener?.('online', () => { failed = 0; backoff = 1000; retryAt = 0; });

  async function connect() {
    busy = true;
    setStatus('connecting');
    try {
      const sign = getSigner();
      if (!sign) return setStatus('off');
      const reply = await sw({ t: 'sw.wsHeaders', headers: await sign('GET', WS_PATH) });
      if (!reply?.ok) throw new Error('header rule not set');
      if (!slugs.length) return setStatus('off'); // stopped while signing
      open();
    } catch {
      retryLater(false);
    } finally {
      busy = false;
    }
  }

  function open() {
    const s = new WebSocket(WS_URL);
    let opened = false, openAt = 0;
    ws = s; mdId = trId = null; synced = false; stalled = false;
    s.onopen = () => {
      opened = true; openAt = lastMsgAt = Date.now(); st.ext = s.extensions || '';
      clearRule(); setStatus('open'); subMd(); subTr();
    };
    s.onmessage = (e) => {
      const t0 = performance.now();
      try {
        lastMsgAt = Date.now();
        st.wireBytes += e.data.length;
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        // With only MARKET_DATA subscribed and before it flows, an error is a refused subscribe: reopen (onclose backs off).
        // Once data flows or TRADE is subscribed, the caller decides (it drops TRADE): replies come in any order, and
        // closing would resubscribe a refused TRADE on every reopen.
        if (m.error) { if (synced || trId) onError(m); else s.close(); return; }
        const md = m.marketData;
        if (md?.marketSlug) {
          if (m.requestId === mdId) synced = true; else st.staleSubMsgs++; // a stale snapshot is still exact, so it is passed on
          onBook(md.marketSlug, parseBook(md), md);
        } else if (m.trade) {
          if (m.requestId !== trId) st.staleSubMsgs++;
          onTrade(m.trade);
        }
      } finally { st.busyMs += performance.now() - t0; }
    };
    s.onerror = () => { if (!opened) clearRule(); };
    s.onclose = () => {
      if (ws !== s) return;
      ws = null; mdId = trId = null; synced = false;
      // the server answers every subscribe with a snapshot, so getting data proves nothing: a socket that is refused or
      // goes quiet right after its snapshot counts as failed, and the give-up probe and 5-minute wait apply
      const held = opened && !stalled && Date.now() - openAt >= HELD_MS;
      if (held) { failed = 0; backoff = 1000; }
      retryLater(held);
    };
  }

  function stop() {
    const s = ws;
    ws = null; mdId = trId = null; synced = false;
    if (s) { s.onclose = null; s.close(); }
    setStatus('off');
  }

  return {
    // renew: subscribe TRADE afresh even though its slugs are the same (a subscription that streams nothing)
    setSlugs(next, { tradeSlugs = [], renew = false } = {}) {
      const md = norm(next), tr = norm(tradeSlugs), mdChanged = md.join() !== slugs.join(), trChanged = tr.join() !== trSlugs.join();
      slugs = md; trSlugs = tr;
      if (!slugs.length) { if (mdChanged) stop(); return; }
      if (ws?.readyState !== 1) return; // a socket still connecting subscribes on open
      if (mdChanged) subMd();
      if (trChanged || renew) subTr();
    },
    tick(now) {
      if (!slugs.length || busy) return;
      if (!ws && now >= retryAt) connect();
      // stalled: onclose reconnects. BTC books change several times a second, so with TRADE on 15 s of silence is a dead
      // socket. An ended window goes quiet for good, so only silence while a window trades counts.
      else if (ws?.readyState === 1 && now - lastMsgAt > (trSlugs.length ? TRADE_STALL_MS : STALL_MS) && slugs.some((x) => trading(x, now))) { stalled = true; ws.close(); }
    },
    synced: () => synced,
    stats: () => ({ ...st }),
    close() { slugs = []; trSlugs = []; stop(); },
  };
}
