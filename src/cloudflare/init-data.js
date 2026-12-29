import { sameText } from './same-text.js';

/** How long after opening the app its requests are taken. */
const MAX_AGE = 24 * 60 * 60;

async function hmac(key, text) {
  const encode = (value) => (typeof value === 'string' ? new TextEncoder().encode(value) : value);
  const imported = await crypto.subtle.importKey('raw', encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', imported, encode(text));
}

/**
 * Who opened the mini app, as Telegram signed it with the bot's token, or null if it did not or that is long ago.
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export async function appUser(initData, token, now = Date.now()) {
  const fields = new URLSearchParams(initData);
  const hash = fields.get('hash');
  fields.delete('hash');
  if (!hash) return null;
  const signed = [...fields].map(([key, value]) => `${key}=${value}`).sort().join('\n');
  const expected = [...new Uint8Array(await hmac(await hmac('WebAppData', token), signed))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (!sameText(hash, expected)) return null;
  if (!(now / 1000 - Number(fields.get('auth_date')) < MAX_AGE)) return null;
  try {
    const user = JSON.parse(fields.get('user'));
    return Number.isSafeInteger(user?.id) ? { id: user.id, first_name: user.first_name } : null;
  } catch {
    return null;
  }
}
