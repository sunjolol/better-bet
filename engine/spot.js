// Public Coinbase and Kraken BTC sockets for the deck (plan §2.5): both books kept in engine/book.js, a heat column every
// 3 s, a Coinbase re-snapshot every 10 min (level2_batch has no checksum) and a Kraken resubscribe when its checksum
// misses. No key, read-only market data. The engine opens them only while a deck is open on a BTC page.
import { COL, newGrid, cbBook, cbApply, krBook, krApply, addColumn, addTrade, bookView, flowOf } from './book.js';

const CB_URL = 'wss://ws-feed.exchange.coinbase.com', KR_URL = 'wss://ws.kraken.com/v2';
const CB_L2 = { product_ids: ['BTC-USD'], channels: ['level2_batch'] };
const KR_BOOK = { channel: 'book', symbol: ['BTC/USD'], depth: 500 };
const STALL_MS = 15e3, STALE_MS = 5e3, MAX_BACKOFF_MS = 60e3, OFFLINE_RETRY_MS = 2000, HELD_MS = 60e3;
const CB_RESNAP_MS = 600e3, KR_RESUB_GAP_MS = 10e3; // both venues send a heartbeat every second

// One reconnecting socket, as engine/ws.js minus signing: backoff 1 s doubling to 60 s, 2 s retries while offline that
// are not counted, a socket that held 60 s without a stall resets the backoff, 15 s of silence closes it (onclose
// retries), and stop() nulls onclose first.
function venueSocket(url, { now, onOpen, onMessage, onDrop }) {
  let ws = null, on = false, backoff = 1000, retryAt = 0, openAt = 0, lastMsgAt = 0, stalled = false;
  globalThis.addEventListener?.('online', () => { backoff = 1000; retryAt = 0; });

  function retryLater(held) {
    if (held) backoff = 1000;
    if (!held && globalThis.navigator?.onLine === false) { retryAt = now() + OFFLINE_RETRY_MS; return; }
    retryAt = now() + backoff;
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  }

  function connect() {
    let s;
    try { s = new WebSocket(url); } catch { return retryLater(false); }
    let opened = false;
    ws = s; stalled = false;
    const send = (o) => s.readyState === 1 && s.send(JSON.stringify(o));
    s.onopen = () => { opened = true; openAt = lastMsgAt = now(); onOpen(send); };
    s.onmessage = (e) => {
      lastMsgAt = now();
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      onMessage(m, send, () => s.close());
    };
    s.onclose = () => {
      if (ws !== s) return;
      ws = null; onDrop();
      retryLater(opened && !stalled && now() - openAt >= HELD_MS);
    };
  }

  return {
    tick(t) {
      if (!on) return;
      if (!ws && t >= retryAt) connect();
      else if (ws?.readyState === 1 && t - lastMsgAt > STALL_MS) { stalled = true; ws.close(); }
    },
    open() { on = true; },
    stop() {
      const s = ws;
      on = false; ws = null; retryAt = 0; backoff = 1000;
      if (s) { s.onclose = null; s.close(); onDrop(); }
    },
    state: () => (!on ? 'off' : ws?.readyState !== 1 ? 'down' : now() - lastMsgAt > STALE_MS ? 'stale' : 'open'),
    send: (o) => ws?.readyState === 1 && ws.send(JSON.stringify(o)),
  };
}

// onStatus({coinbase, kraken}) on a change, each 'live'|'stale'|'down'|'off' (plan §3.5 feeds); onBook(t) after each new
// column; onTrade(venue, side, price, size) per exchange trade (side = the resting side hit). now() -> ms for the socket
// timers; tick(nowMs, brti) stamps columns with nowMs (engine time) and takes the newest BTC index price for the basis.
export function createSpotFeeds({ onStatus = () => {}, onBook = () => {}, onTrade = () => {}, now = () => Date.now() } = {}) {
  const grid = newGrid();
  let cb = cbBook(), kr = krBook(), cbSubAt = 0, krSubAt = 0, lastCol = 0, last = '';

  const trade = (venue, side, p, size) => { addTrade(grid, venue, side, p, size); onTrade(venue, side, p, size); };
  const krResub = (send) => { // the book stays out of use (kr.ok false) until the new snapshot
    if (now() - krSubAt < KR_RESUB_GAP_MS) return;
    krSubAt = now();
    send({ method: 'unsubscribe', params: KR_BOOK });
    send({ method: 'subscribe', params: { ...KR_BOOK, snapshot: true } });
  };

  const coinbase = venueSocket(CB_URL, {
    now,
    onOpen(send) {
      cb = cbBook(); cbSubAt = now();
      send({ type: 'subscribe', product_ids: CB_L2.product_ids, channels: ['level2_batch', 'matches', 'heartbeat'] });
    },
    onMessage(m, send, close) {
      if (m.type === 'snapshot' || m.type === 'l2update') cbApply(cb, m);
      else if (m.type === 'match') trade('coinbase', m.side === 'buy' ? 'bid' : 'ask', +m.price, +m.size); // side = maker side
      else if (m.type === 'error') close();
    },
    onDrop() { cb.ok = false; },
  });
  const kraken = venueSocket(KR_URL, {
    now,
    onOpen(send) {
      kr = krBook(); krSubAt = now();
      send({ method: 'subscribe', params: { ...KR_BOOK, snapshot: true } });
      send({ method: 'subscribe', params: { channel: 'trade', symbol: KR_BOOK.symbol, snapshot: false } });
    },
    onMessage(m, send) {
      if (m.channel === 'book' && (m.type === 'snapshot' || m.type === 'update')) { if (!krApply(kr, m.type, m.data[0])) krResub(send); }
      else if (m.channel === 'trade' && m.type === 'update') for (const d of m.data) trade('kraken', d.side === 'buy' ? 'ask' : 'bid', d.price, d.qty); // side = taker side
    },
    onDrop() { kr.ok = false; },
  });

  const status = () => {
    const of = (s, ok) => (s === 'open' ? (ok ? 'live' : 'stale') : s);
    return { coinbase: of(coinbase.state(), cb.ok), kraken: of(kraken.state(), kr.ok) };
  };
  const report = () => { const s = status(), k = s.coinbase + s.kraken; if (k !== last) { last = k; onStatus(s); } };

  return {
    open() { coinbase.open(); kraken.open(); report(); },
    close() { coinbase.stop(); kraken.stop(); report(); }, // the grid stays: columns while closed are just missing
    tick(nowMs, brti = null) {
      const t = now();
      coinbase.tick(t); kraken.tick(t);
      if (coinbase.state() === 'open' && t - cbSubAt >= CB_RESNAP_MS) { // re-snapshot; the old book serves until it lands
        cbSubAt = t;
        coinbase.send({ type: 'unsubscribe', ...CB_L2 });
        coinbase.send({ type: 'subscribe', ...CB_L2 });
      }
      if (kraken.state() === 'open' && !kr.ok) krResub(kraken.send); // a miss inside the gap, or no snapshot yet
      const col = Math.floor(nowMs / 1000 / COL) * COL;
      if (col > lastCol && (cb.ok || kr.ok)) { lastCol = col; if (addColumn(grid, col, { coinbase: cb, kraken: kr }, brti)) onBook(col); }
      report();
    },
    status,
    grid,
    view: (opts) => bookView(grid, opts), // the plan §3.5 `book` object; see book.js bookView
    flow: (nowSec, secs) => flowOf(grid, nowSec, secs), // buying vs selling over the last `secs` seconds; see book.js flowOf
  };
}
