import { concat, decodeText, fromBase64, toBase64, utf8 } from './bytes.js';
import { htmlToSegments } from './html.js';
import { stripQuoted } from './format.js';

export function decodeWords(value) {
  return value
    .replace(/(=\?[^?]+\?[bq]\?[^?]*\?=)\s+(?==\?)/gi, '$1')
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (whole, charset, kind, data) => {
      const bytes = kind.toLowerCase() === 'b'
        ? fromBase64(data)
        : Uint8Array.from(data.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), (char) => char.charCodeAt(0));
      return decodeText(bytes, charset.split('*')[0]);
    });
}

export function parseAddresses(value = '') {
  const parts = [];
  let part = '';
  let quoted = false;
  let angle = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === '\\' && quoted) {
      part += value[++i] ?? '';
      continue;
    }
    if (char === '"') quoted = !quoted;
    else if (char === '<' && !quoted) angle = true;
    else if (char === '>' && !quoted) angle = false;
    if ((char === ',' || char === ';') && !quoted && !angle) {
      parts.push(part);
      part = '';
    } else if (char !== '"') part += char;
  }
  parts.push(part);
  return parts.flatMap((text) => {
    const match = /^(.*)<([^<>]*)>[^<>]*$/s.exec(text);
    // "Team: a@x.org" and "undisclosed-recipients:" are group syntax.
    const address = (match ? match[2] : text.replace(/^.*:/s, '')).trim().toLowerCase();
    if (!/^[^\s@<>]+@[^\s@<>]+$/.test(address)) return [];
    return [{ name: match ? decodeWords(match[1]).replace(/\s+/g, ' ').trim() : '', address }];
  });
}

/** More text than any real email has. What is beyond it is not read, so that one email can't keep the bot busy. */
const MAX_TEXT = 1_000_000;

const headerOf = (part, name) => part.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? '';

function leaves(part) {
  return part.parts?.length ? part.parts.flatMap(leaves) : [part];
}

/** The facts needed to show a mail and to answer it later. Contains no message text. */
export function parseMeta(message) {
  const { payload } = message;
  const header = (name) => headerOf(payload, name);
  return {
    id: message.id,
    thread: message.threadId,
    date: Number(message.internalDate) || 0,
    outgoing: (message.labelIds ?? []).includes('SENT'),
    unread: (message.labelIds ?? []).includes('UNREAD'),
    subject: decodeWords(header('subject')).replace(/\s+/g, ' ').trim(),
    messageId: header('message-id').trim(),
    inReplyTo: header('in-reply-to').trim(),
    references: header('references').replace(/\s+/g, ' ').trim(),
    from: parseAddresses(header('from'))[0] ?? { name: '', address: 'unknown@sender.invalid' },
    replyTo: parseAddresses(header('reply-to')),
    to: parseAddresses(header('to')),
    cc: parseAddresses(header('cc')),
    bcc: parseAddresses(header('bcc')),
  };
}

export function parseMail(message) {
  const all = leaves(message.payload);
  const isFile = (part) => Boolean(part.filename) || /^attachment/i.test(headerOf(part, 'content-disposition'));
  const text = (type) => all
    .filter((part) => part.mimeType === type && !isFile(part) && part.body?.data)
    .map((part) => decodeText(fromBase64(part.body.data), /charset="?([^";\s]+)/i.exec(headerOf(part, 'content-type'))?.[1]));

  // In a forwarded mail, the older text is the point.
  const forwarded = /^\s*(fwd?|wg|tr|rv|enc)\s*:/i.test(decodeWords(headerOf(message.payload, 'subject')));
  let segments = htmlToSegments(text('text/html').join('<br>').slice(0, MAX_TEXT), { keepQuotes: forwarded });
  if (!segments.length) {
    const whole = text('text/plain').join('\n\n').slice(0, MAX_TEXT);
    const plain = (forwarded ? whole.replace(/\r\n?/g, '\n').trim() : stripQuoted(whole)).replace(/\n{3,}/g, '\n\n');
    segments = plain ? [{ text: plain }] : [];
  }
  const files = all.filter((part) => isFile(part) && part.body?.attachmentId).map((part) => ({
    id: part.body.attachmentId,
    name: decodeWords(part.filename || 'file'),
    type: part.mimeType || 'application/octet-stream',
    size: part.body.size ?? 0,
    inline: /^inline/i.test(headerOf(part, 'content-disposition')),
  }));
  return { ...parseMeta(message), segments, files };
}

const oneLine = (text) => text.replace(/[\r\n\t\0]+/g, ' ').trim();

/** RFC 2047: words of at most 75 characters, never splitting a character. */
function encodeWords(text) {
  const clean = oneLine(text);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  const words = [];
  let word = '';
  for (const char of clean) {
    if (utf8(word + char).length > 42) {
      words.push(word);
      word = '';
    }
    word += char;
  }
  words.push(word);
  return words.map((w) => `=?UTF-8?B?${toBase64(utf8(w))}?=`).join('\r\n ');
}

/** Folds long plain headers at spaces, as mail servers limit line length. */
function fold(value) {
  if (value.length < 900) return value;
  return value.split(' ').join('\r\n ');
}

function formatAddress({ name, address }) {
  const clean = oneLine(name ?? '');
  if (!clean) return address;
  const shown = /^[\x20-\x7e]*$/.test(clean) ? `"${clean.replace(/["\\]/g, '\\$&')}"` : encodeWords(clean);
  return `${shown} <${address}>`;
}

function lines76(base64) {
  return base64.replace(/.{76}(?=.)/g, '$&\r\n');
}

const encodeName = (name) => encodeURIComponent(oneLine(name)).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);

export function buildMime({ to, cc, subject, inReplyTo, references, text, files }) {
  const headers = [
    `To: ${fold(to.map(formatAddress).join(', '))}`,
    ...(cc.length ? [`Cc: ${fold(cc.map(formatAddress).join(', '))}`] : []),
    `Subject: ${fold(encodeWords(subject))}`,
    ...(inReplyTo ? [`In-Reply-To: ${oneLine(inReplyTo)}`] : []),
    ...(references ? [`References: ${fold(oneLine(references))}`] : []),
    'MIME-Version: 1.0',
  ];
  const body = `Content-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines76(toBase64(utf8(text)))}`;
  if (!files.length) return utf8(`${headers.join('\r\n')}\r\n${body}\r\n`);

  // Base64 never contains "=_", so this cannot appear inside a part.
  const boundary = '=_topicmail_part';
  const chunks = [utf8(`${headers.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n--${boundary}\r\n${body}\r\n`)];
  for (const file of files) {
    const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type : 'application/octet-stream';
    chunks.push(utf8(`--${boundary}\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename*=UTF-8''${encodeName(file.name)}\r\n\r\n`));
    chunks.push(utf8(lines76(toBase64(file.bytes))), utf8('\r\n'));
  }
  chunks.push(utf8(`--${boundary}--\r\n`));
  return concat(chunks);
}
