import test from 'node:test';
import assert from 'node:assert/strict';
import { createHub } from '../src/cloudflare/hub.js';
import { open } from '../src/cloudflare/seal.js';
import { TelegramError } from '../src/core/errors.js';
import { VERSION } from '../src/core/changelog.js';
import { createKv, createTables, scoped } from '../src/core/store.js';
import { FakeGmail, FakeTelegram, sqlite } from './helpers.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const ADMIN = 42;
const FRIEND = 77;

async function hubWorld({ maxUsers = 100, db = sqlite(), code = 'boss', invites = true, log = () => {} } = {}) {
  const clock = { now: Date.UTC(2026, 11, 26) };
  const telegram = new FakeTelegram();
  const gmail = new FakeGmail(clock);
  const hub = createHub({
    db, telegram, http: gmail.http, now: () => clock.now, log,
    config: { ...(invites ? { clientId: 'c', clientSecret: 's', tokenKey: KEY } : {}), adminCode: code, maxUsers },
  });
  await hub.init();
  const w = { clock, telegram, gmail, hub };
  w.say = (from, text) => hub.privateMessage({ text, from: { id: from, first_name: 'U' }, chat: { id: from, type: 'private' } }, 'https://hub.example');
  w.to = (id) => telegram.messages.filter((m) => m.chat_id === id);
  w.link = (id) => w.to(id).findLast((m) => m.reply_markup?.inline_keyboard)?.reply_markup.inline_keyboard[0][0].url;
  w.state = (id) => new URL(w.link(id)).searchParams.get('state');
  w.google = (id, code = `code${id}`) => hub.callback({ state: w.state(id), code }, 'https://hub.example');
  return w;
}
const confirm = (page) => /start=(ok_[\w-]+)/.exec(page.html)[1];

/** The owner is in, and a friend has been offered the Google login. */
async function invited(options) {
  const w = await hubWorld(options);
  await w.say(ADMIN, '/start boss');
  await w.say(FRIEND, '/start');
  return w;
}
async function signIn(w, id = FRIEND) {
  const { connect } = await w.say(id, `/start ${confirm(await w.google(id))}`);
  await w.hub.signedIn(id, connect.sealed);
  return connect;
}

test('whoever opens the bot with its code owns it, and needs no second login', async () => {
  const w = await hubWorld();
  assert.deepEqual(await w.say(ADMIN, '/start boss'), { forward: true });
  assert.equal(await w.hub.has(ADMIN), true);
  assert.equal(await w.hub.login(ADMIN), 'own');
  assert.equal(w.link(ADMIN), undefined);
  assert.deepEqual(await w.say(ADMIN, '/status'), { forward: true });
  assert.deepEqual(await w.say(ADMIN, '/login'), { forward: true });
});

test('an invited person connects Gmail with one tap after Google', async () => {
  const w = await invited();
  const link = new URL(w.link(FRIEND));
  assert.equal(link.hostname, 'accounts.google.com');
  assert.equal(link.searchParams.get('redirect_uri'), 'https://hub.example/google/callback');
  assert.equal(link.searchParams.get('code_challenge_method'), 'S256');
  assert.match(link.searchParams.get('scope'), /gmail\.readonly/);

  const page = await w.google(FRIEND);
  assert.equal(page.status, 200);
  assert.match(page.html, /abtin@example\.com/);
  assert.ok(w.gmail.exchanges[0].code_verifier);
  assert.ok(!page.html.includes('refresh-code77'));
  assert.equal(await w.hub.has(FRIEND), false, 'not before the tap in Telegram');

  const { connect } = await w.say(FRIEND, `/start ${confirm(page)}`);
  assert.equal(connect.from.id, FRIEND);
  assert.equal(connect.address, 'abtin@example.com');
  assert.ok(!connect.sealed.includes('refresh'));
  assert.equal(await open(KEY, FRIEND, connect.sealed), 'refresh-code77');
  await assert.rejects(open(KEY, ADMIN, connect.sealed), 'a login only opens for its own user');
  await w.hub.signedIn(FRIEND, connect.sealed);
  assert.equal(await w.hub.has(FRIEND), true);
  assert.equal(await w.hub.login(FRIEND), connect.sealed);
  assert.deepEqual(await w.say(FRIEND, '/status'), { forward: true });
});

test('a Google login that someone else finishes is thrown away', async () => {
  // Somebody sends their login link to a victim, who then holds the confirmation.
  const w = await invited();
  const page = await w.google(FRIEND);
  const answer = await w.say(88, `/start ${confirm(page)}`);
  assert.equal(answer.connect, undefined);
  assert.deepEqual(w.gmail.revoked, ['refresh-code77']);
  assert.equal(await w.hub.has(FRIEND), false);
  assert.equal((await w.say(FRIEND, `/start ${confirm(page)}`)).connect, undefined);
});

test('a login link works once and for a day', async () => {
  const w = await invited();
  const state = w.state(FRIEND);
  assert.equal((await w.hub.callback({ state: 'guess', code: 'x' }, 'https://hub.example')).status, 400);
  assert.equal((await w.google(FRIEND)).status, 200);
  assert.equal((await w.hub.callback({ state, code: 'x' }, 'https://hub.example')).status, 400);

  await w.say(FRIEND, '/login');
  assert.match(w.to(FRIEND).at(-1).text, /for a day/);
  w.clock.now += 25 * 60 * 60_000;
  assert.equal((await w.google(FRIEND)).status, 400);
});

const DAY = 24 * 60 * 60_000;
const back = (w, query) => w.hub.callback(query, 'https://hub.example');

test('the page after Google says why a login did not work, and the log too, without the state', async () => {
  const lines = [];
  const w = await invited({ log: (line) => lines.push(line) });
  const state = w.state(FRIEND);
  const refused = async (query, text, logged) => {
    const page = await back(w, query);
    assert.equal(page.status, 400);
    assert.match(page.html, text);
    assert.match(page.html, /\/login/);
    assert.equal(lines.at(-1), `hub: login: ${logged}`);
  };
  await refused({ state, error: 'access_denied' }, /cancelled at Google/, 'cancelled');
  await refused({ state, error: 'server_error' }, /Google did not complete/, 'server_error');
  await refused({ state, error: 'x\n<b>' }, /Google did not complete/, 'other');

  assert.equal((await w.google(FRIEND)).status, 200, 'the button still works after a cancel');
  await refused({ state, code: 'x' }, /already used/, 'used');
  for (const odd of [undefined, 'guess', 'guess.', 'guess.!', '.zzzzzzzzzzzz']) await refused({ state: odd, code: 'x' }, /not valid/, 'unknown');
  assert.ok(!lines.join().includes(state));
});

test('reloading the page after the login says that the button was used, and never repeats the confirmation', async () => {
  // Whoever sent the link to somebody else knows its state, and must not get at the confirmation with it.
  const w = await invited();
  const state = w.state(FRIEND);
  const first = await w.google(FRIEND);
  const again = await back(w, { state, code: 'x' });
  assert.match(again.html, /already used/);
  assert.doesNotMatch(again.html, /ok_|example\.com/);
  const { connect } = await w.say(FRIEND, `/start ${confirm(first)}`);
  await w.hub.signedIn(FRIEND, connect.sealed);
  assert.match((await back(w, { state, code: 'x' })).html, /already used/);
  assert.equal(await w.hub.has(FRIEND), true);
});

test('a button from more than a day ago is called too old, before and after the sweep', async () => {
  const w = await invited();
  const query = { state: w.state(FRIEND), code: 'x' };
  w.clock.now += DAY + 1;
  assert.match((await back(w, query)).html, /more than a day/);
  await w.hub.sweep();
  assert.match((await back(w, query)).html, /more than a day/);
});

test('writing to the bot again keeps the older button working, for another day', async () => {
  const w = await invited();
  const older = w.state(FRIEND);
  w.clock.now += DAY - 1000;
  await w.say(FRIEND, 'hello');
  await w.say(FRIEND, '/login');
  w.clock.now += DAY - 1000;
  await w.hub.sweep();
  assert.equal((await back(w, { state: older, code: 'code77' })).status, 200);
});

test('a used or too old button is replaced by a new one', async () => {
  const w = await invited();
  const used = w.state(FRIEND);
  await w.google(FRIEND);
  await w.say(FRIEND, '/login');
  const fresh = w.state(FRIEND);
  assert.notEqual(fresh, used);
  w.clock.now += DAY + 1;
  await w.say(FRIEND, '/login');
  assert.notEqual(w.state(FRIEND), fresh);
  assert.equal((await w.google(FRIEND)).status, 200);
});

test('a button that was not used yet survives the sweep for a day', async () => {
  const w = await invited();
  w.clock.now += 23 * 60 * 60_000;
  await w.hub.sweep();
  const page = await w.google(FRIEND);
  assert.equal(page.status, 200);
  // What comes back from Google must still be confirmed soon.
  w.clock.now += 11 * 60_000;
  assert.equal((await w.say(FRIEND, `/start ${confirm(page)}`)).connect, undefined);
});

test('an unconfirmed login is revoked after ten minutes', async () => {
  const w = await invited();
  await w.google(FRIEND);
  await w.hub.sweep();
  assert.deepEqual(w.gmail.revoked, []);
  w.clock.now += 11 * 60_000;
  await w.hub.sweep();
  assert.deepEqual(w.gmail.revoked, ['refresh-code77']);
});

test('a new login that is not finished leaves the working one alone', async () => {
  // Revoking one token at Google ends every login of that account for this app.
  const w = await invited();
  await signIn(w);
  await w.say(FRIEND, '/login');
  await w.google(FRIEND, 'again');
  w.clock.now += 11 * 60_000;
  await w.hub.sweep();
  assert.deepEqual(w.gmail.revoked, []);
});

const G = 'https://www.googleapis.com/auth/';

test('without the permission to read nothing is kept, and the same button works again', async () => {
  const w = await invited();
  const query = { state: w.state(FRIEND), code: 'code77' };
  for (const granted of [`${G}gmail.send`, `${G}contacts.readonly`, undefined]) {
    w.gmail.granted = granted;
    const page = await back(w, query);
    assert.equal(page.status, 400);
    assert.match(page.html, /permission to read/);
    assert.equal(w.gmail.revoked.pop(), 'refresh-code77');
  }
  w.gmail.granted = `${G}gmail.readonly`;
  assert.equal((await back(w, query)).status, 200);
});

test('reading is enough to connect, and the page says what is missing', async () => {
  for (const [granted, missing, there] of [
    ['gmail.readonly', /can't answer mail from Telegram or mark mail as read or show photos/, null],
    ['gmail.modify', /can't show photos/, /answer mail|mark mail/],
    ['gmail.readonly gmail.send gmail.modify contacts.readonly', null, /did not allow/],
  ]) {
    const w = await invited();
    w.gmail.granted = granted.split(' ').map((name) => G + name).join(' ');
    const page = await w.google(FRIEND);
    assert.equal(page.status, 200);
    if (missing) assert.match(page.html, missing);
    if (there) assert.doesNotMatch(page.html, there);
    assert.ok((await w.say(FRIEND, `/start ${confirm(page)}`)).connect);
    assert.deepEqual(w.gmail.revoked, []);
  }
});

test('a new login without the permission to read leaves the working one alone', async () => {
  const w = await invited();
  await signIn(w);
  await w.say(FRIEND, '/login');
  w.gmail.granted = `${G}gmail.send`;
  assert.equal((await w.google(FRIEND, 'again')).status, 400);
  assert.deepEqual(w.gmail.revoked, []);
  assert.equal(await w.hub.has(FRIEND), true);
});

test('anyone can start the bot and is offered the Google login, and the code works once', async () => {
  const w = await hubWorld();
  await w.say(ADMIN, '/start boss');
  await w.say(FRIEND, '/start');
  assert.ok(w.link(FRIEND));
  assert.doesNotMatch(w.to(FRIEND).at(-1).text, /invite/i);
  await w.say(88, '/start boss');
  assert.equal(await w.hub.has(88), false);
});

test('a stranger who writes something else is told to press Start', async () => {
  const w = await hubWorld();
  await w.say(ADMIN, '/start boss');
  await w.say(FRIEND, 'hello');
  assert.equal(w.link(FRIEND), undefined);
  assert.match(w.to(FRIEND).at(-1).text, /\/start/);
});

test('there is no invite command any more', async () => {
  const w = await hubWorld();
  await w.say(ADMIN, '/start boss');
  assert.deepEqual(await w.say(ADMIN, '/invite'), { forward: true }, 'as with any other words');
});

test('without the second Google project the bot stays private', async () => {
  const w = await hubWorld({ invites: false });
  await w.say(ADMIN, '/start boss');
  await w.say(FRIEND, '/start');
  assert.equal(w.link(FRIEND), undefined);
  assert.match(w.to(FRIEND).at(-1).text, /private/i);
});

test('somebody who starts the bot and never connects gives up the place', async () => {
  const w = await hubWorld({ maxUsers: 2 });
  await w.say(ADMIN, '/start boss');
  await w.say(FRIEND, '/start');
  await w.say(88, '/start');
  assert.match(w.to(88).at(-1).text, /full/i);
  w.clock.now += 25 * 60 * 60_000;
  await w.hub.sweep();
  await w.say(88, '/start');
  assert.ok(w.link(88));
});

test('a new code from the setup hands the bot to whoever opens it', async () => {
  const db = sqlite();
  const first = await hubWorld({ db });
  await first.say(ADMIN, '/start boss');
  const second = await hubWorld({ db, code: 'newer' });
  assert.deepEqual(await second.say(FRIEND, '/start newer'), { forward: true });
  assert.equal(await second.hub.has(ADMIN), false);
  assert.equal(await second.hub.login(FRIEND), 'own');
});

test('no more people get in than there is room for', async () => {
  const w = await hubWorld({ maxUsers: 2 });
  await w.say(ADMIN, '/start boss');
  await w.say(FRIEND, '/start');
  await w.say(88, '/start');
  assert.equal(w.link(88), undefined);
  assert.match(w.to(88).at(-1).text, /full/i);
});

test('the owner can list and remove people, and logging out frees the place', async () => {
  const w = await invited();
  await signIn(w);
  await w.say(ADMIN, '/users');
  assert.match(w.to(ADMIN).at(-1).text, /77/);
  assert.deepEqual(await w.say(ADMIN, `/remove ${FRIEND}`), { remove: FRIEND });
  await w.hub.forget(FRIEND);
  assert.equal(await w.hub.has(FRIEND), false);
  await w.say(FRIEND, '/login');
  assert.ok(w.link(FRIEND), 'they can start again');
});

test('an invited person who has not connected yet is offered the login again, and can leave', async () => {
  const w = await invited();
  await w.say(FRIEND, 'hello');
  assert.equal(w.to(FRIEND).filter((m) => m.reply_markup?.inline_keyboard).length, 2);
  await w.say(FRIEND, '/logout');
  await w.say(FRIEND, 'hello');
  assert.match(w.to(FRIEND).at(-1).text, /\/start/);
});

test('the owner gets a report of the connected accounts and nobody else does', async () => {
  const db = sqlite();
  const w = await hubWorld({ db });
  await w.say(ADMIN, '/start boss');
  await createKv(scoped(db, ADMIN)).set('me', ['boss@example.com']);
  await w.say(FRIEND, '/start');
  await signIn(w);
  await createKv(scoped(db, FRIEND)).set('me', ['friend@example.com']);
  await w.say(88, '/start'); // pressed Start, never connected
  await w.say(ADMIN, '/report');
  const { text } = w.to(ADMIN).at(-1);
  assert.match(text, /2 connected accounts/);
  assert.match(text, /boss@example\.com/);
  assert.match(text, /friend@example\.com/);
  const answer = await w.say(FRIEND, '/report');
  assert.deepEqual(answer, { forward: true });
  assert.doesNotMatch(w.to(FRIEND).at(-1).text, /boss@example\.com/);
});

test('the owner names a channel, which gets the introduction once and then each new version', async () => {
  const db = sqlite();
  const w = await hubWorld({ db });
  await w.say(ADMIN, '/start boss');
  await w.say(ADMIN, '/channel @TopicMailNews');
  const posts = () => w.to('@TopicMailNews').map((m) => m.text);
  assert.equal(posts().length, 5);
  assert.match(posts()[0], /Meet TopicMail/);
  assert.match(posts()[4], /https:\/\/topicmail\.topicmail\.workers\.dev\/privacy/);
  await w.say(ADMIN, '/channel @TopicMailNews');
  assert.equal(posts().length, 5, 'not twice');
  const sent = (method) => w.telegram.calls.find((c) => c.method === method)?.params;
  assert.equal(sent('setChatTitle').title, 'TopicMail News');
  assert.ok(sent('setChatDescription').description.length <= 255);
  assert.equal(sent('setChatPhoto').chat_id, '@TopicMailNews');
  await w.hub.news();
  assert.equal(posts().length, 5, 'nothing new yet');

  await createKv(scoped(db, 0)).set('channel_version', '1.1.0');
  await w.hub.news();
  await w.hub.news();
  assert.equal(posts().length, 6);
  assert.match(posts()[5], /TopicMail 1\.2\.0/);
});

test('only the owner can name the channel, and a channel that refuses is not kept', async () => {
  const w = await invited();
  await signIn(w);
  assert.deepEqual(await w.say(FRIEND, '/channel @TheirChannel'), { forward: true });
  assert.equal(w.to('@TheirChannel').length, 0);
  await w.say(ADMIN, '/channel nonsense');
  assert.match(w.to(ADMIN).at(-1).text, /\/channel @/);
  w.telegram.failNext = { method: 'sendMessage', error: new TelegramError(403, 'Forbidden: bot is not a member of the channel chat') };
  await w.say(ADMIN, '/channel @NotAdmin');
  assert.match(w.to(ADMIN).at(-1).text, /admin/);
  await w.hub.news();
  assert.equal(w.to('@NotAdmin').length, 0);
});

test('a channel named before the introduction existed gets it, and a failed post is sent later', async () => {
  const db = sqlite();
  const w = await hubWorld({ db });
  const kv = createKv(scoped(db, 0));
  await kv.set('channel', '@TopicMailNews');
  await kv.set('channel_version', VERSION);
  w.telegram.failNext = { method: 'sendMessage', error: new TelegramError(429, 'Too Many Requests') };
  await assert.rejects(w.hub.news());
  await w.hub.news();
  await w.hub.news();
  assert.equal(w.to('@TopicMailNews').length, 5);
});

test('a channel that keeps its look still gets the posts', async () => {
  const w = await hubWorld();
  await w.say(ADMIN, '/start boss');
  w.telegram.failNext = { method: 'setChatTitle', error: new TelegramError(400, 'Bad Request: not enough rights to change chat title') };
  await w.say(ADMIN, '/channel @TopicMailNews');
  assert.equal(w.to('@TopicMailNews').length, 5);
  assert.match(w.to(ADMIN).at(-1).text, /Done.*title/s);
  assert.ok(w.telegram.calls.some((c) => c.method === 'setChatPhoto'));
});

test('the data of a bot that one person used becomes that person\'s, with nothing lost', async () => {
  const db = sqlite();
  await createTables(db);
  const before = createKv(scoped(db, 0));
  for (const [key, value] of [['owner', ADMIN], ['group', -100], ['used_code', 'boss'], ['bot', { id: 1, username: 'b' }]]) await before.set(key, value);
  await db.exec("INSERT INTO mails (user, id, address, thread, date, meta) VALUES (0, 'm1', 'a@x.org', 't', 1, '{}')");

  for (let start = 0; start < 2; start++) {
    const w = await hubWorld({ db });
    assert.equal(await w.hub.has(ADMIN), true);
    assert.equal(await w.hub.login(ADMIN), 'own');
  }
  assert.deepEqual(await db.exec('SELECT user, id FROM mails'), [{ user: ADMIN, id: 'm1' }]);
  const after = createKv(scoped(db, ADMIN));
  assert.equal(await after.get('group'), -100);
  assert.deepEqual(await after.get('bot'), { id: 1, username: 'b' });
  const w = await hubWorld({ db });
  await w.say(FRIEND, '/start boss');
  assert.equal(await w.hub.has(FRIEND), false, 'the code that was used stays used');
  assert.equal(await w.hub.has(ADMIN), true);
});

test('the button for the mini app is put in every private chat once for each version', async () => {
  const w = await hubWorld();
  const buttons = () => w.telegram.calls.filter((c) => c.method === 'setChatMenuButton');
  w.telegram.failNext = { method: 'setChatMenuButton', error: new TelegramError(500, 'later') };
  await assert.rejects(w.hub.appButton());
  assert.equal(await w.hub.appUrl(), null);
  await w.hub.appButton();
  await w.hub.appButton();
  assert.equal(buttons().length, 2);
  assert.deepEqual(buttons()[1].params, { menu_button: { type: 'web_app', text: 'Open', web_app: { url: 'https://bot.example/app/' } } });
  assert.equal(await w.hub.appUrl(), 'https://bot.example/app/');
});

test('the answer to /start names HandyLabs, and the one to /login does not', async () => {
  const w = await invited();
  const credit = /\n\n🛠 Made by <a href="https:\/\/t\.me\/handylabs_official">HandyLabs<\/a>$/;
  assert.match(w.to(FRIEND).at(-1).text, credit);
  await w.say(FRIEND, '/login');
  assert.doesNotMatch(w.to(FRIEND).at(-1).text, /HandyLabs/);
  await w.say(FRIEND, '/start');
  assert.match(w.to(FRIEND).at(-1).text, credit);
});
