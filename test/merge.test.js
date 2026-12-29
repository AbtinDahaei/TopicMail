import test from 'node:test';
import assert from 'node:assert/strict';
import { world, GROUP } from './helpers.js';
import { automaticDomain, unitOf } from '../src/core/senders.js';

const A = 'no-reply-ls8_zivtj7hvay6swjzjxa@mail.anthropic.com';
const B = 'no-reply-ovmpw4fc-rxwsbeatbdcvg@mail.anthropic.com';

const topics = (w) => [...w.telegram.topics.values()];
const inbox = (w) => w.db.exec('SELECT * FROM inbox');
const sender = async (w, address) => (await w.db.exec('SELECT * FROM senders WHERE address = ?', [address]))[0];
const texts = (w, name) => w.telegram.in(name).map((m) => m.text).join('\n---\n');

/** Two senders as the version before merging left them: each with a topic of its own. */
async function separate(first, second) {
  const w = await world();
  await w.pass(5);
  for (const mail of [first, second].flat()) w.gmail.add(mail);
  await w.pass(400);
  return w;
}
const splitAutomatic = async (w) => { await w.db.exec('DELETE FROM aliases'); };

test('automatic addresses are recognised, and people are not', () => {
  for (const address of [A, B, 'billing@mail.anthropic.com', 'notifications@mail.anthropic.com', 'jobs-noreply@mail.anthropic.com',
    'do-not-reply@mail.anthropic.com', 'donotreply@mail.anthropic.com', 'bounces+12345-ab@mail.anthropic.com', 'no.reply@mail.anthropic.com']) {
    assert.equal(automaticDomain(address), '@mail.anthropic.com', address);
  }
  for (const address of ['anna@company.com', 'ben.smith@company.com', 'reply+ab12cd34@market.com', 'ab12cd34ef56@sale.market.org', 'payments.anna@company.com',
    'support@company.com', 'newsom@company.com', 'billing@gmail.com', 'alertson@company.com']) {
    assert.equal(automaticDomain(address), null, address);
  }
  assert.equal(unitOf(A), 'no-reply@mail.anthropic.com');
  assert.equal(unitOf(A), unitOf(B));
  assert.equal(unitOf('Anna.2@company.com'), 'Anna.2@company.com');
});

test('all automatic senders on one domain share a topic, and people there keep their own', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: `Anthropic <${A}>`, text: 'one' });
  w.gmail.add({ from: `Anthropic <${B}>`, text: 'two' });
  w.gmail.add({ from: 'Anthropic Billing <billing@mail.anthropic.com>', text: 'three' });
  w.gmail.add({ from: 'Anna <anna@mail.anthropic.com>', text: 'four' });
  w.gmail.add({ from: 'Other <no-reply@other.com>', text: 'five' });
  await w.pass(200);
  assert.deepEqual(topics(w), ['Anthropic', 'Anna', 'Other']);
  assert.match(texts(w, 'Anthropic'), /one[^]*two[^]*👤 <b>Anthropic Billing<\/b>\n[^]*three/);
});

test('an answer goes to the address of the email being answered', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Shop <no-reply@shop.com>', text: 'order' });
  w.gmail.add({ from: 'Shop <billing@shop.com>', text: 'invoice' });
  await w.pass(120);
  await w.write('Shop', 'latest');
  await w.pass(60);
  const order = w.telegram.in('Shop').find((m) => /order/.test(m.text));
  await w.write('Shop', 'older', { reply_to_message: { message_id: order.message_id } });
  await w.pass(60);
  assert.deepEqual(w.gmail.sent.map((m) => /[\w-]+@shop\.com/.exec(m.to)[0]), ['billing@shop.com', 'no-reply@shop.com']);
});

test('topics that exist already are merged once: mail is copied in order, the other topic is closed', async () => {
  const w = await world();
  await w.pass(5);
  // The version before this one knew no merging.
  w.gmail.add({ from: `First <${A}>`, text: 'a1' });
  await w.pass(60);
  await splitAutomatic(w);
  await w.db.exec("UPDATE senders SET address = 'x' WHERE address = ?", [A]);
  await w.db.exec("UPDATE mails SET address = 'x'");
  w.gmail.add({ from: `Second <${B}>`, text: 'b1', files: [{ name: 'b.pdf', type: 'application/pdf', bytes: Buffer.from('pdf') }] });
  w.gmail.add({ from: `Second <${B}>`, text: 'b2' });
  w.gmail.add({ from: `Second <${B}>`, text: 'b3' });
  await w.pass(120);
  await splitAutomatic(w);
  await w.db.exec("UPDATE senders SET address = ? WHERE address = 'x'", [A]);
  await w.db.exec("UPDATE mails SET address = ? WHERE address = 'x'", [A]);
  assert.deepEqual(topics(w), ['First', 'Second']);

  await w.restart();
  await w.pass(200);
  await w.restart();
  await w.pass(200);
  assert.match(texts(w, 'Second'), /b1[^]*b2[^]*b3[^]*a1/);
  assert.equal(texts(w, 'Second').match(/a1/g).length, 1);
  assert.match(w.last('First').text, /merged[^]*t\.me\/c\/[^]*Second/);
  assert.deepEqual(w.telegram.calls.filter((c) => c.method === 'closeForumTopic').map((c) => c.params.message_thread_id), [w.telegram.topicId('First')]);
  assert.equal((await inbox(w)).length, 0);

  await w.write('First', 'hello?');
  assert.match(w.last('First').text, /merged/);
  w.gmail.add({ from: `First <${A}>`, text: 'a2' });
  await w.pass(120);
  assert.match(w.last('Second').text, /a2/);
  assert.equal(w.telegram.topics.size, 2);
});

test('at most 20 old emails are copied, the newest ones', async () => {
  const w = await separate({ from: 'Sara <sara@x.org>', text: 'hi' }, Array.from({ length: 25 }, (_, i) => ({ from: 'Work <sara@work.org>', text: `mail-${i}.` })));
  await w.write('Work', '/merge');
  await w.choose('Work', 'Sara');
  await w.pass(400);
  const copied = texts(w, 'Sara').match(/mail-\d+\./g);
  assert.deepEqual(copied, Array.from({ length: 20 }, (_, i) => `mail-${i + 5}.`));
});

test('/merge joins two topics of one person, and Undo separates them again', async () => {
  const w = await separate({ from: 'Sara <sara@x.org>', text: 'private' }, { from: 'Sara Work <sara@work.org>', text: 'office' });
  await w.write('Sara Work', '/merge');
  await w.choose('Sara Work', 'Sara');
  await w.pass(120);
  assert.match(texts(w, 'Sara'), /👤 <b>Sara Work<\/b> · sara@work\.org[^]*office/);
  w.gmail.add({ from: 'Sara Work <sara@work.org>', text: 'news' });
  await w.pass(120);
  assert.match(w.last('Sara').text, /news/);
  await w.write('Sara', 'ok');
  await w.pass(60);
  assert.match(w.gmail.sent[0].to, /sara@work\.org/);

  await w.choose('Sara', 'Undo');
  assert.ok(w.telegram.calls.some((c) => c.method === 'reopenForumTopic' && c.params.message_thread_id === w.telegram.topicId('Sara Work')));
  w.gmail.add({ from: 'Sara Work <sara@work.org>', text: 'separate again' });
  await w.pass(120);
  assert.match(w.last('Sara Work').text, /separate again/);
  await w.write('Sara', 'private answer');
  await w.pass(60);
  assert.match(w.gmail.sent[1].to, /sara@x\.org/);
  assert.equal((await sender(w, 'sara@x.org')).last_mail !== (await sender(w, 'sara@work.org')).last_mail, true);
});

test('a company merged into another topic comes back whole', async () => {
  const w = await separate({ from: 'Sara <sara@x.org>', text: 'private' }, [{ from: 'Shop <no-reply@shop.com>', text: 'order' }, { from: 'Billing <billing@shop.com>', text: 'invoice' }]);
  await w.write('Shop', '/merge');
  await w.choose('Shop', 'Sara');
  w.gmail.add({ from: 'Alerts <alerts@shop.com>', text: 'alarm' });
  await w.pass(200);
  assert.match(w.last('Sara').text, /alarm/);
  await w.choose('Sara', 'Undo');
  w.gmail.add({ from: 'Shop <news@shop.com>', text: 'one' });
  w.gmail.add({ from: 'Billing <billing@shop.com>', text: 'two' });
  await w.pass(120);
  assert.match(texts(w, 'Shop'), /one[^]*two/);
  assert.deepEqual(topics(w), ['Sara', 'Shop']);
  await w.write('Sara', '/split');
  assert.match(w.last('Sara').text, /only one/i);
});

test('undoing a merge at once stops the copies', async () => {
  const w = await separate({ from: 'Sara <sara@x.org>', text: 'private' }, { from: 'Work <sara@work.org>', text: 'office' });
  await w.write('Work', '/merge sara@x');
  await w.choose('Work', 'Sara');
  await w.choose('Sara', 'Undo');
  await w.pass(200);
  assert.doesNotMatch(texts(w, 'Sara'), /office/);
  assert.ok(!w.telegram.calls.some((c) => c.method === 'closeForumTopic'));
  assert.equal(topics(w).length, 2);
});

test('/split gives one kind of automatic mail its own topic for good', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'Shop <no-reply@shop.com>', text: 'order' });
  w.gmail.add({ from: 'Shop Billing <billing-a1b2c3d4@shop.com>', text: 'invoice' });
  await w.pass(120);
  await w.write('Shop', '/split');
  await w.choose('Shop', 'Shop Billing');
  w.gmail.add({ from: 'Shop Billing <billing-z9y8x7w6@shop.com>', text: 'second invoice' });
  w.gmail.add({ from: 'Shop <alerts@shop.com>', text: 'alarm' });
  await w.pass(120);
  await w.restart();
  await w.pass(120);
  assert.deepEqual(topics(w), ['Shop', 'Shop Billing']);
  assert.match(w.last('Shop Billing').text, /second invoice/);
  assert.match(w.last('Shop').text, /alarm/);
  await w.write('Shop Billing', '/split');
  assert.match(w.last('Shop Billing').text, /only one/i);
});

test('an email being written keeps its recipient when its topic is merged', async () => {
  const w = await separate({ from: 'Sara <sara@x.org>', text: 'private' }, { from: 'Work <sara@work.org>', text: 'office' });
  await w.write('Work', 'on my way');
  await w.write('Work', '/merge');
  await w.choose('Work', 'Sara');
  await w.pass(200);
  assert.equal(w.gmail.sent.length, 1);
  assert.match(w.gmail.sent[0].to, /sara@work\.org/);
});

test('a topic that was deleted by hand does not disturb a merge', async () => {
  const w = await separate({ from: 'Sara <sara@x.org>', text: 'private' }, { from: 'Work <sara@work.org>', text: 'office' });
  await w.write('Work', '/merge');
  await w.choose('Work', 'Sara');
  w.telegram.topics.delete(w.telegram.topicId('Work'));
  await w.pass(600);
  assert.equal((await inbox(w)).length, 0);
  assert.match(texts(w, 'Sara'), /office/);
  assert.equal(w.telegram.general().filter((m) => /couldn't/.test(m.text)).length, 0);
});

test('/merge says so when nothing matches, and the command menu knows it', async () => {
  const w = await separate({ from: 'Sara <sara@x.org>', text: 'private' }, []);
  await w.write('Sara', '/merge nobody');
  assert.match(w.last('Sara').text, /no other topic/i);
  const menus = w.telegram.calls.filter((c) => c.method === 'setMyCommands' && c.params.scope.chat_id === GROUP);
  assert.equal(menus.length, 1);
  assert.deepEqual(menus[0].params.commands.map((c) => c.command), ['new', 'merge', 'split', 'help']);
});
