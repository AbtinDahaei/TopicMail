import test from 'node:test';
import assert from 'node:assert/strict';
import { world, GROUP } from './helpers.js';
import { VERSION } from '../src/core/changelog.js';

const NEWS = 'News <news@shop.com>';
const lastPrivate = (w) => w.telegram.private().at(-1);
const posted = (w, text) => w.telegram.messages.find((m) => m.text?.includes(text));

async function withMail() {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: NEWS, text: 'first' });
  await w.pass(120);
  return w;
}

test('/settings changes the time to undo, also for a countdown that is running', async () => {
  const w = await withMail();
  await w.write('News', 'hello');
  assert.match(w.last('News').text, /Sending 30 seconds after/);
  await w.say('/settings');
  await w.press('↩️ Time to undo: 30 s');
  await w.press('5 min');
  assert.ok(lastPrivate(w).reply_markup.inline_keyboard.flat().some((b) => b.text === '✅ 5 min'));
  await w.pass(60);
  assert.match(w.last('News').text, /Sending 5 minutes after/);
  assert.equal(w.gmail.sent.length, 0);
  await w.pass(300);
  assert.equal(w.gmail.sent.length, 1);
  await w.write('News', '/help');
  assert.match(w.last('News').text, /sent after 5 minutes/);
});

test('/settings changes how often mail is looked for', async () => {
  const w = await withMail();
  await w.say('/settings');
  await w.press('🔄 Look for mail: every minute');
  await w.press('Every 15 minutes');
  await w.pass(60);
  w.gmail.add({ from: NEWS, text: 'later' });
  await w.pass(600);
  assert.equal(posted(w, 'later'), undefined);
  await w.pass(400);
  assert.ok(posted(w, 'later'));
});

test('Promotions and Social are shown until the owner says otherwise', async () => {
  const w = await withMail();
  const add = (text, label) => w.gmail.add({ from: `${text} <${text}@x.org>`, text, labels: ['INBOX', label] });
  add('sale1', 'CATEGORY_PROMOTIONS');
  await w.pass(120);
  assert.ok(posted(w, 'sale1'));
  await w.say('/settings');
  await w.press('🏷 Promotions: shown');
  await w.press("Don't show");
  add('sale2', 'CATEGORY_PROMOTIONS');
  add('likes', 'CATEGORY_SOCIAL');
  add('receipt', 'CATEGORY_UPDATES');
  await w.pass(120);
  assert.deepEqual([...w.telegram.topics.values()], ['News', 'sale1', 'receipt']);
  assert.equal((await w.db.exec('SELECT * FROM senders')).length, 3);
});

const labels = (message) => message.reply_markup.inline_keyboard.map((row) => row.map((b) => b.text));

test('/settings is one short message that opens a screen for each setting and goes back', async () => {
  const w = await withMail();
  await w.say('/settings');
  const menu = lastPrivate(w);
  const sent = w.telegram.private().length;
  assert.equal(menu.text, '⚙️ <b>Settings</b>\nTap one to change it.');
  assert.deepEqual(labels(menu), [['↩️ Time to undo: 30 s'], ['🔄 Look for mail: every minute'], ['🏷 Promotions: shown'], ['👀 Mark as read: on reaction'], ['✅ Good words: none'], ['❌ Bad words: none']]);

  await w.press('↩️ Time to undo: 30 s');
  assert.match(menu.text, /^↩️ <b>Time to undo<\/b>\nHow long/);
  assert.deepEqual(labels(menu), [['10 s', '✅ 30 s'], ['1 min', '5 min'], ['‹ Back']]);
  await w.press('1 min');
  assert.deepEqual(labels(menu)[1], ['✅ 1 min', '5 min']);
  await w.press('‹ Back');
  assert.deepEqual(labels(menu)[0], ['↩️ Time to undo: 1 min']);

  await w.press('👀 Mark as read: on reaction');
  assert.match(menu.text, /Telegram does not tell bots/);
  assert.deepEqual(labels(menu), [['✅ On reaction', 'Off'], ['‹ Back']]);
  assert.equal(w.telegram.private().length, sent, 'every screen is the same message');
});

test('mail can be looked for every 1, 5, 15 or 30 minutes', async () => {
  const w = await withMail();
  await w.say('/settings');
  await w.press('🔄 Look for mail: every minute');
  assert.deepEqual(labels(lastPrivate(w)).slice(0, -1).flat(), ['✅ Every minute', 'Every 5 minutes', 'Every 15 minutes', 'Every 30 minutes']);
});

test('a stranger cannot change the settings, and an unknown button does nothing', async () => {
  const w = await withMail();
  await w.say('/settings');
  const message = { message_id: lastPrivate(w).message_id, chat: { id: 7, type: 'private' } };
  await w.update({ callback_query: { id: 'q', from: { id: 7 }, data: 'set:undo:0', message } });
  for (const data of ['set:undo:99', 'set:constructor:0', 'set:open:constructor', 'set:']) await w.update({ callback_query: { id: 'q', from: { id: 42 }, data, message } });
  assert.deepEqual(await w.db.exec("SELECT * FROM kv WHERE k = 'settings'"), []);
});

test('/status shows the account, the group, the last look and the version', async () => {
  const w = await withMail();
  await w.say('/status');
  const { text } = lastPrivate(w);
  assert.match(text, /is working[^]*abtin@example\.com[^]*My mail[^]*less than a minute ago \(every minute\)/);
  assert.ok(text.includes(`Version: ${VERSION}`));
});

test('/status says when the login has ended, or when there is no group', async () => {
  const w = await withMail();
  w.clock.now += 2 * 3_600_000;
  w.gmail.tokenOk = false;
  await w.pass(60);
  await w.say('/status');
  assert.match(lastPrivate(w).text, /login has ended[^]*2 hours ago/);
  w.telegram.chats.delete(GROUP);
  await w.member(GROUP, { status: 'left' });
  await w.say('/status');
  assert.match(lastPrivate(w).text, /Paused[^]*\/connect/);
});

test('commands of the private chat are never emailed from a topic', async () => {
  const w = await withMail();
  for (const command of ['connect', 'settings', 'good', 'bad', 'status', 'logout']) {
    await w.write('News', `/${command}`);
    assert.match(w.last('News').text, new RegExp(`/${command} in your private chat`));
  }
  await w.pass(120);
  assert.equal(w.gmail.sent.length, 0);
});
