import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, OWNER } from './helpers.js';
import { RELEASES, VERSION, newer } from '../src/core/changelog.js';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const notices = (w) => w.telegram.private().filter((m) => /TopicMail \d/.test(m.text));
const installed = async (version) => {
  const w = await world();
  await w.pass(5);
  await w.db.exec("DELETE FROM kv WHERE k = 'version'");
  if (version) await w.db.exec('INSERT INTO kv (user, k, v) VALUES (0, ?, ?)', ['version', JSON.stringify(version)]);
  await w.restart();
  w.clock.now += 120_000;
  return w;
};

test('the package, the changelog file and the bot name the same versions', () => {
  assert.equal(JSON.parse(read('package.json')).version, VERSION);
  const headings = [...read('CHANGELOG.md').matchAll(/^## (\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(headings, RELEASES.map((r) => r.version));
  for (const { changes } of RELEASES) {
    for (const change of changes) assert.ok(read('CHANGELOG.md').includes(`- ${change}`), change);
  }
});

test('versions are listed from the newest, and compared as numbers', () => {
  for (let i = 1; i < RELEASES.length; i++) assert.ok(newer(RELEASES[i - 1].version, RELEASES[i].version));
  assert.ok(newer('0.10.0', '0.9.3'));
  assert.ok(!newer('0.2.0', '0.2.0'));
});

test('a new user is not told about updates', async () => {
  const w = await world();
  await w.pass(300);
  assert.equal(notices(w).length, 0);
});

test('after an update the owner is told the version and the changes, once, in the private chat', async () => {
  const w = await installed(null); // as left by a version that did not keep one
  await w.pass(300);
  await w.restart();
  await w.pass(300);
  assert.equal(notices(w).length, 1);
  const [{ text, chat_id: chat }] = notices(w);
  assert.equal(chat, OWNER);
  assert.match(text, new RegExp(`TopicMail ${VERSION.replaceAll('.', '\\.')}`));
  assert.ok(text.includes(`• ${RELEASES[0].changes[0].replaceAll('<', '&lt;')}`));
});

test('nothing is said when the version did not change, or went back', async () => {
  for (const version of [VERSION, '99.0.0']) {
    const w = await installed(version);
    await w.pass(300);
    assert.equal(notices(w).length, 0, version);
  }
});

test('a notice that Telegram could not take is sent later, and mail is not held up', async () => {
  const w = await installed('0.1.0');
  w.telegram.failNext = { method: 'sendMessage', error: new Error('network') };
  w.gmail.add({ from: 'Sara <sara@x.org>', text: 'on time' });
  await w.pass(300);
  assert.equal(notices(w).length, 1);
  assert.ok(w.telegram.messages.some((m) => /on time/.test(m.text)));
});
