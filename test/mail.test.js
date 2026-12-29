import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAddresses, buildMime, parseMail } from '../src/core/mime.js';
import { htmlToSegments } from '../src/core/html.js';
import { renderBody, stripQuoted } from '../src/core/format.js';
import { toBase64, fromBase64 } from '../src/core/bytes.js';

const plain = (html) => htmlToSegments(html).map((s) => s.text).join('');
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');

test('base64 round-trips bytes and accepts the URL alphabet', () => {
  const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) % 256);
  for (const length of [0, 1, 2, 3, 1000]) {
    const part = bytes.slice(0, length);
    assert.equal(toBase64(part), Buffer.from(part).toString('base64'));
    assert.equal(toBase64(part, true), Buffer.from(part).toString('base64url'));
    assert.deepEqual(fromBase64(Buffer.from(part).toString('base64url')), part);
  }
});

test('address lists keep commas inside quoted names and lower-case the address', () => {
  assert.deepEqual(parseAddresses('"Ahmadi, Sara" <Sara@Example.com>, bob@x.org, =?UTF-8?B?2LPYp9ix2Kc=?= <s@x.org>'), [
    { name: 'Ahmadi, Sara', address: 'sara@example.com' },
    { name: '', address: 'bob@x.org' },
    { name: 'سارا', address: 's@x.org' },
  ]);
});

test('html becomes text with paragraphs, links and no hidden or script content', () => {
  const segments = htmlToSegments('<style>p{}</style><div style="display:none">preview</div><p>Hi&nbsp;Sara &amp; co</p><p>Click <a href="https://x.org/a?b=1&amp;c=2">here</a><br>Bye</p><script>evil()</script>');
  assert.equal(segments.map((s) => s.text).join(''), 'Hi Sara & co\n\nClick here\nBye');
  assert.equal(segments.find((s) => s.href).href, 'https://x.org/a?b=1&c=2');
});

test('quoted history is dropped from html replies but forwarded mail is kept', () => {
  assert.equal(plain('<div>Yes</div><div class="gmail_quote"><div>On Friday Bob wrote:</div><blockquote>Old</blockquote></div>'), 'Yes');
  assert.match(plain('<div>See below</div><div class="gmail_quote">---------- Forwarded message ---------<br>Old news</div>'), /Old news/);
});

test('malformed html does not hang or lose the text after it', () => {
  assert.match(plain('<div><p>One<b>Two</p></section><a href=>Three</a> 1 < 2 & more <'), /One\s*Two[^]*Three 1 < 2 & more/);
});

test('an email made to be slow to read is read quickly', () => {
  const started = performance.now();
  for (const piece of ['<style></style>', '<TITLE>x</Title>', '<a ="x\' >', '< ', '<!-- ']) plain(piece.repeat(200_000));
  const big = Buffer.from(`Hello ${'<style>a{}</style>'.repeat(500_000)}`).toString('base64url');
  const mail = parseMail({ id: 'm', threadId: 't', payload: { headers: [], parts: [{ mimeType: 'text/html', headers: [], body: { data: big } }] } });
  assert.equal(mail.segments[0].text, 'Hello');
  assert.ok(performance.now() - started < 5000);
});

test('quoted history is dropped from plain text but an all-quoted mail is kept', () => {
  assert.equal(stripQuoted('Sure!\n\nOn Fri, 25 Dec 2026 at 10:00, Bob <b@x.org>\nwrote:\n> Lunch?\n> Bob'), 'Sure!');
  assert.equal(stripQuoted('> only\n> quote'), '> only\n> quote');
  assert.equal(stripQuoted('I agree.\n> point one\nThis is my answer'), 'I agree.\n> point one\nThis is my answer');
});

test('rendering escapes html, ignores unsafe links and cuts long text without splitting an emoji', () => {
  const out = renderBody([{ text: 'a <b> & ' }, { text: 'x', href: 'https://x.org/"q"' }, { text: 'bad', href: 'javascript:1' }], 100);
  assert.equal(out.html, 'a &lt;b&gt; &amp; <a href="https://x.org/&quot;q&quot;">x</a>bad');
  const cut = renderBody([{ text: '😀'.repeat(20) }], 11);
  assert.equal(cut.cut, true);
  assert.equal(cut.html, '😀'.repeat(5));
});

test('a mail in an old charset is readable', () => {
  const mail = parseMail({
    id: 'm', threadId: 't', internalDate: '1', labelIds: [],
    payload: { mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: 'text/plain; charset="iso-8859-1"' }, { name: 'From', value: 'a@x.org' }], body: { data: b64([0x63, 0x61, 0x66, 0xe9]) } },
  });
  assert.equal(mail.segments[0].text, 'café');
});

test('outgoing mail encodes non-English subjects and cannot be given extra headers', () => {
  const raw = Buffer.from(buildMime({ to: [{ name: 'سارا', address: 's@x.org' }], cc: [], subject: 'سلام\r\nBcc: spy@x.org', text: 'درود', files: [] })).toString();
  assert.doesNotMatch(raw, /^Bcc:/m);
  assert.match(raw, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(raw, /^To: =\?UTF-8\?B\?.+\?= <s@x\.org>\r$/m);
  assert.ok(raw.split('\r\n').every((line) => line.length <= 998));
  assert.equal(Buffer.from(raw.split('\r\n\r\n')[1], 'base64').toString(), 'درود');
});

const html = (text, subject = 'Re: x') => parseMail({
  id: '1', threadId: '1', payload: { mimeType: 'text/html', headers: [{ name: 'Subject', value: subject }], body: { data: Buffer.from(text).toString('base64url') } },
}).segments.map((s) => s.text).join('');

test('the copy of earlier mail is left out for the usual mail programs, but kept in a forwarded mail', () => {
  const quotes = [
    '<div class="moz-cite-prefix">On Monday Bob wrote:<br></div><blockquote type="cite">old</blockquote>',
    '<div class="yahoo_quoted"><div>On Monday Bob wrote:</div>old</div>',
    '<div class="protonmail_quote">On Monday Bob wrote: old</div>',
    '<div id="mail-editor-reference-message-container"><b>From:</b> Bob<br>old</div>',
    '<div id="divRplyFwdMsg"><b>From:</b> Bob</div><div>old</div>',
  ];
  for (const quote of quotes) {
    assert.equal(html(`<p>new</p>${quote}`), 'new', quote);
    assert.match(html(`<p>new</p>${quote}`, 'Fwd: x'), /new[^]*old/, quote);
  }
});
