// What the mini app can see and do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, GROUP } from './helpers.js';
import { VERSION } from '../src/core/changelog.js';

const NEWS = 'News <news@shop.com>';
const DAY = 24 * 60 * 60_000;

async function withMail(...mails) {
  const w = await world();
  await w.pass(5);
  for (const mail of mails) w.gmail.add(mail);
  await w.pass(200);
  w.ask = (action, params = {}) => w.app.panel({ action, ...params });
  return w;
}

test('the app shows the account, the group, the senders and the settings', async () => {
  const w = await withMail({ from: NEWS, text: 'one' }, { from: 'sara@x.org', text: 'two' });
  const state = await w.ask('state', { offset: 0 });
  assert.equal(state.address, 'abtin@example.com');
  assert.equal(state.group, 'https://t.me/c/123/');
  assert.equal(state.ended, false);
  assert.equal(state.version, VERSION);
  assert.deepEqual(state.settings, { undo: 30, check: 1, promotions: true, read: true });
  assert.deepEqual(state.words, { good: [], bad: [] });
  assert.deepEqual(state.senders.map(({ address, name, topic }) => [address, name, topic]).sort(), [
    ['news@shop.com', 'News', w.telegram.topicId('News')], ['sara@x.org', '', w.telegram.topicId('sara@x.org')]]);
});

test('mail is counted by the days of the person, without what they sent', async () => {
  const w = await withMail();
  // It is 9:00 UTC on December 26.
  const midnight = Date.UTC(2026, 11, 26);
  for (const date of [midnight + 60_000, midnight - 60 * 60_000, midnight - 6 * DAY + 60_000, midnight - 6 * DAY - 60_000]) w.gmail.add({ from: NEWS, text: 'x', date });
  w.gmail.add({ from: w.gmail.me, to: 'news@shop.com', text: 'mine', labels: ['SENT'] });
  await w.pass(200);
  assert.deepEqual((await w.ask('state', { offset: 0 })).week, [1, 0, 0, 0, 0, 1, 1]);
  // Two hours east, the hours before midnight in UTC are already the next day.
  assert.deepEqual((await w.ask('state', { offset: -120 })).week, [2, 0, 0, 0, 0, 0, 2]);
  for (const offset of [undefined, 'x', NaN, 1e9]) assert.equal((await w.ask('state', { offset })).week.length, 7);
});

test('a setting is stored if it is one of the choices', async () => {
  const w = await withMail();
  assert.equal((await w.ask('set', { name: 'undo', value: 60 })).settings.undo, 60);
  assert.equal((await w.ask('set', { name: 'read', value: false })).settings.read, false);
  for (const [name, value] of [['undo', 61], ['undo', '60'], ['check', 0], ['read', 1], ['constructor', 1], [undefined, undefined]]) {
    assert.equal(await w.ask('set', { name, value }), null);
  }
  assert.deepEqual((await w.ask('state', {})).settings, { undo: 60, check: 1, promotions: true, read: false });
});

test('words are added and removed, and the chat does not take the next message as a word', async () => {
  const w = await withMail();
  assert.deepEqual((await w.ask('add', { list: 'good', text: 'remote, visa' })).words, { good: ['remote', 'visa'], bad: [] });
  assert.deepEqual((await w.ask('add', { list: 'bad', text: 'VISA' })).words, { good: ['remote'], bad: ['VISA'] });
  const { words, notes } = await w.ask('add', { list: 'bad', text: 'x'.repeat(51) });
  assert.deepEqual(words.bad, ['VISA']);
  assert.match(notes[0], /at most 50 characters/);
  await w.say('hello');
  assert.deepEqual((await w.ask('drop', { list: 'good', word: 'remote' })).words, { good: [], bad: ['VISA'] });
  for (const list of ['constructor', '__proto__', undefined]) assert.equal(await w.ask('add', { list, text: 'a' }), null);
  assert.equal(await w.ask('add', { list: 'good', text: 5 }), null);
});

test('looking for mail starts at once, but not again right after a look', async () => {
  const w = await withMail();
  await w.ask('set', { name: 'check', value: 30 });
  assert.equal((await w.ask('last')).waiting, 0);
  await w.pass(60);
  w.gmail.add({ from: NEWS, text: 'fresh' });
  await w.pass(60);
  assert.equal(w.telegram.topicId('News'), undefined);
  const before = await w.ask('look');
  await w.pass(5);
  const after = await w.ask('last');
  assert.ok(after.last > before.last);
  assert.match(w.last('News').text, /fresh/);
  const wake = await w.app.nextWake();
  await w.ask('look');
  assert.equal(await w.app.nextWake(), wake);
});

test('two senders are merged and separated again', async () => {
  const w = await withMail({ from: NEWS, text: 'one' }, { from: 'Sara <sara@x.org>', text: 'two' });
  const { senders } = await w.ask('merge', { from: 'news@shop.com', to: 'sara@x.org' });
  assert.deepEqual(senders.map((s) => s.address), ['sara@x.org']);
  assert.match(w.last('Sara').text, /Mail from <b>News<\/b> \(news@shop\.com\) arrives here too/);
  assert.deepEqual((await w.ask('sender', { address: 'sara@x.org' })).also, [{ address: 'news@shop.com', name: 'News' }]);
  await w.pass(60);
  const apart = await w.ask('split', { address: 'sara@x.org', unit: 'news@shop.com' });
  assert.deepEqual(apart.senders.map((s) => s.address).sort(), ['news@shop.com', 'sara@x.org']);
  assert.deepEqual((await w.ask('sender', { address: 'sara@x.org' })).also, []);
});

test('senders that are not there any more, or the same one twice, are refused', async () => {
  const w = await withMail({ from: NEWS, text: 'one' }, { from: 'Sara <sara@x.org>', text: 'two' });
  const before = await w.db.exec('SELECT * FROM senders');
  for (const [from, to] of [['news@shop.com', 'news@shop.com'], ['news@shop.com', 'nobody@x.org'], [undefined, 'sara@x.org'], [{}, []]]) {
    assert.match((await w.ask('merge', { from, to })).error, /has changed/);
  }
  assert.match((await w.ask('split', { address: 'sara@x.org', unit: 'news@shop.com' })).error, /has changed/);
  assert.match((await w.ask('sender', { address: 'nobody@x.org' })).error, /has changed/);
  assert.deepEqual(await w.db.exec('SELECT * FROM senders'), before);
  assert.deepEqual(await w.db.exec("SELECT * FROM aliases WHERE address = 'news@shop.com'"), []);
});

test('without a group the app says so, and offers one in the chat', async () => {
  const w = await withMail({ from: NEWS, text: 'one' });
  w.telegram.chats.delete(GROUP);
  await w.member(GROUP, { status: 'left' });
  const state = await w.ask('state', {});
  assert.equal(state.group, null);
  assert.deepEqual(state.senders, []);
  await w.ask('connect');
  assert.match(w.telegram.private().at(-1).text, /Create my mail group/);
});

test('logging out deletes everything, unless Google can not be reached', async () => {
  const w = await withMail({ from: NEWS, text: 'one' });
  w.gmail.revokeStatus = 500;
  assert.match((await w.ask('logout')).error, /Nothing was deleted/);
  assert.equal((await w.db.exec('SELECT * FROM senders')).length, 1);
  w.gmail.revokeStatus = 200;
  assert.deepEqual(await w.ask('logout'), { out: true });
  assert.deepEqual(await w.db.exec('SELECT * FROM senders'), []);
  assert.match(w.telegram.private().at(-1).text, /Logged out/);
});

test('an unknown request does nothing', async () => {
  const w = await withMail();
  for (const action of ['constructor', 'toString', '', 'remove']) assert.equal(await w.ask(action), null);
});

test('the pages of the app load nothing from elsewhere but Telegram', () => {
  const read = (name) => readFileSync(new URL(`../public/app/${name}`, import.meta.url), 'utf8');
  for (const name of ['index.html', 'app.css', 'app.js', 'art.js', 'maker.js']) {
    const addresses = [...read(name).matchAll(/https?:\/\/[^\s"'`)]+/g)].map(([address]) => address);
    assert.deepEqual(addresses, name === 'index.html' ? ['https://telegram.org/js/telegram-web-app.js'] : [], name);
  }
});
