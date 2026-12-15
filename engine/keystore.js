// The API key: stored only as a non-extractable Ed25519 CryptoKey in IDB `secrets`; the pasted secret text is never kept.
// signedFetch is the one place that sends signed requests, and it only ever sends GET.
import { importSecret, signerFor } from '../lib/auth.js';
import { get, put, del } from './db.js';

export const API = 'https://api.polymarket.us';
const ID = 'apiKey';
const tail = (keyId) => String(keyId).slice(-4);

export async function saveKey(keyId, secretB64) {
  const id = String(keyId ?? '').trim();
  const key = await importSecret(secretB64); // throws a user-facing message on a malformed secret
  signerFor(id, key); // throws on an empty key id
  await put('secrets', { id: ID, keyId: id, key, savedAt: Date.now() });
  return { keyIdTail: tail(id) };
}

// now: the clock the signatures are stamped with (default Date.now)
export async function loadSigner(now) {
  const row = await get('secrets', ID);
  return row ? { keyId: row.keyId, sign: signerFor(row.keyId, row.key, now) } : null;
}

export async function keyInfo() {
  const row = await get('secrets', ID);
  return row ? { keyIdTail: tail(row.keyId), savedAt: row.savedAt } : null;
}

export const removeKey = () => del('secrets', ID);

// -> {status, json, date}; status 0 = network error. Never throws on an HTTP status.
export async function signedFetch(sign, path) {
  try {
    const r = await fetch(API + path, { headers: await sign('GET', path), cache: 'no-store' });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: r.status, json, date: r.headers.get('date') };
  } catch {
    return { status: 0, json: null, date: null };
  }
}
