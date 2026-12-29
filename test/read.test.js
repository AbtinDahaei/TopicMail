import test from 'node:test';
import assert from 'node:assert/strict';
import { world, OWNER, GROUP } from './helpers.js';

const posted = (w, text) => w.telegram.messages.find((m) => m.text?.includes(text));
async function withMail(mail = {}) {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'hello', ...mail });
  await w.pass(120);
  return w;
}
const react = (w, message, { from = OWNER, emoji = ['👀'], before = [] } = {}) => w.update({
  message_reaction: {
    chat: { id: GROUP, type: 'supergroup' }, message_id: message.message_id, user: { id: from },
    old_reaction: before.map((e) => ({ type: 'emoji', emoji: e })), new_reaction: emoji.map((e) => ({ type: 'emoji', emoji: e })),
  },
});

test('unread mail rings, mail already read or sent by you is posted silently', async () => {
  const w = await withMail();
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'seen', labels: ['INBOX'], files: [{ name: 'a.pdf', type: 'application/pdf', bytes: Buffer.from('a') }] });
  w.gmail.add({ from: 'abtin@example.com', to: 'sara@x.org', text: 'mine', labels: ['SENT'] });
  await w.pass(200);
  assert.equal(posted(w, 'hello').disable_notification, false);
  assert.equal(posted(w, 'seen').disable_notification, true);
  assert.equal(posted(w, 'mine').disable_notification, true);
  assert.equal(w.telegram.messages.find((m) => m.file).disable_notification, true);
});

test('reacting to an email marks it read in Gmail, and nothing else is changed', async () => {
  const w = await withMail();
  await react(w, posted(w, 'hello'));
  assert.deepEqual(w.gmail.modified, [{ id: 'm1', removeLabelIds: ['UNREAD'] }]);
});

test('taking a reaction away, a stranger or a message that shows no email changes nothing', async () => {
  const w = await withMail();
  const message = posted(w, 'hello');
  await react(w, message, { emoji: [], before: ['👀'] });
  await react(w, message, { from: 7 });
  await react(w, w.telegram.in('Sara')[0]);
  assert.deepEqual(w.gmail.modified, []);
});

test('/settings can turn marking as read off', async () => {
  const w = await withMail();
  await w.say('/settings');
  await w.press('👀 Mark as read: on reaction');
  await w.press('Off');
  await react(w, posted(w, 'hello'));
  assert.deepEqual(w.gmail.modified, []);
  await w.press('On reaction');
  await react(w, posted(w, 'hello'));
  assert.equal(w.gmail.modified.length, 1);
});

test('without the permission the owner is told once how to give it', async () => {
  const w = await withMail();
  w.gmail.modifyStatus = 403;
  await react(w, posted(w, 'hello'));
  await react(w, posted(w, 'hello'));
  assert.equal(w.telegram.private().filter((m) => /npm run login/.test(m.text)).length, 1);
});

test('an existing bot asks Telegram for reactions after the update, and keeps its address and secret', async () => {
  const w = await withMail();
  assert.equal(w.telegram.webhook.url, 'https://bot.example/telegram');
  assert.equal(w.telegram.webhook.secret_token, 'hook-secret');
  assert.equal(w.telegram.webhook.max_connections, 1);
  assert.ok(w.telegram.webhook.allowed_updates.includes('message_reaction'));
  await w.pass(600);
  assert.equal(w.telegram.calls.filter((c) => c.method === 'setWebhook').length, 1);
});
