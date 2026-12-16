// End-to-end encryption helpers (Web Crypto, AES-256-GCM).
// Keys never leave the devices except inside pairing / recovery codes
// the user shares themselves.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64uEncode(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64uDecode(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomId(bytes = 16) {
  return b64uEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function newKey() {
  return randomId(32);
}

async function importKey(keyB64) {
  const raw = b64uDecode(keyB64);
  if (raw.length !== 32) throw new Error('Bad key');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// `context` binds the ciphertext to where it is stored, so a ciphertext
// can't be swapped into another document.
export async function encryptJSON(keyB64, obj, context) {
  const key = await importKey(keyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(context) },
    key,
    enc.encode(JSON.stringify(obj)),
  );
  return { iv: b64uEncode(iv), ct: b64uEncode(new Uint8Array(ct)) };
}

export async function decryptJSON(keyB64, { iv, ct }, context) {
  const key = await importKey(keyB64);
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64uDecode(iv), additionalData: enc.encode(context) },
    key,
    b64uDecode(ct),
  );
  return JSON.parse(dec.decode(pt));
}

// Encodes a small object as a copy-pasteable code like "P1.eyJ1Ijoi...".
export function packCode(prefix, obj) {
  return `${prefix}.${b64uEncode(enc.encode(JSON.stringify(obj)))}`;
}

export function unpackCode(prefix, code) {
  const clean = String(code || '').trim().replace(/\s+/g, '');
  // Accept a full link too: take what follows "#pair=" if present.
  const m = clean.match(/[#?&]pair=([^&]+)/);
  const body = m ? decodeURIComponent(m[1]) : clean;
  if (!body.startsWith(prefix + '.')) return null;
  try {
    return JSON.parse(dec.decode(b64uDecode(body.slice(prefix.length + 1))));
  } catch {
    return null;
  }
}

// PIN hashing for the app lock.
export async function hashPin(pin, saltB64) {
  const salt = saltB64 ? b64uDecode(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 150000 },
    base,
    256,
  );
  return { salt: b64uEncode(salt), hash: b64uEncode(new Uint8Array(bits)) };
}
