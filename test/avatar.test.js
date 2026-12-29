import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './helpers.js';

const DAY = 24 * 3600_000;
/** The start of a PNG file of the given width. */
const png = (width, mark = 0) => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, width >> 8, width & 255, 0, 0, 0, width, mark]);

async function start(icons = {}) {
  const w = await world();
  for (const [domain, bytes] of Object.entries(icons)) w.gmail.icons.set(domain, bytes);
  await w.pass(5);
  return w;
}
const receive = async (w, from, text = 'hi') => {
  w.gmail.add({ from, text });
  await w.pass(120);
};
const card = (w, name) => w.telegram.in(name)[0];
const edits = (w) => w.telegram.calls.filter((c) => c.method === 'editMessageMedia').length;

test('the pinned card of a company gets its icon', async () => {
  const w = await start({ 'anthropic.com': png(128) });
  await receive(w, 'Anthropic <no-reply@mail.anthropic.com>');
  const first = card(w, 'Anthropic');
  assert.deepEqual([...first.file.bytes], [...png(128)]);
  assert.match(first.text, /no-reply@mail\.anthropic\.com/);
  assert.ok(w.telegram.pins.includes(first.message_id));
  assert.deepEqual(w.gmail.iconRequests, ['mail.anthropic.com', 'anthropic.com']);
  assert.equal(w.telegram.in('Anthropic').length, 2);
});

test('a private address is never sent to the icon service', async () => {
  const w = await start({ 'gmail.com': png(128) });
  await receive(w, 'Sara <sara@gmail.com>');
  assert.deepEqual(w.gmail.iconRequests, []);
});

test('without a usable icon the card stays text', async () => {
  const w = await start({ 'small.com': png(16), 'odd.com': new TextEncoder().encode('<html>no picture here, sorry</html>') });
  for (const [name, domain] of [['Small', 'small.com'], ['Odd', 'odd.com'], ['None', 'none.com']]) {
    await receive(w, `${name} <x@${domain}>`);
    assert.equal(card(w, name).file, undefined, name);
  }
  assert.ok(!w.telegram.general().some((m) => /couldn't be shown/.test(m.text)));
});

test('the icon is checked again after a week, and only a changed one is uploaded', async () => {
  const w = await start({ 'acme.com': png(64, 1) });
  await receive(w, 'Acme <x@acme.com>');
  await receive(w, 'Acme <x@acme.com>');
  assert.equal(w.gmail.iconRequests.length, 1);
  w.clock.now += 8 * DAY;
  await receive(w, 'Acme <x@acme.com>');
  assert.equal(w.gmail.iconRequests.length, 2);
  assert.equal(edits(w), 1);
  w.gmail.icons.set('acme.com', png(64, 2));
  w.clock.now += 8 * DAY;
  await receive(w, 'Acme <x@acme.com>');
  assert.equal(edits(w), 2);
  assert.deepEqual([...card(w, 'Acme').file.bytes], [...png(64, 2)]);
});

test('a topic from before this version has its first message updated', async () => {
  const w = await start({});
  await receive(w, 'Acme <x@acme.com>');
  await w.db.exec('UPDATE senders SET card = NULL, avatar_checked = 0');
  w.gmail.icons.set('acme.com', png(64));
  await receive(w, 'Acme <x@acme.com>');
  assert.ok(card(w, 'Acme').file);
});

test('if the pinned card was deleted, a new one is posted and pinned', async () => {
  const w = await start({});
  await receive(w, 'Acme <x@acme.com>');
  const old = card(w, 'Acme').message_id;
  w.telegram.messages.splice(w.telegram.messages.findIndex((m) => m.message_id === old), 1);
  w.gmail.icons.set('acme.com', png(64));
  w.clock.now += 8 * DAY;
  await receive(w, 'Acme <x@acme.com>');
  const fresh = w.telegram.in('Acme').find((m) => m.file);
  assert.ok(w.telegram.pins.includes(fresh.message_id));
});

const contact = (w, email, path, bytes, isDefault = false) => {
  w.gmail.contacts.push([email, `https://lh3.googleusercontent.com${path}=s100`, isDefault]);
  w.gmail.photos.set(`${path}=s512`, bytes);
};

test('a person saved in Google Contacts gets their photo, large enough', async () => {
  const w = await start();
  contact(w, 'Sara@Gmail.com', '/sara', png(512, 3));
  await receive(w, 'Sara <sara@gmail.com>');
  assert.deepEqual([...card(w, 'Sara').file.bytes], [...png(512, 3)]);
});

test('a contact photo comes before the company logo, and a placeholder photo does not count', async () => {
  const w = await start({ 'acme.com': png(64) });
  contact(w, 'ann@acme.com', '/ann', png(512, 4));
  contact(w, 'bob@acme.com', '/bob', png(512, 5), true);
  await receive(w, 'Ann <ann@acme.com>');
  await receive(w, 'Bob <bob@acme.com>');
  assert.deepEqual([...card(w, 'Ann').file.bytes], [...png(512, 4)]);
  assert.deepEqual([...card(w, 'Bob').file.bytes], [...png(64)]);
});

test('without permission to read contacts mail still arrives, and photos come after the next login', async () => {
  const w = await start({ 'acme.com': png(64) });
  w.gmail.contactsStatus = 403;
  contact(w, 'sara@gmail.com', '/sara', png(512, 3));
  await receive(w, 'Sara <sara@gmail.com>');
  await receive(w, 'Ann <ann@acme.com>');
  await receive(w, 'Sara <sara@gmail.com>', 'again');
  assert.equal(card(w, 'Sara').file, undefined);
  assert.ok(card(w, 'Ann').file, 'company logos need no permission');
  assert.equal(w.gmail.contactRequests, 1, 'not asked for every email');
  assert.ok(!w.telegram.general().some((m) => /couldn't be shown|no longer read/.test(m.text)));
  w.gmail.contactsStatus = 200;
  w.clock.now += 2 * 3600_000;
  await receive(w, 'Sara <sara@gmail.com>', 'later');
  assert.ok(card(w, 'Sara').file);
});
