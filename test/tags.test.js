import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './helpers.js';
import { hashtag } from '../src/core/tags.js';

const shown = (w, text) => w.telegram.messages.find((m) => m.text?.includes(text))?.text;
const start = async (labels = {}) => {
  const w = await world();
  w.gmail.labels = Object.entries(labels).map(([id, name]) => ({ id, name, type: 'user' }));
  await w.pass(5);
  return w;
};

test('a folder name becomes one hashtag that Telegram can link', () => {
  for (const [name, tag] of [
    ['Work', '#Work'], ['Work/Clients A', '#Work_Clients_A'], ['🔥 Urgent!', '#Urgent'], ['❤️ Family', '#Family'], ['R&D', '#R_D'],
    ['Taxes 2026', '#Taxes_2026'], ['کارهای مهم', '#کارهای_مهم'], ['نامه\u200cها', '#نامه\u200cها'],
    ['2026', '2026'], ['🔥', '🔥'], ['हिन्दी', 'हिन्दी'], // no hashtag is possible
  ]) assert.equal(hashtag(name), tag);
});

test("a mail shows its folders and Gmail's tab as tags under its subject", async () => {
  const w = await start({ Label_1: 'Work/Clients', Label_2: 'A <b>' });
  w.gmail.add({ from: 'Sara <sara@x.org>', subject: 'Trip', text: 'tagged', labels: ['INBOX', 'UNREAD', 'IMPORTANT', 'STARRED', 'Label_1', 'Label_2', 'CATEGORY_UPDATES'] });
  await w.pass(120);
  assert.match(shown(w, 'tagged'), /Trip.*\n🏷 #Work_Clients #A_b #Updates\n\ntagged/);
});

test('a name that is no hashtag is still escaped', async () => {
  const w = await start({ Label_1: '1 < 2' });
  w.gmail.add({ from: 'sara@x.org', text: 'tagged', labels: ['INBOX', 'Label_1'] });
  await w.pass(120);
  assert.match(shown(w, 'tagged'), /🏷 1 &lt; 2/);
});

test('a mail that is only in the inbox has no tags, and folder names are not asked for', async () => {
  const w = await start({ Label_1: 'Work' });
  w.gmail.add({ from: 'sara@x.org', text: 'plain mail', labels: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL'] });
  await w.pass(120);
  assert.doesNotMatch(shown(w, 'plain mail'), /🏷/);
  assert.equal(w.gmail.labelRequests, 0);
});

test('folder names are asked for once, again for a new folder, and never stored', async () => {
  const w = await start({ Label_1: 'Secretfolder' });
  for (const text of ['one', 'two']) w.gmail.add({ from: 'sara@x.org', text, labels: ['INBOX', 'Label_1'] });
  await w.pass(120);
  assert.equal(w.gmail.labelRequests, 1);
  w.gmail.labels.push({ id: 'Label_9', name: 'Newer', type: 'user' });
  w.gmail.add({ from: 'sara@x.org', text: 'newer mail', labels: ['INBOX', 'Label_9'] });
  await w.pass(120);
  assert.match(shown(w, 'newer mail'), /#Newer/);
  assert.equal(w.gmail.labelRequests, 2);
  for (const { name } of await w.db.exec("SELECT name FROM sqlite_master WHERE type = 'table'")) {
    assert.doesNotMatch(JSON.stringify(await w.db.exec(`SELECT * FROM ${name}`)), /Secretfolder/, name);
  }
});

test('mail arrives without tags if Gmail does not give the folder names', async () => {
  const w = await start({ Label_1: 'Work' });
  w.gmail.labelsStatus = 500;
  w.gmail.add({ from: 'sara@x.org', text: 'still here', labels: ['INBOX', 'Label_1'] });
  await w.pass(120);
  assert.ok(shown(w, 'still here'));
  assert.doesNotMatch(shown(w, 'still here'), /🏷/);
});

test('tags do not push a long mail over the limit of Telegram', async () => {
  const w = await start(Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`Label_${n}`, `${n}${'x'.repeat(80)}`])));
  w.gmail.add({ from: `${'N'.repeat(100)} <sara@x.org>`, subject: 's'.repeat(250), text: `long ${'word '.repeat(2000)}`, labels: ['INBOX', ...[1, 2, 3, 4, 5, 6].map((n) => `Label_${n}`)] });
  await w.pass(120);
  assert.match(shown(w, '🏷'), /long word/);
});
