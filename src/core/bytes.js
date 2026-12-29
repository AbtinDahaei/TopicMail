// Written without atob, btoa or Buffer, which Telegram's serverless hosting lacks.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const encoder = new TextEncoder();

const DECODE = new Uint8Array(128).fill(255);
[...`${ALPHABET}+/`].forEach((char, i) => { DECODE[char.charCodeAt(0)] = i; });
DECODE['-'.charCodeAt(0)] = 62;
DECODE['_'.charCodeAt(0)] = 63;

const codes = (alphabet) => Uint8Array.from(alphabet, (char) => char.charCodeAt(0));
const STANDARD = codes(`${ALPHABET}+/`);
const URL_SAFE = codes(`${ALPHABET}-_`);

export const utf8 = (text) => encoder.encode(text);

export function toBase64(bytes, urlSafe = false) {
  const table = urlSafe ? URL_SAFE : STANDARD;
  const rest = bytes.length % 3;
  const full = bytes.length - rest;
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
  let o = 0;
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    out[o++] = table[a >> 2];
    out[o++] = table[((a & 3) << 4) | (b >> 4)];
    if (i < full || rest === 2) out[o++] = table[((b & 15) << 2) | (c >> 6)];
    if (i < full) out[o++] = table[c & 63];
  }
  if (!urlSafe) while (o % 4) out[o++] = 61;
  return new TextDecoder().decode(out.subarray(0, o));
}

export function fromBase64(text) {
  const out = new Uint8Array(Math.floor((text.length * 3) / 4) + 3);
  let bits = 0;
  let held = 0;
  let o = 0;
  for (let i = 0; i < text.length; i++) {
    const value = DECODE[text.charCodeAt(i)] ?? 255;
    if (value === 255) continue;
    held = ((held << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (held >> bits) & 255;
    }
  }
  return out.slice(0, o);
}

export function concat(chunks) {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Most mail is UTF-8 by the time Gmail hands it over. The declared charset is the fallback. */
export function decodeText(bytes, charset) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder(charset || 'windows-1252').decode(bytes);
    } catch {
      return new TextDecoder().decode(bytes);
    }
  }
}
