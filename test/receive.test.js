import test from 'node:test';
import assert from 'node:assert/strict';
import { world, GROUP } from './helpers.js';
import { TelegramError } from '../src/core/errors.js';

test('every sender gets one topic, named after them, with the address pinned', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara Ahmadi <sara@example.com>', subject: 'Trip', text: 'Can you join?' });
  w.gmail.add({ from: 'Big Shop <no-reply@shop.com>', subject: 'Sale', text: 'Buy', headers: { 'List-Unsubscribe': '<x>' } });
  w.gmail.add({ from: 'sara@example.com', subject: 'Trip', text: 'Hello?' });
  await w.pass(120);
  assert.deepEqual([...w.telegram.topics.values()], ['Sara Ahmadi', 'Big Shop']);
  const [address, first, second] = w.telegram.in('Sara Ahmadi');
  assert.match(address.text, /sara@example\.com/);
  assert.ok(w.telegram.pins.includes(address.message_id));
  assert.match(first.text, /Trip[^]*Can you join\?/);
  assert.match(second.text, /Hello\?/);
  assert.match(first.reply_markup.inline_keyboard[0][0].url, /^https:\/\/mail\.google\.com\//);
});

test('two people with the same name get separate topics', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Bank <a@bank.com>', text: '1' });
  w.gmail.add({ from: 'Bank <b@scam.com>', text: '2' });
  await w.pass(120);
  assert.equal(w.telegram.topics.size, 2);
});

test('the first run shows the last three days, oldest first', async () => {
  const w = await world({ before({ gmail, clock }) {
    gmail.add({ from: 'old@x.org', text: 'ancient', date: clock.now - 3 * 864e5 - 60_000 });
    gmail.add({ from: 'sara@x.org', text: 'zero', date: clock.now - 3 * 864e5 + 60_000 });
    gmail.add({ from: 'sara@x.org', text: 'one', date: clock.now - 2 * 864e5 });
    gmail.add({ from: 'sara@x.org', text: 'two', date: clock.now - 864e5 });
  } });
  await w.pass(120);
  const texts = w.telegram.messages.map((m) => m.text).join('\n');
  assert.doesNotMatch(texts, /ancient/);
  assert.match(texts, /last three days/);
  assert.match(texts, /zero[^]*one[^]*two/);
});

test('a restart does not show mail twice', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', text: 'only once' });
  await w.pass(120);
  await w.restart();
  await w.pass(300);
  assert.equal(w.telegram.messages.filter((m) => /only once/.test(m.text)).length, 1);
});

test('spam and drafts never reach Telegram', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'spam@x.org', text: 'win', labels: ['SPAM'] });
  w.gmail.add({ from: 'abtin@example.com', to: 'sara@x.org', text: 'draft', labels: ['DRAFT'] });
  await w.pass(120);
  assert.equal(w.telegram.topics.size, 0);
});

test('mail is caught up by date when Gmail has dropped its history', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', text: 'missed me' });
  w.gmail.oldestHistory = 1000;
  w.gmail.historyId = 1000;
  await w.pass(120);
  assert.equal(w.telegram.messages.filter((m) => /missed me/.test(m.text)).length, 1);
});

test('a burst of mail stays under 20 Telegram messages a minute and all arrives', async () => {
  const w = await world();
  await w.pass(5);
  const stamps = [];
  const post = w.telegram.post.bind(w.telegram);
  w.telegram.post = (...args) => { stamps.push(w.clock.now); return post(...args); };
  for (let i = 0; i < 40; i++) w.gmail.add({ from: `p${i}@x.org`, text: `mail ${i}` });
  await w.pass(900);
  assert.equal(w.telegram.topics.size, 40);
  for (const start of stamps) assert.ok(stamps.filter((s) => s >= start && s < start + 60000).length <= 20);
});

test('when Telegram says slow down, the mail waits and then arrives once', async () => {
  const w = await world();
  await w.pass(5);
  w.telegram.failNext = { method: 'createForumTopic', error: new TelegramError(429, 'Too Many Requests', 30) };
  w.gmail.add({ from: 'sara@x.org', text: 'patience' });
  await w.pass(70);
  await w.pass(120);
  assert.equal(w.telegram.messages.filter((m) => /patience/.test(m.text)).length, 1);
});

test('a topic deleted by hand is made again', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', text: 'one' });
  await w.pass(120);
  w.telegram.topics.clear();
  w.gmail.add({ from: 'sara@x.org', text: 'two' });
  await w.pass(180);
  assert.equal(w.telegram.topics.size, 1);
  assert.match(w.last('sara@x.org').text, /two/);
});

test('long mail is shortened to fit Telegram', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', text: 'word '.repeat(3000) });
  await w.pass(120);
  assert.match(w.last('sara@x.org').text, /continues in Gmail/);
});

test('other recipients are listed', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', to: 'abtin@example.com, Bob <bob@x.org>', cc: 'eve@x.org', text: 'team' });
  await w.pass(120);
  assert.match(w.last('sara@x.org').text, /Also to: Bob, eve@x\.org/);
});

test('attachments arrive as photos and files, and big ones are only named', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', text: 'files', files: [
    { name: 'a.jpg', type: 'image/jpeg', bytes: Buffer.alloc(30000, 1) },
    { name: 'b.pdf', type: 'application/pdf', bytes: Buffer.from('pdf') },
    { name: 'movie.mp4', type: 'video/mp4', size: 20 * 1024 * 1024, bytes: Buffer.from('x') },
  ] });
  await w.pass(120);
  const posts = w.telegram.in('sara@x.org');
  assert.match(posts.find((m) => /files/.test(m.text)).text, /movie\.mp4/);
  assert.deepEqual(posts.filter((m) => m.file).map((m) => [m.method, m.file.name, m.file.bytes.length]), [['sendPhoto', 'a.jpg', 30000], ['sendDocument', 'b.pdf', 3]]);
});

test('mail sent from the Gmail app shows in the recipient\'s topic', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'hi' });
  w.gmail.add({ from: 'Abtin D <abtin@example.com>', to: 'sara@x.org', text: 'from my phone', labels: ['SENT'] });
  await w.pass(120);
  assert.match(w.last('Sara').text, /^📤 <b>Abtin D<\/b>\n[^]*from my phone/);
  assert.equal(w.telegram.topics.size, 1);
});

test('an answer to a special reply address stays in the topic of the conversation', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'GitHub <n@github.com>', text: 'issue', thread: 'T' });
  w.gmail.add({ from: 'abtin@example.com', to: 'reply+123@reply.github.com', text: 'done', labels: ['SENT'], thread: 'T' });
  await w.pass(120);
  assert.deepEqual([...w.telegram.topics.values()], ['GitHub']);
});

const newsletter = (links, length) => Array.from({ length: links }, (_, i) => `<p>Story ${i} <a href="https://click.x.org/${i}/${'a'.repeat(length)}">Read it</a></p>`).join('');

test('a newsletter with many long links still arrives', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'news@x.org', html: newsletter(60, 1400) });
  await w.pass(120);
  const { text } = w.last('news@x.org');
  assert.match(text, /Story 0 <a href="https:\/\/click\.x\.org\/0\/[^]*Story 59[^]*links are left out/);
  assert.equal(w.telegram.general().filter((m) => /couldn't/.test(m.text)).length, 0);
});

test('a mail that Telegram refuses is shown in a simpler form', async () => {
  for (const [refused, expected] of [[/<a /, /Story 1[^]*without its links/], [/Story/, /Offer[^]*can't be shown here/]]) {
    const w = await world();
    await w.pass(5);
    const call = w.telegram.call;
    w.telegram.call = function (method, params) {
      if (method === 'sendMessage' && refused.test(params.text)) throw new TelegramError(400, 'Bad Request: something about this text');
      return call.call(this, method, params);
    };
    await w.restart();
    w.gmail.add({ from: 'news@x.org', subject: 'Offer', html: newsletter(3, 10) });
    await w.pass(60);
    assert.match(w.last('news@x.org').text, expected);
    assert.ok(w.last('news@x.org').reply_markup.inline_keyboard[0][0].url);
  }
});

test('mail that an earlier version could not show is fetched once more', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', text: 'lost' });
  w.gmail.add({ from: 'sara@x.org', text: 'fine' });
  await w.pass(120);
  await w.db.exec("DELETE FROM mails WHERE id = 'm1'");
  await w.pass(300);
  const count = () => w.telegram.messages.filter((m) => /lost/.test(m.text)).length;
  assert.equal(count(), 1);
  await w.db.exec("DELETE FROM kv WHERE k = 'rechecked'");
  await w.pass(300);
  assert.equal(count(), 2);
  assert.equal(w.telegram.messages.filter((m) => /fine/.test(m.text)).length, 1);
});

test('every mail starts with the name of who wrote it', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara <b> <sara@x.org>', text: 'named' });
  w.gmail.add({ from: 'bob@x.org', text: 'nameless' });
  w.gmail.add({ from: 'abtin@example.com', to: 'bob@x.org', text: 'mine', labels: ['SENT'] });
  await w.pass(120);
  assert.match(w.telegram.messages.find((m) => /named/.test(m.text)).text, /^👤 <b>Sara &lt;b&gt;<\/b>\n/);
  assert.match(w.telegram.messages.find((m) => /nameless/.test(m.text)).text, /^👤 <b>bob@x\.org<\/b>\n/);
  assert.match(w.telegram.messages.find((m) => /mine/.test(m.text)).text, /^📤 <b>You<\/b>\n/);
});

const answers = (id) => ({ 'In-Reply-To': `<${id}@mail>`, References: `<${id}@mail>` });
const target = (w, text) => {
  const { reply_parameters: reply } = w.telegram.messages.find((m) => text.test(m.text));
  return reply && w.telegram.messages.find((m) => m.message_id === reply.message_id)?.text;
};

test('an answer is posted as a Telegram reply to the email it answers, in both directions', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'first', thread: 'T' }); // m1
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'other matter', thread: 'U' });
  w.gmail.add({ from: 'Abtin <abtin@example.com>', to: 'sara@x.org', text: 'my answer', thread: 'T', labels: ['SENT'], headers: answers('m1') }); // m3
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'third', thread: 'T', headers: answers('m3') });
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'fourth', thread: 'T', headers: answers('unknown') });
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'no answer', thread: 'T' });
  await w.pass(200);
  assert.equal(target(w, /first/), undefined);
  assert.equal(target(w, /other matter/), undefined);
  assert.match(target(w, /my answer/), /first/);
  assert.match(target(w, /third/), /my answer/);
  assert.match(target(w, /fourth/), /third/);
  assert.equal(target(w, /no answer/), undefined);
});

test('an answer that belongs to a mail in another topic is posted without the link', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'question', thread: 'T' });
  w.gmail.add({ from: 'Bob <bob@x.org>', text: 'my view', thread: 'T', headers: answers('m1') });
  await w.pass(120);
  assert.match(w.last('Bob').text, /my view/);
  assert.equal(target(w, /my view/), undefined);
});

test('a database from an earlier version gets the new column, and its messages can be answered', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'old one', thread: 'T' });
  await w.pass(120);
  await w.db.exec('CREATE TABLE before (tg_id INTEGER PRIMARY KEY, mail TEXT NOT NULL)');
  await w.db.exec('INSERT INTO before SELECT tg_id, mail FROM shown');
  await w.db.exec('DROP TABLE shown');
  await w.db.exec('ALTER TABLE before RENAME TO shown');
  await w.restart();
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'new one', thread: 'T', headers: answers('m1') });
  await w.pass(120);
  assert.match(target(w, /new one/), /old one/);
});

test('one unreadable mail does not block the next ones', async () => {
  const w = await world();
  await w.pass(5);
  const bad = w.gmail.add({ from: 'bad@x.org', text: 'x' });
  w.gmail.add({ from: 'sara@x.org', text: 'fine' });
  bad.payload = null;
  await w.pass(900);
  assert.match(w.last('sara@x.org').text, /fine/);
  assert.match(w.telegram.general().at(-1).text, /couldn't be shown[^]*TypeError/);
});

test('an ended Google login is reported once and again when it works', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.tokenOk = false;
  await w.db.exec("DELETE FROM kv WHERE k = 'token'");
  await w.pass(3600);
  const notes = () => w.telegram.general().filter((m) => /npm run login/.test(m.text));
  assert.equal(notes().length, 1);
  assert.equal(notes()[0].chat_id, GROUP);
  w.gmail.tokenOk = true;
  await w.pass(1300);
  assert.match(w.telegram.general().at(-1).text, /connected again/);
});

test('the bot introduces itself once', async () => {
  const w = await world();
  await w.pass(300);
  await w.restart();
  await w.pass(300);
  assert.equal(w.telegram.messages.length, 1);
  assert.match(w.telegram.general()[0].text, /abtin@example\.com/);
});

test('waiting mail does not cause a flood of login attempts when the Google login has ended', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', text: 'later' });
  await w.db.exec("INSERT INTO inbox (user, kind, mail) VALUES (0, 'mail', 'm1')");
  await w.db.exec("DELETE FROM kv WHERE k = 'token'");
  w.gmail.tokenOk = false;
  let logins = 0;
  const http = w.gmail.http;
  w.gmail.http = (url, init) => { if (/oauth2/.test(url)) logins++; return http(url, init); };
  await w.restart();
  await w.pass(3600);
  assert.ok(logins <= 70, `${logins} attempts in an hour`);
  w.gmail.tokenOk = true;
  await w.pass(1300);
  assert.match(w.last('sara@x.org').text, /later/);
});
