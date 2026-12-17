// Signed activities poller (spec G8). Incremental: limit=10, follows nextCursor until a page holds an item already stored
// (max 10 pages). Backfill: limit=100 until eof or a page whose items are all stored (max 50 pages).
// After a 401 or 429 it sends nothing until refresh(). Runs one request chain at a time.
import { normalizeActivities } from '../lib/journal.js';
import { signedFetch } from './keystore.js';

const PATH = '/v1/portfolio/activities';

// getSigner() -> sign | null; isStored(fill | resolution | cash row) -> Promise<boolean>; now() = the engine clock (ms)
export function createFillsPoller({ getSigner, isStored, onData, onStatus, onHttp, now = Date.now }) {
  let stopped = false, pending = 0, lastAt = -Infinity, okAt = 0, fails = 0, chain = Promise.resolve();

  // resolves true only when every page came back 200
  async function run(limit, maxPages, done, isKnown = isStored) {
    const sign = getSigner();
    if (!sign || stopped) return false;
    lastAt = now();
    const fills = [], resolutions = [], cash = [];
    let cursor = '', ok = true;
    for (let p = 0; p < maxPages; p++) {
      const r = await signedFetch(sign, `${PATH}?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (r.status !== 200 || !r.json) {
        ok = false;
        if (r.status === 401 || r.status === 429) { stopped = true; onHttp(r.status); }
        break;
      }
      const page = normalizeActivities(r.json.activities);
      const items = [...page.fills, ...page.resolutions, ...page.cash], known = await Promise.all(items.map(isKnown));
      items.forEach((x, i) => known[i] || (i < page.fills.length ? fills : i < page.fills.length + page.resolutions.length ? resolutions : cash).push(x));
      if (r.json.eof || !r.json.nextCursor || done(known.filter(Boolean).length, known.length)) break;
      cursor = r.json.nextCursor;
    }
    if (ok) { okAt = now(); fails = 0; } else fails++;
    onStatus({ okAt, fails });
    if (fills.length || resolutions.length || cash.length) await onData({ fills, resolutions, cash });
    return ok;
  }

  const queue = (job) => {
    pending++;
    const p = chain.then(job).catch(() => false);
    chain = p.then(() => { pending--; });
    return p;
  };

  return {
    // cadenceMs 0 = poll now (a panel became visible)
    tick(t, cadenceMs) {
      if (!pending && !stopped && t - lastAt >= cadenceMs) queue(() => run(10, 10, (known) => known > 0));
    },
    refresh() { stopped = false; lastAt = -Infinity; },
    backfill: () => queue(() => run(100, 50, (known, n) => n > 0 && known === n)),
    // the whole history again, overwriting stored rows (after a parsing fix); resolves true if it finished
    rescan: () => queue(() => run(100, 50, () => false, async () => false)),
  };
}
