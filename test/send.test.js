import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './helpers.js';
import { TelegramError } from '../src/core/errors.js';

async function withSara(mail = {}) {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara <sara@x.org>', subject: 'Trip', text: 'Join us?', thread: 'T', ...mail });
  await w.pass(120);
  return w;
}
const notice = (w) => w.telegram.in('Sara').findLast((m) => m.reply_markup?.inline_keyboard.flat().some((b) => b.callback_data));

test('writing in a topic sends one email reply after 30 seconds, in the same conversation', async () => {
  const w = await withSara();
  const first = await w.write('Sara', 'Yes, I am in.');
  assert.match(notice(w).text, /sara@x\.org[^]*Re: Trip/);
  await w.pass(28);
  const second = await w.write('Sara', 'Should I bring food?');
  await w.pass(28);
  assert.equal(w.gmail.sent.length, 0);
  await w.pass(5);
  assert.equal(w.gmail.sent.length, 1);
  const [mail] = w.gmail.sent;
  assert.equal(mail.threadId, 'T');
  assert.equal(mail.body, 'Yes, I am in.\nShould I bring food?');
  assert.equal(mail.header('Subject'), 'Re: Trip');
  assert.equal(mail.header('In-Reply-To'), '<m1@mail>');
  assert.match(mail.header('References'), /<m1@mail>/);
  assert.equal(notice(w), undefined, "the bot's confirmation is removed");
  assert.equal(w.telegram.in('Sara').filter((m) => /Sent|Sending/.test(m.text)).length, 0);
  assert.deepEqual([first, second].map((m) => w.telegram.reactions.get(m.message_id)), ['👍', '👍']);
  await w.pass(300);
  assert.equal(w.gmail.sent.length, 1);
  assert.equal(w.telegram.in('Sara').filter((m) => /You/.test(m.text)).length, 0, 'the reply is not shown a second time');
});

test('the undo message replies to the email being answered, and the answer to it is linked too', async () => {
  const w = await withSara();
  const mail = w.telegram.in('Sara').find((m) => /Join us/.test(m.text));
  const mine = await w.write('Sara', 'Yes');
  assert.equal(notice(w).reply_parameters.message_id, mail.message_id);
  await w.pass(40);
  w.gmail.add({ from: 'Sara <sara@x.org>', subject: 'Re: Trip', text: 'Great', thread: 'T', headers: { 'In-Reply-To': `<${w.gmail.sent[0].id}@mail>` } });
  await w.pass(120);
  assert.equal(w.last('Sara').reply_parameters.message_id, mine.message_id);
});

test('if the reaction cannot be added, the confirmation stays', async () => {
  const w = await withSara();
  await w.write('Sara', 'Yes');
  w.telegram.failNext = { method: 'setMessageReaction', error: new TelegramError(400, 'Bad Request: REACTION_INVALID') };
  await w.pass(120);
  assert.equal(w.gmail.sent.length, 1);
  assert.match(w.last('Sara').text, /^Sent ✓/);
  assert.deepEqual(await w.db.exec('SELECT * FROM parts'), []);
});

test('if the reaction has to wait, it is added later and the email is not sent again', async () => {
  const w = await withSara();
  const mine = await w.write('Sara', 'Yes');
  w.telegram.failNext = { method: 'setMessageReaction', error: new TelegramError(429, 'Too Many Requests', 5) };
  await w.pass(120);
  assert.equal(w.gmail.sent.length, 1);
  assert.equal(w.telegram.reactions.get(mine.message_id), '👍');
  assert.equal(notice(w), undefined);
  assert.equal(w.telegram.in('Sara').filter((m) => /Sent|Sending/.test(m.text)).length, 0);
});

test('Telegram reply on your own message continues that conversation, to the other person', async () => {
  const w = await withSara();
  const mine = await w.write('Sara', 'Yes');
  await w.pass(120);
  w.gmail.add({ from: 'Sara <sara@x.org>', subject: 'Other thing', text: 'news', thread: 'U' });
  await w.pass(120);
  await w.write('Sara', 'One more thing', { reply_to_message: { message_id: mine.message_id } });
  await w.pass(40);
  const mail = w.gmail.sent[1];
  assert.equal(mail.to.includes('sara@x.org') && !mail.to.includes('abtin@'), true, mail.to);
  assert.equal(mail.threadId, 'T');
  assert.equal(mail.header('Subject'), 'Re: Trip');
  assert.equal(mail.header('In-Reply-To'), `<${w.gmail.sent[0].id}@mail>`);
});

test('the same goes for a message that you sent from Gmail', async () => {
  const w = await withSara();
  w.gmail.add({ from: 'Abtin <abtin@example.com>', to: 'Sara <sara@x.org>', subject: 'Plans', text: 'from my phone', thread: 'V', labels: ['SENT'] });
  await w.pass(120);
  w.gmail.add({ from: 'Sara <sara@x.org>', subject: 'Other thing', text: 'news', thread: 'U' });
  await w.pass(120);
  const own = w.telegram.in('Sara').find((m) => /from my phone/.test(m.text));
  await w.write('Sara', 'and another', { reply_to_message: { message_id: own.message_id } });
  await w.pass(40);
  const [mail] = w.gmail.sent;
  assert.match(mail.to, /^[^,]*sara@x\.org/);
  assert.doesNotMatch(mail.to, /abtin@/);
  assert.equal(mail.threadId, 'V');
  assert.equal(mail.header('Subject'), 'Re: Plans');
});

test('Undo stops the email', async () => {
  const w = await withSara();
  await w.write('Sara', 'Oops');
  await w.tap(notice(w), 'Undo');
  await w.pass(120);
  assert.equal(w.gmail.sent.length, 0);
  assert.match(w.last('Sara').text, /Not sent/);
  assert.deepEqual(await w.db.exec('SELECT * FROM parts'), []);
});

test('Send now sends at once, and tapping twice sends once', async () => {
  const w = await withSara();
  await w.write('Sara', 'Go');
  const message = { ...notice(w) };
  await w.tap(message, 'Send now');
  await w.tap(message, 'Send now');
  assert.equal(w.gmail.sent.length, 1);
});

test('an edit before sending changes the email', async () => {
  const w = await withSara();
  const message = await w.write('Sara', 'Helo');
  await w.update({ edited_message: { ...message, text: 'Hello' } });
  await w.pass(40);
  assert.equal(w.gmail.sent[0].body, 'Hello');
});

test('Telegram\'s reply picks an older email', async () => {
  const w = await withSara();
  const older = w.telegram.in('Sara').find((m) => /Join us/.test(m.text));
  w.gmail.add({ from: 'Sara <sara@x.org>', subject: 'Invoice', text: 'Pay me', thread: 'U' });
  await w.pass(120);
  await w.write('Sara', 'About money');
  await w.write('Sara', 'About the trip', { reply_to_message: { message_id: older.message_id } });
  await w.pass(100);
  assert.deepEqual(w.gmail.sent.map((m) => [m.threadId, m.body]), [['U', 'About money'], ['T', 'About the trip']]);
});

test('Reply all is off by default and adds the other recipients when tapped', async () => {
  const w = await withSara({ to: 'abtin@example.com, bob@x.org', cc: 'eve@x.org' });
  await w.write('Sara', 'one');
  await w.pass(40);
  assert.equal(w.gmail.sent[0].cc, undefined);
  await w.write('Sara', 'two');
  await w.tap(notice(w), 'Reply all');
  assert.match(notice(w).text, /bob@x\.org[^]*eve@x\.org/);
  await w.pass(40);
  assert.equal(w.gmail.sent[1].cc, 'bob@x.org, eve@x.org');
  assert.doesNotMatch(w.gmail.sent[1].cc, /abtin/);
});

test('the Reply-To address is used and shown', async () => {
  const w = await withSara({ replyTo: 'desk@x.org' });
  await w.write('Sara', 'hi');
  assert.match(notice(w).text, /desk@x\.org/);
  await w.pass(40);
  assert.equal(w.gmail.sent[0].to, 'desk@x.org');
});

test('/new starts a fresh conversation and waits for a message', async () => {
  const w = await withSara();
  await w.write('Sara', '/new Summer plans');
  await w.pass(120);
  assert.equal(w.gmail.sent.length, 0);
  await w.write('Sara', 'Any ideas?');
  await w.pass(40);
  const [mail] = w.gmail.sent;
  assert.equal(mail.header('Subject'), 'Summer plans');
  assert.equal(mail.threadId, undefined);
  assert.equal(mail.header('In-Reply-To'), undefined);
  assert.equal(mail.to, '"Sara" <sara@x.org>');
});

test('nobody but the owner can write or tap', async () => {
  const w = await withSara();
  await w.write('Sara', 'intruder', { from: { id: 7 } });
  assert.equal(notice(w), undefined);
  await w.write('Sara', 'mine');
  await w.tap(notice(w), 'Send now', 7);
  assert.equal(w.gmail.sent.length, 0);
  await w.write('Sara', 'elsewhere', { chat: { id: -999, type: 'supergroup' } });
  await w.pass(40);
  assert.equal(w.gmail.sent[0].body, 'mine');
});

test('the bot leaves other groups', async () => {
  const w = await world();
  await w.update({ my_chat_member: { chat: { id: -999, type: 'supergroup' }, from: { id: 7 }, new_chat_member: { status: 'member' } } });
  assert.ok(w.telegram.calls.some((c) => c.method === 'leaveChat' && c.params.chat_id === -999));
});

test('a lost connection while sending never causes a second email', async () => {
  const w = await withSara();
  await w.write('Sara', 'once');
  w.gmail.sendStatus = 'network';
  await w.pass(40);
  w.gmail.sendStatus = 200;
  await w.pass(600);
  assert.equal(w.gmail.sent.length, 0);
  assert.match(notice(w).text, /may have been sent/);
  await w.tap(notice(w), 'Try again');
  assert.equal(w.gmail.sent.length, 1);
});

test('a crash in the middle of sending asks instead of sending again', async () => {
  const w = await withSara();
  await w.write('Sara', 'once');
  await w.db.exec("UPDATE drafts SET state = 'sending'");
  await w.restart();
  await w.pass(120);
  assert.equal(w.gmail.sent.length, 0);
  assert.match(notice(w).text, /may have been sent/);
});

test('a refused email is marked as failed and can be tried again', async () => {
  const w = await withSara();
  await w.write('Sara', 'hello');
  w.gmail.sendStatus = 400;
  await w.pass(40);
  assert.match(notice(w).text, /Not sent/);
  w.gmail.sendStatus = 200;
  await w.tap(notice(w), 'Try again');
  assert.equal(w.gmail.sent.length, 1);
});

test('text written while the bot was offline waits for a yes', async () => {
  const w = await withSara();
  await w.write('Sara', 'old words', { date: Math.floor(w.clock.now / 1000) - 3600 });
  await w.pass(300);
  assert.equal(w.gmail.sent.length, 0);
  await w.tap(notice(w), 'Send now');
  assert.equal(w.gmail.sent[0].body, 'old words');
});

test('the same Telegram update delivered twice counts once', async () => {
  const w = await withSara();
  w.updateId = 500;
  const message = await w.write('Sara', 'hi');
  w.updateId = 500;
  await w.update({ message });
  await w.pass(40);
  assert.equal(w.gmail.sent[0].body, 'hi');
});

test('photos and files are attached, and too big ones are refused', async () => {
  const w = await withSara();
  w.telegram.files.set('P', new Uint8Array([1, 2, 3]));
  await w.write('Sara', null, { caption: 'look', photo: [{ file_id: 'small', file_size: 1 }, { file_id: 'P', file_size: 3 }] });
  await w.write('Sara', null, { document: { file_id: 'D', file_name: 'big.zip', file_size: 11 * 1024 * 1024 } });
  assert.ok(w.telegram.in('Sara').some((m) => /big\.zip[^]*10 MB/.test(m.text)));
  await w.pass(40);
  const [mail] = w.gmail.sent;
  assert.equal(mail.body, 'look');
  assert.match(mail.raw, /Content-Type: image\/jpeg[^]*AQID/);
});

test('a link hidden behind words keeps its address', async () => {
  const w = await withSara();
  await w.write('Sara', 'see this page', { entities: [{ type: 'text_link', offset: 4, length: 4, url: 'https://x.org/' }] });
  await w.pass(40);
  assert.equal(w.gmail.sent[0].body, 'see this (https://x.org/) page');
});

test('things email cannot carry, and text outside a topic, get an explanation', async () => {
  const w = await withSara();
  await w.write('Sara', null, { sticker: {} });
  assert.match(w.last('Sara').text, /can't be sent by email/);
  await w.write('nowhere', 'hello?');
  assert.match(w.telegram.general().at(-1).text, /topic/);
  await w.pass(60);
  assert.equal(w.gmail.sent.length, 0);
});

test('an email is never sent if its undo message could not be shown', async () => {
  const w = await withSara();
  w.telegram.down = true;
  await w.write('Sara', 'careful');
  await w.pass(120);
  assert.equal(w.gmail.sent.length, 0);
  w.telegram.down = false;
  await w.pass(10);
  assert.match(notice(w).text, /sara@x\.org/);
  await w.pass(40);
  assert.equal(w.gmail.sent.length, 1);
});

test('a longer pause applies again when the undo message had to be repaired', async () => {
  const w = await withSara({ cc: 'eve@x.org' });
  await w.write('Sara', 'hi');
  w.telegram.down = true;
  await w.tap(notice(w), 'Reply all');
  await w.pass(60);
  assert.equal(w.gmail.sent.length, 0);
  w.telegram.down = false;
  await w.pass(10);
  assert.match(notice(w).text, /eve@x\.org/);
  assert.equal(w.gmail.sent.length, 0);
  await w.pass(40);
  assert.equal(w.gmail.sent[0].cc, 'eve@x.org');
});

test('sent text is removed from the database', async () => {
  const w = await withSara();
  await w.write('Sara', 'secret words');
  await w.pass(100);
  assert.equal(w.gmail.sent.length, 1);
  for (const table of ['parts', 'drafts', 'mails', 'inbox']) {
    assert.doesNotMatch(JSON.stringify(await w.db.exec(`SELECT * FROM ${table}`)), /secret words/);
  }
});

test('without the permission to send, mail arrives and writing says how to allow it', async () => {
  const w = await world({ before: ({ gmail }) => { gmail.scope = 'https://www.googleapis.com/auth/gmail.readonly'; } });
  await w.pass(5);
  w.gmail.add({ from: 'Sara <sara@x.org>', subject: 'Trip', text: 'Join us?' });
  await w.pass(120);
  assert.ok(w.telegram.in('Sara').some((m) => /Join us/.test(m.text)));
  for (const text of ['Yes', '/new Plans\nHello']) {
    await w.write('Sara', text);
    assert.match(w.last('Sara').text, /only allowed to show your mail[^]*npm run login/);
  }
  await w.pass(120);
  assert.equal(w.gmail.sent.length, 0);
  assert.equal((await w.db.exec('SELECT * FROM drafts')).length, 0);

  // A login that allows it, once the bot has a new token.
  w.gmail.scope += ' https://www.googleapis.com/auth/gmail.send';
  await w.pass(3600);
  await w.write('Sara', 'Yes');
  await w.pass(40);
  assert.equal(w.gmail.sent.length, 1);
});
