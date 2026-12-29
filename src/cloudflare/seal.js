// Google logins are stored encrypted. The key is a Worker secret, so the database alone does not open them.
import { fromBase64, toBase64 } from '../core/bytes.js';

const cipher = async (key) => crypto.subtle.importKey('raw', fromBase64(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
/** Ties the stored login to its user, so that it can't be moved to another one. */
const params = (iv, userId) => ({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(String(userId)) });

export async function seal(key, userId, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(params(iv, userId), await cipher(key), new TextEncoder().encode(text));
  const all = new Uint8Array(12 + data.byteLength);
  all.set(iv);
  all.set(new Uint8Array(data), 12);
  return toBase64(all);
}

export async function open(key, userId, sealed) {
  const all = fromBase64(sealed);
  return new TextDecoder().decode(await crypto.subtle.decrypt(params(all.slice(0, 12), userId), await cipher(key), all.slice(12)));
}
