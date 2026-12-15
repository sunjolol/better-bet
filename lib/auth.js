// Polymarket US request signing: base64 Ed25519 over `timestamp + METHOD + path` (path without the query string).
// Works in extension pages, service workers, the offscreen document and Node (WebCrypto).
// importSecret() turns the pasted secret into a NON-extractable CryptoKey that can be stored in IndexedDB;
// the raw secret is never kept. makeSigner() is the one-shot form of importSecret + signerFor.
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const PKCS8_PREFIX = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
const BAD = 'That key does not look right: expected a key ID and a base64 secret.';

export async function importSecret(secretB64) {
  let seed;
  try { seed = unb64(String(secretB64 ?? '').trim()).slice(0, 32); } catch { throw new Error(BAD); }
  if (seed.length !== 32) throw new Error(BAD);
  return crypto.subtle.importKey('pkcs8', new Uint8Array([...PKCS8_PREFIX, ...seed]), { name: 'Ed25519' }, false, ['sign']);
}

// now() = the clock to stamp requests with (the engine passes its server-corrected clock)
export function signerFor(keyId, key, now = Date.now) {
  if (!keyId || !key) throw new Error(BAD);
  return async (method, path) => {
    const ts = String(Math.round(now()));
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(ts + method + path.split('?')[0])));
    return { 'X-PM-Access-Key': keyId, 'X-PM-Timestamp': ts, 'X-PM-Signature': b64(sig) };
  };
}

export async function makeSigner(keyId, secretB64) {
  if (!keyId) throw new Error(BAD);
  return signerFor(keyId, await importSecret(secretB64));
}
