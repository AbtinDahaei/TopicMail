import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './helpers.js';
import { renderBody } from '../src/core/format.js';
import { findWords, summary } from '../src/core/words.js';

const SARA = 'Sara <sara@x.org>';
const screen = (w) => w.telegram.private().at(-1);
const labels = (message) => message.reply_markup.inline_keyboard.flat().map((b) => b.text);
const mark = (text, good, bad = []) => {
  const marks = findWords(text, { good, bad });
  return renderBody([{ text }], 1000, { marks }).html;
};
async function withWords() {
  const w = await world();
  await w.pass(5);
  await w.say('/good remote, visa sponsorship');
  await w.say('/bad unpaid');
  return w;
}
async function arrive(w, mail) {
  w.gmail.add({ from: SARA, ...mail });
  await w.pass(120);
  return w.last('Sara').text;
}

test('words are marked in new mail and counted at the top', async () => {
  const w = await withWords();
  const text = await arrive(w, { subject: 'Remote job', text: 'Fully remote, with Visa\nsponsorship. The trial is UNPAID.' });
  assert.equal(text, '✅ <b>3</b> · ❌ <b>1</b>\n👤 <b>Sara</b>\n<b>✅ <u>Remote</u> job</b>\n\n'
    + 'Fully ✅ <b>remote</b>, with ✅ <b>Visa\nsponsorship</b>. The trial is ❌ <b>UNPAID</b>.');
});

test('mail without any of the words, and mail you sent, looks as before', async () => {
  const w = await withWords();
  assert.match(await arrive(w, { text: 'lunch?' }), /^👤/);
  w.gmail.add({ from: w.gmail.me, to: SARA, text: 'is it remote?', labels: ['SENT'] });
  await w.pass(120);
  assert.match(w.last('Sara').text, /^📤[^✅]*is it remote\?$/);
});

test('a subject that is not shown again is not counted', async () => {
  const w = await withWords();
  await arrive(w, { subject: 'Remote job', text: 'one', thread: 't' });
  assert.match(await arrive(w, { subject: 'Re: Remote job', text: 'two', thread: 't' }), /^👤/);
});

test('words are found whole, in any case and script, and not in addresses', () => {
  assert.equal(mark('Remotely remote-first REMOTE', ['remote']), 'Remotely ✅ <b>remote</b>-first ✅ <b>REMOTE</b>');
  assert.equal(mark('c++ & <c#>', ['C++', 'c#']), '✅ <b>c++</b> &amp; &lt;✅ <b>c#</b>&gt;');
  assert.equal(mark('کار دورکاری است، نیم‌وقت', ['دورکاری', 'نیم']), 'کار ✅ <b>دورکاری</b> است، نیم‌وقت');
  assert.equal(mark('see https://remote.com/remote or hi@remote.com, remote', ['remote']), 'see https://remote.com/remote or hi@remote.com, ✅ <b>remote</b>');
  assert.equal(mark('not remote, remote only', ['remote'], ['not remote', 'remote only']), '❌ <b>not remote</b>, ❌ <b>remote only</b>');
});

test('a phrase that goes on inside a link is one word with one sign', () => {
  const segments = [{ text: 'visa ' }, { text: 'sponsorship here', href: 'https://x.org' }];
  const marks = findWords('visa sponsorship here', { good: ['visa sponsorship'], bad: [] });
  assert.equal(renderBody(segments, 100, { marks }).html, '✅ <b>visa </b><a href="https://x.org"><b>sponsorship</b> here</a>');
  assert.equal(summary(marks), '✅ <b>1</b> · ❌ <b>0</b>');
});

test('a mail full of the words still fits in one message, and all are counted', async () => {
  const w = await withWords();
  const text = await arrive(w, { text: 'remote '.repeat(1000) });
  assert.match(text, /^✅ <b>1000<\/b>/);
  assert.equal(text.match(/✅/g).length, 41);
  assert.match(text, /continues in Gmail/);
});

test('words are added by typing them after opening a list, and removed with a tap', async () => {
  const w = await world();
  await w.pass(5);
  await w.say('/settings');
  await w.press('✅ Good words: none');
  await w.say('Remote,  senior   role،  <b>\nremote');
  assert.deepEqual(labels(screen(w)), ['🗑 Remote', '🗑 senior role', '🗑 <b>', '‹ Back']);
  assert.ok(screen(w).text.includes('✅ <b>&lt;b&gt;</b>'));
  await w.press('🗑 senior role');
  assert.deepEqual(labels(screen(w)), ['🗑 Remote', '🗑 <b>', '‹ Back']);
  await w.press('‹ Back');
  assert.ok(labels(screen(w)).includes('✅ Good words: 2'));
  await w.say('hello');
  assert.match(screen(w).text, /TopicMail works in/, 'typing adds nothing once the list is closed');
  await w.say('/good');
  await w.pass(11 * 60);
  await w.say('hello');
  assert.match(screen(w).text, /TopicMail works in/, 'nor after ten minutes');
});

test('a word is in one list only, and lists have limits', async () => {
  const w = await withWords();
  await w.say('/bad REMOTE');
  await w.say('/good');
  assert.deepEqual(labels(screen(w)), ['🗑 visa sponsorship', '‹ Back']);
  await w.say(`/good ${'x'.repeat(51)}, ${Array.from({ length: 60 }, (_, i) => `word${i}`).join(',')}`);
  assert.equal(labels(screen(w)).length, 51);
  assert.match(screen(w).text, /at most 50 characters[^]*at most 50 words/);
  for (const { callback_data: data } of screen(w).reply_markup.inline_keyboard.flat()) assert.ok(Buffer.byteLength(data) <= 64);
});

test('each person has their own words, and logging out deletes them', async () => {
  const w = await withWords();
  assert.deepEqual(await w.db.exec("SELECT user FROM kv WHERE k = 'words'"), [{ user: 0 }]);
  await w.say('/logout');
  await w.press('Log out and delete');
  assert.deepEqual(await w.db.exec("SELECT user FROM kv WHERE k = 'words'"), []);
});
