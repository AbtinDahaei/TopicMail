// Several people in one database. Their Gmail and Telegram hand out the same numbers on purpose.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/core/app.js';
import { createKv, createTables, scoped } from '../src/core/store.js';
import { FakeGmail, FakeTelegram, GROUP, OWNER, sqlite } from './helpers.js';
import { SCHEMA as OLD } from './fixtures/schema-0.6.js';

const TABLES = ['kv', 'senders', 'mails', 'shown', 'inbox', 'drafts', 'parts', 'aliases', 'closed', 'updates'];

async function person(db, clock, id, mail) {
  const telegram = new FakeTelegram();
  const gmail = new FakeGmail(clock);
  gmail.me = `user${id}@example.com`;
  telegram.group(GROUP);
  const app = createApp({
    user: id, db, telegram, http: gmail.http, now: () => clock.now, log: () => {},
    config: { clientId: 'c', clientSecret: 's', refreshToken: 'r' },
  });
  await app.init();
  const kv = createKv(scoped(db, id));
  await kv.set('owner', OWNER);
  await kv.set('group', GROUP);
  gmail.add(mail);
  return { app, telegram, gmail, kv };
}
const texts = (p) => p.telegram.messages.map((m) => m.text ?? '').join('\n');

test('a query that does not say whose rows it wants is refused', async () => {
  const db = sqlite();
  await createTables(db);
  await assert.rejects(async () => scoped(db, 5).exec('SELECT * FROM mails'), /account/);
  assert.throws(() => scoped(db, '5 OR 1=1'));
});

test('two people with the same numbers in one database never meet', async () => {
  const db = sqlite();
  const clock = { now: Date.UTC(2026, 11, 26, 9) };
  const a = await person(db, clock, 1, { from: 'Sara <sara@x.org>', subject: 'Trip', text: 'for the first' });
  const b = await person(db, clock, 2, { from: 'Sara <sara@x.org>', subject: 'Trip', text: 'for the second' });
  await a.app.tick();
  await b.app.tick();
  assert.match(texts(a), /for the first/);
  assert.doesNotMatch(texts(a), /for the second|user2@/);
  assert.match(texts(b), /for the second/);
  assert.doesNotMatch(texts(b), /for the first|user1@/);

  // The same update number, message number and topic number: each acts on their own.
  const write = (p) => ({
    update_id: 9, message: {
      message_id: 500, date: Math.floor(clock.now / 1000), from: { id: OWNER }, chat: { id: GROUP, type: 'supergroup' },
      message_thread_id: p.telegram.topicId('Sara'), text: 'yes',
    },
  });
  await a.app.handleUpdate(write(a));
  await b.app.handleUpdate(write(b));
  clock.now += 120_000;
  await a.app.tick();
  await b.app.tick();
  assert.equal(a.gmail.sent.length, 1);
  assert.equal(b.gmail.sent.length, 1);

  // One leaves; the other keeps everything.
  const before = await db.exec('SELECT COUNT(*) AS n FROM mails WHERE user = 1');
  await b.app.remove();
  for (const table of TABLES) assert.deepEqual(await db.exec(`SELECT * FROM ${table} WHERE user = 2`), [], table);
  assert.deepEqual(await db.exec('SELECT COUNT(*) AS n FROM mails WHERE user = 1'), before);
});

test('an update keeps the database of a bot that only one person used', async () => {
  const db = sqlite();
  for (const statement of OLD) await db.exec(statement);
  await db.exec("INSERT INTO kv (k, v) VALUES ('owner', '42')");
  await db.exec("INSERT INTO senders (address, name, topic, card) VALUES ('sara@x.org', 'Sara', 7, 8)");
  await db.exec("INSERT INTO mails VALUES ('m1', 'sara@x.org', 't1', 100, '{}')");
  await db.exec('INSERT INTO shown (tg_id, mail, topic) VALUES (9, ?, 7)', ['m1']);
  await db.exec("INSERT INTO aliases (id, address, owner) VALUES (3, '@x.org', 'sara@x.org')");
  await db.exec("INSERT INTO drafts (id, address, subject, state, changed) VALUES (4, 'sara@x.org', 'Re: a', 'held', 1)");
  await db.exec("INSERT INTO parts (tg_id, draft, text) VALUES (11, 4, 'hi')");
  await db.exec('INSERT INTO closed VALUES (12, ?)', ['sara@x.org']);
  await db.exec("INSERT INTO inbox (seq, kind, mail) VALUES (5, 'mail', 'm2')");
  await db.exec('INSERT INTO updates VALUES (13, 1, 1, 100)');

  await createTables(db);
  await createTables(db); // a second start changes nothing

  for (const table of TABLES) {
    const rows = await db.exec(`SELECT * FROM ${table}`);
    assert.equal(rows.length, 1, table);
    assert.equal(rows[0].user, 0, table);
  }
  assert.equal((await db.exec('SELECT topic, card FROM senders'))[0].card, 8);
  assert.equal((await db.exec('SELECT id FROM aliases'))[0].id, 3);
  assert.equal((await db.exec('SELECT seq FROM inbox'))[0].seq, 5);
  assert.equal(await createKv(scoped(db, 0)).get('owner'), 42);
});

test('an upgrade that was cut off half way is done again from the old rows', async () => {
  for (const copied of [false, true]) {
    const db = sqlite();
    for (const statement of OLD) await db.exec(statement);
    await db.exec("INSERT INTO mails VALUES ('m1', 'sara@x.org', 't1', 100, '{}')");
    await db.exec('ALTER TABLE mails RENAME TO mails_before');
    await db.exec('CREATE TABLE mails (user INTEGER NOT NULL, id TEXT NOT NULL, address TEXT NOT NULL, thread TEXT NOT NULL, date INTEGER NOT NULL, meta TEXT NOT NULL, PRIMARY KEY (user, id))');
    if (copied) await db.exec('INSERT INTO mails SELECT 0, * FROM mails_before');

    await createTables(db);

    assert.deepEqual(await db.exec('SELECT user, id FROM mails'), [{ user: 0, id: 'm1' }]);
    assert.deepEqual(await db.exec("SELECT name FROM sqlite_master WHERE name LIKE '%_before'"), []);
  }
});
