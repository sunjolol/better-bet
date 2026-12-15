// Per-second recorder (docs/recorder-spec.md): BTC 5m/15m books and trades from the engine's socket, stored as one
// IndexedDB row per (market, minute) that starts with a full ladder and then holds diffs, plus explicit gap rows and
// Coinbase clock anchors. Exports gzip JSON Lines. Pure: no chrome.*, DOM or top-level side effects.
import { slugOf, LEN } from '../lib/markets.js';

export const REC_V = 1, KEEP_DAYS = 14;
const DAY_MS = 86400e3, BATCH = 200, MAX_EVENTS = 100000, STUCK_MS = 30e3, SUSPEND_MS = 5000;
const IDS_MS = 120e3, REPLAY_MS = 60e3, LADDER_TTL_MS = 300e3;
const IGNORE = new Set(['off', 'key', 'rejected']); // in other gaps, data that arrives is real and is kept
const c100 = (x) => Math.round(Number(x?.value ?? x) * 100);

// Every BTC 5m and 15m window W with W.start − 295 ≤ nowSec < W.end + 5 (3–4 slugs; changes only at boundary + 5 s).
export function recSlugs(nowSec) {
  const out = [];
  for (const h of ['5m', '15m']) {
    const L = LEN[h];
    for (let s = Math.floor((nowSec + 295) / L) * L; s + L + 5 > nowSec; s -= L) out.push(slugOf('btc', h, s));
  }
  return out;
}

// {bids, offers} (Up terms, numbers) -> Map(+cents bid | −cents offer -> contracts × 100)
export function ladderOf(book) {
  const m = new Map();
  for (const [side, sign] of [[book.bids, 1], [book.offers, -1]]) {
    for (const l of side) { const q = c100(l.qty); if (q) m.set(sign * c100(l.px), q); } // q 0 means "removed" in a diff
  }
  return m;
}

export function diffLadder(prev, next) {
  const out = [];
  for (const [p, q] of next) if (prev.get(p) !== q) out.push(p, q);
  for (const p of prev.keys()) if (!next.has(p)) out.push(p, 0);
  return out;
}

// Replays one Event [t, x, f, p, q, …]: a full event starts a new ladder, a diff updates `ladder` in place.
export function applyEvent(ladder, ev) {
  const L = ev[2] ? new Map() : ladder;
  for (let i = 3; i < ev.length; i += 2) if (ev[i + 1]) L.set(ev[i], ev[i + 1]); else L.delete(ev[i]);
  return L;
}

export function tradeSide(taker) {
  const i = taker?.intent;
  if (i === 'ORDER_INTENT_BUY_LONG' || i === 'ORDER_INTENT_SELL_SHORT') return 1;
  if (i === 'ORDER_INTENT_SELL_LONG' || i === 'ORDER_INTENT_BUY_SHORT') return 0;
  if (i === 'ORDER_INTENT_UNDEFINED') return taker.side === 'ORDER_SIDE_BUY' ? 1 : taker.side === 'ORDER_SIDE_SELL' ? 0 : -1;
  return -1;
}

export const pruneCutoff = (nowMs) => nowMs - KEEP_DAYS * DAY_MS;

// db = engine/db.js (or a fake with the same del/getAll). Runs at boot and hourly, whether or not recording is on.
// spare: keep rows from exportedThrough on (with their gaps and clocks), because the user has not yet been warned 48 h.
// -> pruneAt: when the oldest unexported row turns KEEP_DAYS old (ms), or null when everything is exported
export async function pruneRecording(db, nowMs, { exportedThrough = null, spare = false } = {}) {
  const cut = spare ? Math.min(pruneCutoff(nowMs), exportedThrough ?? 0) : pruneCutoff(nowMs);
  await db.del('rec', IDBKeyRange.upperBound([cut / 1000], true));
  await db.del('recclock', IDBKeyRange.upperBound(cut, true));
  for (const g of await db.getAll('recgaps')) if (g.to < cut) await db.del('recgaps', g.from);
  const [first] = await db.getAll('rec', { range: IDBKeyRange.lowerBound([(exportedThrough ?? 0) / 1000]), limit: 1 });
  return first ? first.k[0] * 1000 + KEEP_DAYS * DAY_MS : null;
}

// write(batch) -> Promise, batch = { rec, recgaps, recclock, meta } (db.putMany). All stored times use the recorder clock;
// serverNow (the engine's corrected clock) only picks the recorded set and dates boot against server trade times.
export function createRecorder({ write, now = Date.now, serverNow = now }) {
  let lastNow = 0;
  const clk = () => (lastNow = Math.max(now(), lastNow)); // never steps back, so key order stays recording order
  let bootAt = clk(), lastGapEnd = bootAt, lastMsg = 0, prevTick = 0, minute = Math.floor(bootAt / 60000) * 60, lastFlush = 0;
  let reason = 'off', open = null, storageDown = false, exportedThrough = null, pending = null, dupTrades = 0, sockStats = {}, metaNow = false;
  let st = { status: 'off', reason: 'off', since: bootAt }, setAt = -1, set = null;
  const bufs = new Map(), ladders = new Map(), ids = new Map(), newest = new Map(), dirty = new Set(), clocks = [];

  const inSet = (slug) => {
    const s = Math.floor(serverNow() / 1000);
    if (s !== setAt) { setAt = s; set = new Set(recSlugs(s)); }
    return set.has(slug);
  };
  function bufOf(slug, t) {
    const m = Math.floor(t / 60000) * 60, k = `${m} ${slug}`;
    let b = bufs.get(k);
    if (!b) bufs.set(k, (b = { m, slug, b: [], tr: [], vol: null, n: 0, first: t }));
    return b;
  }
  const addGap = (from, to, why) => { dirty.add({ from, to, reason: why }); lastGapEnd = Math.max(lastGapEnd, to); ladders.clear(); };
  const dropBuffers = (from, t) => { addGap(from, t, 'storage'); bufs.clear(); storageDown = true; };

  function flush(t, mNow) {
    minute = mNow; metaNow = false;
    const flushMs = (lastFlush = Math.max(t, lastFlush + 1)), rows = [];
    for (const [k, b] of bufs) if (b.m < mNow) { rows.push({ k: [b.m, b.slug, flushMs], b: b.b, tr: b.tr, vol: b.vol }); bufs.delete(k); }
    if (open) { open.to = t; dirty.add(open); }
    const gaps = [...dirty], cl = clocks.splice(0);
    dirty.clear();
    const { wireBytes = 0, busyMs = 0, staleSubMsgs = 0, ext = '', err = null } = sockStats;
    const batch = {
      rec: rows, recgaps: gaps.map(({ from, to, reason: r }) => ({ from, to, reason: r })), recclock: cl,
      meta: [{ k: 'rec', v: { lastAt: mNow * 1000, exportedThrough, stats: { since: bootAt, wireBytes, busyMs: Math.round(busyMs), dupTrades, staleSubMsgs, ext, err } } }],
    };
    const p = (pending = { at: t, from: Math.min(t, ...rows.map((r) => r.k[0] * 1000)), stuck: false });
    return Promise.resolve().then(() => write(batch)).then(() => { storageDown = false; }, (e) => {
      // the rows are lost; gap and clock rows are small and go out with the next flush
      addGap(p.from, clk(), 'storage');
      storageDown = true;
      for (const g of gaps) dirty.add(g);
      clocks.unshift(...cl);
      throw e;
    }).finally(() => { if (pending === p) pending = null; });
  }

  return {
    boot(v) {
      lastNow = Math.max(lastNow, v?.lastAt ?? 0);
      bootAt = lastGapEnd = clk();
      exportedThrough = v?.exportedThrough ?? null;
      if (v?.lastAt) addGap(v.lastAt, bootAt, 'engine'); // browser closed, engine restart or extension update
    },
    book(slug, book, md) {
      if (IGNORE.has(reason)) return;
      const t = clk();
      if (!inSet(slug)) return;
      lastMsg = t;
      const next = ladderOf(book), prev = ladders.get(slug), b = bufOf(slug, t);
      ladders.set(slug, { lad: next, at: t });
      // every message is a full snapshot, so a diff against the previous one is exact
      const full = !prev || !b.b.length, pairs = full ? [...next].flat() : diffLadder(prev.lad, next);
      if (!full && !pairs.length) return;
      const base = b.m * 1000, vol = c100(md?.stats?.sharesTraded);
      b.b.push([t - base, Date.parse(md?.transactTime) - base, full ? 1 : 0, ...pairs]);
      if (Number.isFinite(vol)) b.vol = [b.vol?.[0] ?? vol, vol];
      b.n++;
    },
    trade(tr) {
      if (IGNORE.has(reason)) return;
      const t = clk(), slug = tr?.marketSlug;
      if (!inSet(slug)) return;
      lastMsg = t;
      const tt = Date.parse(tr.tradeTime), nw = newest.get(slug) ?? -Infinity;
      // replays: a recent id, a print from before boot (in server time), or one far older than the newest (beyond the id
      // map only a replay is that late)
      if ((tr.id != null && ids.has(tr.id)) || !(tt >= bootAt + serverNow() - now()) || tt < nw - REPLAY_MS) { dupTrades++; return; }
      if (tr.id != null) ids.set(tr.id, t);
      if (tt > nw) newest.set(slug, tt);
      const b = bufOf(slug, t), x = tt - b.m * 1000, px = c100(tr.price), q = c100(tr.quantity), up = tradeSide(tr.taker), n = b.tr.length;
      if (n && b.tr[n - 4] === x && b.tr[n - 3] === px && b.tr[n - 1] === up) b.tr[n - 2] += q;
      else { b.tr.push(x, px, q, up); b.n++; }
    },
    clock(anchor) { clocks.push(anchor); },
    tick(next, stats = {}) {
      const t = clk();
      sockStats = stats;
      if (prevTick && t - prevTick > SUSPEND_MS) { // sleep, hibernate or a frozen engine
        if (open) { open.to = prevTick; dirty.add(open); open = null; }
        addGap(Math.max(lastGapEnd, prevTick), t, 'suspend');
      }
      prevTick = t;
      const cur = open?.reason ?? null;
      if (next !== cur) {
        if (open) { open.to = t; dirty.add(open); lastGapEnd = t; open = null; }
        // a gap that interrupts recording starts at the last message, so a stalled socket is covered from then
        if (next) { open = { from: cur ? t : Math.max(lastGapEnd, Math.min(t, lastMsg)), to: t, reason: next }; dirty.add(open); ladders.clear(); }
      }
      reason = next;
      for (const [id, at] of ids) { if (t - at <= IDS_MS) break; ids.delete(id); }

      let n = 0, oldest = t;
      for (const b of bufs.values()) { n += b.n; oldest = Math.min(oldest, b.first); }
      const stuck = pending && !pending.stuck && t - pending.at > STUCK_MS;
      if (stuck) pending.stuck = true;
      if (stuck || n > MAX_EVENTS) dropBuffers(Math.min(oldest, stuck ? pending.from : t), t);

      const r = reason ?? (storageDown ? 'storage' : null), s = r === 'off' ? 'off' : r == null || r === 'resub' ? 'live' : 'down';
      st = { status: s, reason: r, since: s === st.status ? st.since : t };

      const mNow = Math.floor(t / 60000) * 60;
      if ((mNow === minute && !metaNow) || pending) return undefined;
      for (const [slug, l] of ladders) if (t - l.at > LADDER_TTL_MS) ladders.delete(slug);
      for (const slug of newest.keys()) if (!inSet(slug)) newest.delete(slug);
      return flush(t, mNow);
    },
    lastMsgAt: () => lastMsg,
    status: () => ({ ...st, exportedThrough }),
    // stored at the next tick rather than the next minute, so an engine restart cannot undo a finished export
    setExported(through) { exportedThrough = Math.max(exportedThrough ?? 0, through); metaNow = true; },
  };
}

// firstAt, lastAt, exportedThrough, now: ms; gaps: [{from, to}]. Recorded = span − the union of gaps.
export function recSummary({ firstAt, lastAt, gaps = [], exportedThrough, now }) {
  const sorted = [...gaps].sort((a, b) => a.from - b.from);
  const covered = (a, b) => {
    if (a == null || b == null || b <= a) return 0;
    let total = b - a, end = a;
    for (const g of sorted) {
      const s = Math.max(g.from, end), e = Math.min(g.to, b);
      if (e > s) { total -= e - s; end = e; }
    }
    return total;
  };
  let first = firstAt == null ? null : Math.max(firstAt, exportedThrough ?? 0);
  for (const g of sorted) if (first != null && g.from <= first && g.to > first) first = g.to; // the oldest unexported recorded instant
  const notExportedMs = covered(first, lastAt), pruneAt = notExportedMs > 0 ? first + KEEP_DAYS * DAY_MS : null;
  return { recordedMs: covered(firstAt, lastAt), notExportedMs, pruneAt, caution: pruneAt != null && now >= pruneAt - 48 * 3600e3 };
}

// io = { readRows(after, limit) (rows in key order after `after`), readGaps(from, to), readClock(from, to), meta (meta.rec's v) }.
// onProgress(fraction 0–1, by minute). The stream pulls one 200-row batch at a time, so only one batch is in memory.
export function exportRecording(io, { from, to, onProgress }) {
  const meta = io.meta?.v ?? io.meta, mFrom = Math.floor(from / 60000) * 60, mTo = to / 1000;
  const counts = { chunks: 0, gaps: 0, clocks: 0 }, line = (o) => `${JSON.stringify(o)}\n`;
  let after = null, ok, fail;
  const done = new Promise((a, b) => { ok = a; fail = b; });
  done.catch(() => {}); // the stream reports the same error to whoever reads it
  const guard = (f) => async (c) => { try { await f(c); } catch (e) { fail(e); throw e; } };
  const lines = new ReadableStream({
    start: guard(async (c) => {
      const [gaps, clocks] = await Promise.all([io.readGaps(from, to), io.readClock(from, to)]);
      let s = line({ type: 'header', v: REC_V, from, to, exportedAt: Date.now(), engine: meta?.stats ?? null });
      for (const g of gaps) if (g.to >= from && g.from <= to) { s += line({ type: 'gap', from: g.from, to: g.to, reason: g.reason }); counts.gaps++; }
      for (const k of clocks) if (k.at >= from && k.at <= to) { s += line({ type: 'clock', at: k.at, cb: k.cb, rtt: k.rtt }); counts.clocks++; }
      c.enqueue(s);
    }),
    pull: guard(async (c) => {
      const rows = await io.readRows(after, BATCH);
      let s = '', end = rows.length < BATCH;
      for (const r of rows) {
        after = r.k;
        if (r.k[0] < mFrom) continue;
        if (r.k[0] >= mTo) { end = true; break; }
        s += line({ type: 'chunk', k: r.k, b: r.b, tr: r.tr, vol: r.vol });
        counts.chunks++;
      }
      onProgress?.(end ? 1 : Math.min(1, Math.max(0, ((after?.[0] ?? mFrom) - mFrom) / (mTo - mFrom || 1))));
      if (!end) { c.enqueue(s); return; }
      c.enqueue(s + line({ type: 'end', ...counts }));
      c.close();
      ok({ ...counts });
    }),
  });
  return { stream: lines.pipeThrough(new TextEncoderStream()).pipeThrough(new CompressionStream('gzip')), done };
}
