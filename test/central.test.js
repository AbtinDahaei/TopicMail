// The shared Worker in Cloudflare's own runtime, with two people who each have their own Gmail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertV4MiniflareOptions, Miniflare, Response } from 'miniflare';
import { FakeGmail, FakeTelegram, initData, OWNER } from './helpers.js';

const FRIEND = 77;
const SECRETS = {
  TELEGRAM_TOKEN: '1:abc', WEBHOOK_SECRET: 'hook-secret', SETUP_CODE: 'boss',
  // The owner's own login, as the setup of a bot for one person leaves it.
  GOOGLE_CLIENT_ID: 'own', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'owners',
  // What inviting people adds.
  WEB_CLIENT_ID: 'web', WEB_CLIENT_SECRET: 's', TOKEN_KEY: Buffer.alloc(32, 7).toString('base64'),
};

async function until(check, what) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting for ${what}`);
}

/** One Gmail account for each person, found by the tokens that the Worker sends. */
function accounts() {
  const clock = { get now() { return Date.now(); } };
  const of = {};
  for (const id of [OWNER, FRIEND]) {
    of[id] = new FakeGmail(clock);
    of[id].access = `access-${id}`;
    of[id].me = `user${id}@example.com`;
  }
  const find = (authorization, body) => {
    const id = /access-(\d+)/.exec(authorization ?? '')?.[1] ?? /code(\d+)/.exec(body)?.[1];
    return of[id] ?? of[OWNER];
  };
  return { of, find };
}

async function start(t, secrets = SECRETS) {
  const dir = mkdtempSync(join(tmpdir(), 'topicmail-'));
  execFileSync('npx', ['wrangler', 'deploy', '--dry-run', '--outdir', dir], { stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  const telegram = new FakeTelegram();
  const gmail = accounts();
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [{ type: 'ESModule', path: 'worker.js', contents: readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.js'))), 'utf8') }],
    compatibilityDate: '2026-12-01',
    durableObjects: { MAILBOX: { className: 'Mailbox', useSQLite: true }, CLOCK: { className: 'Clock', useSQLite: true } },
    bindings: secrets,
    outboundService: async (request) => {
      const url = new URL(request.url);
      if (url.hostname !== 'api.telegram.org') {
        const body = await request.text();
        const authorization = request.headers.get('authorization');
        const reply = await gmail.find(authorization, body).http(request.url, { headers: { Authorization: authorization }, body });
        return Response.json(await reply.json(), { status: reply.status });
      }
      const method = url.pathname.replace('/bot1:abc/', '');
      if (request.headers.get('content-type').startsWith('multipart/form-data')) return Response.json({ ok: true, result: { message_id: 1 } });
      try {
        return Response.json({ ok: true, result: await telegram.call(method, await request.json()) });
      } catch (error) {
        return Response.json({ ok: false, error_code: error.code, description: error.message }, { status: error.code });
      }
    },
  }));
  t.after(async () => {
    await mf.dispose();
    rmSync(dir, { recursive: true });
  });
  let updateId = 1;
  const post = async (update) => {
    const response = await mf.dispatchFetch('https://hub.example/telegram', {
      method: 'POST', body: JSON.stringify({ update_id: updateId++, ...update }), headers: { 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
    });
    assert.equal(response.status, 200);
  };
  const to = (id) => telegram.messages.filter((m) => m.chat_id === id);
  const say = (id, text, extra = {}) => post({ message: { message_id: updateId, date: 1, from: { id, first_name: `U${id}` }, chat: { id, type: 'private' }, text, ...extra } });
  const link = (id) => new URL(to(id).findLast((m) => m.reply_markup?.inline_keyboard?.[0][0].url?.includes('accounts.google')).reply_markup.inline_keyboard[0][0].url);
  /** Logs in at Google and taps through to Telegram, then makes the person's group. */
  const connect = async (id, group) => {
    const page = await mf.dispatchFetch(`https://hub.example/google/callback?state=${link(id).searchParams.get('state')}&code=code${id}`);
    assert.equal(page.status, 200);
    await say(id, `/start ${/start=(ok_[\w-]+)/.exec(await page.text())[1]}`);
    telegram.group(group);
    telegram.chats.get(group).members.set(id, { status: 'creator', is_anonymous: false });
    await say(id, undefined, { chat_shared: { request_id: 1, chat_id: group } });
  };
  return { mf, telegram, gmail: gmail.of, post, say, to, connect };
}

test('two people connect their own Gmail, and each sees only their own mail', async (t) => {
  const w = await start(t);
  w.gmail[OWNER].add({ from: 'Sara <sara@x.org>', text: 'for the first' });
  w.gmail[FRIEND].add({ from: 'Omid <omid@x.org>', text: 'for the second' });
  assert.equal((await w.mf.dispatchFetch('https://hub.example/')).status, 200);
  assert.match(await (await w.mf.dispatchFetch('https://hub.example/privacy')).text(), /Limited Use/);

  // The owner needs no Google login in the browser: the bot already has theirs.
  await w.say(OWNER, '/start boss');
  w.telegram.group(-1001);
  await w.say(OWNER, undefined, { chat_shared: { request_id: 1, chat_id: -1001 } });
  await w.say(FRIEND, '/start');
  await w.connect(FRIEND, -1002);

  const inGroup = (id) => w.to(id).map((m) => m.text).join('\n');
  await until(() => /for the first/.test(inGroup(-1001)) && /for the second/.test(inGroup(-1002)), 'both mails');
  assert.doesNotMatch(inGroup(-1001), /for the second/);
  assert.doesNotMatch(inGroup(-1002), /for the first/);

  // Logging out ends that login and frees the place; the other person goes on.
  await w.say(FRIEND, '/logout');
  const ask = w.to(FRIEND).at(-1);
  assert.match(ask.text, /send \/start/);
  await w.post({ callback_query: { id: 'q', from: { id: FRIEND }, data: ask.reply_markup.inline_keyboard[0][0].callback_data, message: { message_id: ask.message_id, chat: { id: FRIEND, type: 'private' } } } });
  assert.deepEqual(w.gmail[FRIEND].revoked, [`refresh-code${FRIEND}`]);
  assert.deepEqual(w.gmail[OWNER].revoked, []);
  await w.say(FRIEND, '/status');
  assert.match(w.to(FRIEND).at(-1).text, /send \/start/);
  await w.say(OWNER, '/status');
  assert.match(w.to(OWNER).at(-1).text, /user42@example\.com/);
  await w.say(OWNER, '/users');
  assert.match(w.to(OWNER).at(-1).text, /1 of 100/);
});

test('somebody who has not connected cannot use the bot', async (t) => {
  const w = await start(t);
  await w.say(5, 'hello');
  assert.match(w.to(5).at(-1).text, /send \/start/);
  await w.post({ my_chat_member: { chat: { id: -5, type: 'supergroup' }, from: { id: 5 }, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member' } } });
  assert.equal(w.telegram.calls.at(-1).method, 'leaveChat');
  const refused = await w.mf.dispatchFetch('https://hub.example/telegram', { method: 'POST', body: '{}', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'no' } });
  assert.equal(refused.status, 404);
  assert.equal((await w.mf.dispatchFetch('https://hub.example/google/callback?state=x&code=y')).status, 400);
});

test('the mini app answers whoever Telegram signed for, with their own data only', async (t) => {
  const w = await start(t);
  w.gmail[OWNER].add({ from: 'Sara <sara@x.org>', text: 'for the first' });
  w.gmail[FRIEND].add({ from: 'Omid <omid@x.org>', text: 'for the second' });
  await w.say(OWNER, '/start boss');
  w.telegram.group(-1001);
  await w.say(OWNER, undefined, { chat_shared: { request_id: 1, chat_id: -1001 } });
  const request = (signed, body) => w.mf.dispatchFetch('https://hub.example/app/api', { method: 'POST', headers: { 'X-Telegram-Init-Data': signed }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const ask = async (id, action, params) => {
    const response = await request(initData({ id, first_name: `U${id}` }), { action, ...params });
    return { status: response.status, ...await response.json() };
  };

  // Somebody new gets the login in the chat, and nothing else.
  assert.deepEqual(await ask(FRIEND, 'state'), { status: 200, new: true, maker: 'https://t.me/handylabs_official' });
  assert.deepEqual(await ask(FRIEND, 'logout'), { status: 200, new: true, maker: 'https://t.me/handylabs_official' });
  await ask(FRIEND, 'login');
  await w.connect(FRIEND, -1002);
  await until(() => w.to(-1001).some((m) => /for the first/.test(m.text)) && w.to(-1002).some((m) => /for the second/.test(m.text)), 'both mails');

  const [first, second] = [await ask(OWNER, 'state', { offset: 0 }), await ask(FRIEND, 'state', { offset: 0 })];
  assert.equal(first.address, 'user42@example.com');
  assert.equal(first.hosted, false);
  assert.deepEqual(first.senders.map((s) => s.address), ['sara@x.org']);
  assert.equal(second.address, 'user77@example.com');
  assert.equal(second.hosted, true);
  assert.deepEqual(second.senders.map((s) => s.address), ['omid@x.org']);
  // Naming somebody else's sender, or somebody else, changes nothing.
  assert.match((await ask(FRIEND, 'sender', { address: 'sara@x.org' })).error, /changed/);
  assert.equal((await ask(FRIEND, 'set', { name: 'undo', value: 300, user: OWNER, id: OWNER })).settings.undo, 300);
  assert.equal((await ask(OWNER, 'state')).settings.undo, 30);

  // Without Telegram's fresh signature for this bot nobody gets in.
  const user = { id: OWNER };
  const forged = new URLSearchParams(initData({ id: FRIEND }));
  forged.set('user', JSON.stringify(user));
  for (const signed of ['', 'hash=', 'x', forged.toString(), initData(user, { token: '2:other' }), initData(user, { at: Date.now() - 25 * 60 * 60_000 }), initData(user, { auth_date: '' }), initData({ id: '42' }), initData(null)]) {
    const response = await request(signed, { action: 'state' });
    assert.equal(response.status, 401, signed);
    assert.doesNotMatch(await response.text(), /user42/);
  }
  for (const body of ['', '{', 'null', '[]', '{"action":5}', '{"action":"constructor"}', JSON.stringify({ action: 'state', x: 'x'.repeat(20_000) })]) {
    assert.equal((await request(initData(user), body)).status, 400, body.slice(0, 40));
  }
  assert.equal((await ask(OWNER, 'login')).status, 400);

  await ask(FRIEND, 'logout');
  assert.deepEqual(await ask(FRIEND, 'state'), { status: 200, new: true, maker: 'https://t.me/handylabs_official' });
  assert.deepEqual(w.gmail[FRIEND].revoked, [`refresh-code${FRIEND}`]);
  assert.equal((await ask(OWNER, 'state')).senders.length, 1);
});
