import test from 'node:test';
import assert from 'node:assert/strict';
import { world, OWNER } from './helpers.js';
import { SCOPES } from '../scripts/google-login.mjs';

async function withSara() {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara <sara@x.org>', to: 'abtin@example.com', cc: 'Carl <carl@x.org>', subject: 'Secret plan', text: 'Join us?', thread: 'T' });
  await w.pass(120);
  return w;
}
const dump = async (w) => {
  const tables = await w.db.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  const all = {};
  for (const { name } of tables) all[name] = await w.db.exec(`SELECT * FROM ${name}`);
  return all;
};
const notice = (w) => w.telegram.in('Sara').findLast((m) => m.reply_markup?.inline_keyboard.flat().some((b) => b.callback_data));

test('Google is asked for reading, sending, marking mail and reading contacts', () => {
  assert.deepEqual(SCOPES.map((s) => s.split('/').at(-1)), ['gmail.readonly', 'gmail.send', 'gmail.modify', 'contacts.readonly']);
});

test('no subject and no other recipient of a received email is kept', async () => {
  const w = await withSara();
  const kept = JSON.stringify(await dump(w));
  assert.doesNotMatch(kept, /Secret plan|carl@x\.org|Join us/);
});

test('a reply still has the subject, the recipients and the thread, and nothing of it stays afterwards', async () => {
  const w = await withSara();
  await w.write('Sara', 'Yes, I will.');
  assert.match(notice(w).text, /sara@x\.org[^]*Re: Secret plan/);
  await w.tap(notice(w), 'Reply all');
  await w.pass(40);
  const [mail] = w.gmail.sent;
  assert.equal(mail.header('Subject'), 'Re: Secret plan');
  assert.equal(mail.header('In-Reply-To'), '<m1@mail>');
  assert.match(mail.header('Cc'), /carl@x\.org/);
  await w.pass(120);
  assert.doesNotMatch(JSON.stringify(await dump(w)), /Secret plan|carl@x\.org|Yes, I will/);
});

test('a reply to an email that was deleted in Gmail still goes to its sender', async () => {
  const w = await withSara();
  w.gmail.mails.length = 0;
  await w.write('Sara', 'Still there?');
  await w.pass(40);
  assert.match(w.gmail.sent[0].to, /sara@x\.org/);
});

test('if Gmail cannot be reached when you write, the bot says that nothing was queued', async () => {
  const w = await withSara();
  w.clock.now += 3_600_000; // the access token has run out
  w.gmail.tokenOk = false;
  await w.write('Sara', 'Hello?');
  assert.match(w.last('Sara').text, /not queued/);
  assert.deepEqual(await w.db.exec('SELECT * FROM drafts'), []);
});

test('headers stored by an earlier version are cut down at the start', async () => {
  const w = await withSara();
  await w.db.exec('UPDATE mails SET meta = ?', [JSON.stringify({
    id: 'm1', thread: 'T', outgoing: false, subject: 'Secret plan', messageId: '<m1@mail>', from: { name: 'Sara', address: 'sara@x.org' },
    to: [{ name: '', address: 'abtin@example.com' }], cc: [{ name: 'Carl', address: 'carl@x.org' }], replyTo: [], bcc: [],
  })]);
  await w.restart();
  const [{ meta }] = await w.db.exec('SELECT meta FROM mails');
  assert.deepEqual(JSON.parse(meta), { messageId: '<m1@mail>', outgoing: false, people: [{ name: 'Sara', address: 'sara@x.org' }] });
});

test('/logout asks first, then revokes the Google login and deletes the data', async () => {
  const w = await withSara();
  await w.say('/logout');
  assert.equal(w.gmail.revoked.length, 0);
  await w.press('Log out and delete');
  assert.deepEqual(w.gmail.revoked, ['r']);
  const { updates, kv, ...rest } = await dump(w);
  assert.ok(Object.values(rest).every((rows) => rows.length === 0), JSON.stringify(rest));
  assert.deepEqual(kv.map((row) => row.k), ['used_code']);
  assert.match(w.telegram.private().at(-1).text, /Logged out[^]*npm run setup/);
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'after' });
  const posts = w.telegram.messages.length;
  await w.pass(3600);
  assert.equal(w.telegram.messages.length, posts);
});

test('/logout can be cancelled, and an old button no longer logs out', async () => {
  const w = await withSara();
  await w.say('/logout');
  await w.press('Stay connected');
  assert.equal(w.gmail.revoked.length, 0);
  await w.say('/logout');
  w.clock.now += 3_600_000;
  await w.press('Log out and delete');
  assert.equal(w.gmail.revoked.length, 0);
  assert.equal((await w.db.exec('SELECT * FROM senders')).length, 1);
});

test('if Google cannot be reached, /logout deletes nothing and says so', async () => {
  const w = await withSara();
  w.gmail.revokeStatus = 503;
  await w.say('/logout');
  await w.press('Log out and delete');
  assert.equal((await w.db.exec('SELECT * FROM senders')).length, 1);
  assert.match(w.telegram.private().at(-1).text, /Nothing was deleted/);
});

test('a login that Google already ended can still be logged out', async () => {
  const w = await withSara();
  w.gmail.revokeStatus = 400;
  await w.say('/logout');
  await w.press('Log out and delete');
  assert.deepEqual(await w.db.exec('SELECT * FROM senders'), []);
});

test('a stranger cannot log the owner out, and /logout in the group points to the private chat', async () => {
  const w = await withSara();
  await w.update({ message: { message_id: 9, date: 1, from: { id: OWNER + 1 }, chat: { id: OWNER + 1, type: 'private' }, text: '/logout' } });
  await w.write('Sara', '/logout');
  assert.match(w.last('Sara').text, /private chat/);
  assert.equal(w.gmail.revoked.length, 0);
});
