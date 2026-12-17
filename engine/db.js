// IndexedDB `pmh` (spec G6). Shared by the engine, the dashboard and the service worker; pure module (globalThis.indexedDB only).
const NAME = 'pmh', VERSION = 8;
const STORES = {
  secrets: { keyPath: 'id' },
  fills: { keyPath: 'id', indexes: ['ts'] },
  resolutions: { keyPath: 'slug' },
  cash: { keyPath: 'id' }, // deposits, withdrawals, bonuses and rebates (lib/journal.js normalizeActivities)
  results: { keyPath: 'slug' },
  events: { keyPath: 'id', autoIncrement: true, indexes: ['ts', 'kind'] },
  tags: { keyPath: 'slug' },
  meta: { keyPath: 'k' },
  rec: { keyPath: 'k' }, // recorder rows, k = [m, slug, flushMs] (engine/recorder.js)
  recgaps: { keyPath: 'from' },
  recclock: { keyPath: 'at' },
  snipes: { keyPath: 'slug' }, // value snipes with their lights (engine/main.js logSnipes)
  grades: { keyPath: 'slug' }, // Finish score at 5 / 2 minutes left, and the result (engine/main.js gradeFinish)
  history: { keyPath: 'slug', indexes: ['start'] }, // one row a minute of every watched BTC window (engine/history.js)
  grid: { keyPath: 'h' }, // BTC's 5 s points by UTC hour, for Project's past charts and the typical move (engine/main.js logGrid)
  wallets: { keyPath: 'w' }, // each main-site wallet's record since the bundled file (engine/intl.js, history.js addRecords)
};

let dbp = null;
const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

export function openDb() {
  if (dbp) return dbp;
  const req = globalThis.indexedDB.open(NAME, VERSION);
  // creates any missing store or index by name, so a later version bump only adds what is new
  req.onupgradeneeded = () => {
    const db = req.result, tx = req.transaction;
    for (const [name, { keyPath, autoIncrement = false, indexes = [] }] of Object.entries(STORES)) {
      const os = db.objectStoreNames.contains(name) ? tx.objectStore(name) : db.createObjectStore(name, { keyPath, autoIncrement });
      for (const ix of indexes) if (!os.indexNames.contains(ix)) os.createIndex(ix, ix);
    }
  };
  dbp = done(req).then((db) => {
    db.onversionchange = () => { db.close(); dbp = null; };
    db.onclose = () => { dbp = null; };
    return db;
  }, (e) => { dbp = null; throw e; });
  return dbp;
}

const txDone = (tx) => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error); });

async function run(store, mode, fn) {
  const tx = (await openDb()).transaction(store, mode);
  const result = fn(tx.objectStore(store));
  await txDone(tx);
  return result instanceof IDBRequest ? result.result : result;
}

export const get = (store, key) => run(store, 'readonly', (os) => os.get(key));
export const count = (store) => run(store, 'readonly', (os) => os.count());
export const del = (store, key) => run(store, 'readwrite', (os) => os.delete(key));

export function put(store, rowOrRows) {
  const rows = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
  return run(store, 'readwrite', (os) => { for (const r of rows) os.put(r); });
}

// { [store]: rows } in one readwrite transaction (the recorder's flush)
export async function putMany(batch) {
  const names = Object.keys(batch).filter((s) => batch[s]?.length);
  if (!names.length) return;
  const tx = (await openDb()).transaction(names, 'readwrite');
  for (const s of names) { const os = tx.objectStore(s); for (const r of batch[s]) os.put(r); }
  await txDone(tx);
}

// {index, range, limit, reverse}: range is an IDBKeyRange (or a key); reverse walks newest first.
export function getAll(store, { index, range, limit, reverse = false } = {}) {
  return run(store, 'readonly', (os) => {
    const src = index ? os.index(index) : os;
    if (!reverse) return src.getAll(range, limit);
    const out = [];
    src.openCursor(range, 'prev').onsuccess = (e) => {
      const c = e.target.result;
      if (c && (!limit || out.length < limit)) { out.push(c.value); c.continue(); }
    };
    return out;
  });
}

export function logEvent(row) {
  const { id, ...r } = row; // the store assigns the id
  return run('events', 'readwrite', (os) => os.add({ ...r, ts: r.ts ?? Date.now() }));
}
