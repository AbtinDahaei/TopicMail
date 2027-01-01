import test from 'node:test';
import assert from 'node:assert/strict';
import { world, BOT, CODE, GROUP, OWNER } from './helpers.js';
import { TelegramError } from '../src/core/errors.js';

const NEW = -100777;
const shared = (id) => ({ chat_shared: { request_id: 1, chat_id: id } });
const lastPrivate = (w) => w.telegram.private().at(-1);

async function claimed(group) {
  const w = await world({ fresh: true });
  if (group) w.telegram.group(NEW, group);
  await w.say(`/start ${CODE}`);
  return w;
}
const connected = async (w) => (await w.db.exec("SELECT v FROM kv WHERE k = 'group'"))[0]?.v === String(NEW);

test('the setup link makes its user the owner and offers a button that creates the right group', async () => {
  const w = await claimed();
  const guide = lastPrivate(w);
  assert.match(guide.text, /Create a New Group/);
  const button = guide.reply_markup.keyboard[0][0].request_chat;
  assert.equal(button.chat_is_channel, false);
  assert.equal(button.chat_is_forum, true);
  assert.equal(button.chat_has_username, false);
  assert.equal(button.bot_administrator_rights.can_manage_topics, true);
  const { is_anonymous: hidden, ...rights } = button.bot_administrator_rights;
  assert.equal(hidden, false);
  assert.equal(Object.keys(rights).length, 12);
  assert.ok(Object.values(rights).every(Boolean), 'the bot asks for full access at once');
  for (const [right, value] of Object.entries(button.bot_administrator_rights)) {
    if (value) assert.equal(button.user_administrator_rights[right], true, `Telegram needs the user to have ${right} too`);
  }
  assert.match(guide.text, /t\.me\/my_mail_bot\?startgroup=setup&amp;admin=manage_topics\+pin_messages\+change_info\+delete_messages\+restrict_members\+invite_users\+manage_video_chats\+promote_members/);
});

test('someone without the setup link is told how to get in, and gets nothing else', async () => {
  const w = await world({ fresh: true });
  const stranger = { from: { id: 7, first_name: 'Eve' }, chat: { id: 7, type: 'private' } };
  for (const text of ['/start', '/start wrong']) {
    await w.say(text, stranger);
    assert.match(w.telegram.messages.at(-1).text, /private[^]*npm run setup/);
    assert.equal(w.telegram.messages.at(-1).chat_id, 7);
  }
  await w.say('hello?', stranger);
  assert.equal(w.telegram.messages.length, 2);
  await w.say(`/start ${CODE}`);
  await w.say(`/start ${CODE}`, stranger);
  assert.match(w.telegram.messages.at(-1).text, /private/);
  assert.deepEqual(await w.db.exec("SELECT v FROM kv WHERE k = 'owner'"), [{ v: String(OWNER) }]);
});

/** Makes Telegram refuse the messages that `refused` picks. */
async function refuse(w, refused, code = 400) {
  const call = w.telegram.call;
  w.telegram.call = function (method, params) {
    if (refused(method, params)) throw new TelegramError(code, 'Bad Request: <not> today');
    return call.call(this, method, params);
  };
  await w.restart();
}

test('if Telegram refuses the button, the owner still gets a way to add the bot', async () => {
  const w = await world({ fresh: true });
  await refuse(w, (method, params) => params?.reply_markup?.keyboard);
  await w.say(`/start ${CODE}`);
  assert.match(lastPrivate(w).text, /make a group yourself[^]*startgroup=setup/i);
  assert.match(lastPrivate(w).text, /&lt;not&gt; today/);
});

test('when an answer keeps failing, the owner is told why', async () => {
  const w = await world({ fresh: true });
  await refuse(w, (method) => method === 'getMe', 500);
  const update = { update_id: 900, message: { message_id: 1, date: 1, from: { id: OWNER }, chat: { id: OWNER, type: 'private' }, text: `/start ${CODE}` } };
  await assert.rejects(w.app.handleUpdate(update));
  await assert.rejects(w.app.handleUpdate(update));
  assert.equal(w.telegram.private().length, 0);
  await w.app.handleUpdate(update);
  assert.match(lastPrivate(w).text, /went wrong[^]*&lt;not&gt; today/);
});

test('no mail is read before there is a group', async () => {
  const w = await claimed();
  w.gmail.add({ from: 'sara@x.org', text: 'early' });
  await w.pass(600);
  assert.equal(await w.app.nextWake(), Infinity);
  assert.equal(w.telegram.topics.size, 0);
});

test('a correct group is connected at once, the button goes away and mail starts', async () => {
  const w = await claimed({});
  await w.say(null, shared(NEW));
  assert.ok(await connected(w));
  assert.match(lastPrivate(w).text, /My mail[^]*ready/);
  assert.equal(lastPrivate(w).reply_markup.remove_keyboard, true);
  w.gmail.add({ from: 'sara@x.org', text: 'hello' });
  await w.pass(120);
  assert.ok(w.telegram.in('sara@x.org').every((m) => m.chat_id === NEW));
  assert.equal(w.telegram.in('sara@x.org').length, 2);
});

test('being added and then shared gives one success message', async () => {
  const w = await claimed({});
  await w.member(NEW);
  await w.say(null, shared(NEW));
  assert.equal(w.telegram.private().filter((m) => /ready/.test(m.text)).length, 1);
});

test('everything that is missing is listed, and fixing it connects the group', async () => {
  const w = await claimed({ is_forum: false, bot: { status: 'member', can_manage_topics: undefined }, owner: { is_anonymous: true } });
  await w.say(null, shared(NEW));
  assert.equal(await connected(w), false);
  const { text, reply_markup: markup } = lastPrivate(w);
  assert.match(text, /Topics[^]*Manage topics[^]*Remain anonymous/);
  assert.match(markup.inline_keyboard.flat().find((b) => b.url).url, /startgroup=setup&admin=manage_topics\+pin_messages\+change_info\+delete_messages\+restrict_members\+invite_users\+manage_video_chats\+promote_members/);
  await w.press('Check again');
  assert.equal(await connected(w), false);
  w.telegram.group(NEW);
  await w.press('Check again');
  assert.ok(await connected(w));
});

test('rights given in the group are noticed without tapping anything, in the same message', async () => {
  const w = await claimed({ bot: { status: 'member', can_manage_topics: undefined } });
  await w.member(NEW, { status: 'member' });
  await w.say(null, shared(NEW));
  await w.member(NEW, { status: 'member' });
  const before = w.telegram.private().length;
  w.telegram.group(NEW, { is_forum: false });
  await w.member(NEW);
  assert.equal(w.telegram.private().length, before);
  assert.doesNotMatch(lastPrivate(w).text, /Manage topics/);
  w.telegram.group(NEW);
  await w.member(NEW);
  assert.ok(await connected(w));
});

test('a group that gets a new id when topics are turned on is followed', async () => {
  for (const viaButton of [true, false]) {
    const w = await claimed();
    w.telegram.group(-55, { type: 'group', is_forum: false });
    await w.say(null, shared(-55));
    assert.match(lastPrivate(w).text, /Topics/);
    w.telegram.group(NEW);
    w.telegram.chats.get(-55).movedTo = NEW;
    if (viaButton) await w.press('Check again');
    else await w.update({ message: { message_id: 9, date: 1, from: { id: OWNER }, chat: { id: -55, type: 'group' }, migrate_to_chat_id: NEW } });
    assert.ok(await connected(w));
  }
});

const photos = (w) => w.telegram.calls.filter((c) => c.method === 'setChatPhoto');

test('a new group gets its picture once', async () => {
  const w = await claimed({});
  await w.say(null, shared(NEW));
  await w.pass(300);
  await w.restart();
  await w.pass(300);
  assert.equal(photos(w).length, 1);
  assert.equal(photos(w)[0].params.chat_id, NEW);
  const { bytes, type } = photos(w)[0].file;
  assert.equal(type, 'image/jpeg');
  assert.deepEqual([...bytes.slice(0, 3), ...bytes.slice(-2)], [0xff, 0xd8, 0xff, 0xff, 0xd9]);
});

test('the group is named once, so a later rename stays', async () => {
  const w = await claimed({});
  await w.say(null, shared(NEW));
  await w.pass(120);
  await w.member(NEW);
  await w.restart();
  await w.pass(300);
  const names = w.telegram.calls.filter((c) => c.method === 'setChatTitle').map((c) => c.params);
  assert.deepEqual(names, [{ chat_id: NEW, title: 'Inbox 📬' }]);
});

test('a picture that the owner chose is kept', async () => {
  const w = await claimed({ photo: { small_file_id: 'x' } });
  await w.say(null, shared(NEW));
  await w.pass(300);
  assert.equal(photos(w).length, 0);
});

test('in a group without full access the bot asks once for everything, and mail goes on', async () => {
  const w = await world();
  w.telegram.group(GROUP, { bot: { can_change_info: false, can_promote_members: false } });
  // An earlier version had already asked for the picture alone.
  await w.db.exec("INSERT INTO kv (user, k, v) VALUES (0, 'photo', ?)", [JSON.stringify({ group: GROUP, state: 'asked' })]);
  w.gmail.add({ from: 'sara@x.org', text: 'hello' });
  await w.pass(600);
  await w.restart();
  await w.pass(600);
  const asked = w.telegram.private().filter((m) => /full access/.test(m.text));
  assert.equal(asked.length, 1);
  assert.match(asked[0].text, /Missing: Change group info, Add new admins\./);
  assert.match(asked[0].reply_markup.inline_keyboard[0][0].url, /change_info.*promote_members/);
  assert.match(w.last('sara@x.org').text, /hello/);
  assert.equal(photos(w).length, 0);
  assert.ok(!w.telegram.calls.some((c) => c.method === 'setChatTitle'));
  w.telegram.group(GROUP);
  await w.member(GROUP);
  await w.member(GROUP);
  assert.equal(photos(w).length, 1);
  assert.equal(w.telegram.private().filter((m) => /Thank you/.test(m.text)).length, 1);
});

test('a public group is refused', async () => {
  const w = await claimed({ username: 'everyone' });
  await w.say(null, shared(NEW));
  assert.equal(await connected(w), false);
  assert.match(lastPrivate(w).text, /public/);
});

test('a group with other people needs a clear yes', async () => {
  const w = await claimed({ count: 5 });
  await w.say(null, shared(NEW));
  assert.equal(await connected(w), false);
  assert.match(lastPrivate(w).text, /3 other people[^]*read all your mail/);
  await w.press('Use it anyway');
  assert.ok(await connected(w));
});

test('a group the bot is not in is explained', async () => {
  const w = await claimed();
  await w.say(null, shared(-31337));
  assert.match(lastPrivate(w).text, /not in that group/);
});

test('a stranger cannot hand the bot a group', async () => {
  const w = await claimed({});
  await w.member(NEW, { from: 7 });
  assert.equal(await connected(w), false);
  assert.ok(w.telegram.calls.some((c) => c.method === 'leaveChat' && c.params.chat_id === NEW));
});

test('when the rights are taken away, mail waits and nothing is lost', async () => {
  const w = await world();
  await w.pass(5);
  w.telegram.group(GROUP, { bot: { can_manage_topics: false } });
  await w.member(GROUP, { can_manage_topics: false });
  assert.match(lastPrivate(w).text, /Manage topics/);
  w.gmail.add({ from: 'sara@x.org', text: 'waiting mail' });
  await w.pass(3600);
  assert.equal(w.telegram.topics.size, 0);
  w.telegram.group(GROUP);
  await w.member(GROUP);
  await w.pass(120);
  assert.match(w.last('sara@x.org').text, /waiting mail/);
});

test('a group that disappears without notice is reported once and no mail is dropped', async () => {
  const w = await world();
  await w.pass(5);
  w.telegram.chats.delete(GROUP);
  const call = w.telegram.call;
  w.telegram.call = function (method, params) {
    if (params.chat_id === GROUP && !/^getChat/.test(method)) throw new TelegramError(403, 'Forbidden: bot was kicked from the supergroup chat');
    return call.call(this, method, params);
  };
  await w.restart();
  w.gmail.add({ from: 'sara@x.org', text: 'keep me' });
  await w.pass(7200);
  assert.equal(w.telegram.private().length, 1);
  assert.equal((await w.db.exec('SELECT * FROM inbox')).length, 1);
});

test('/connect moves to another group, and topics are made again there', async () => {
  const w = await world();
  await w.pass(5);
  w.gmail.add({ from: 'sara@x.org', text: 'one' });
  await w.pass(120);
  w.telegram.group(NEW);
  await w.say('hello?');
  assert.match(lastPrivate(w).text, /My mail[^]*\/connect/);
  await w.say('/connect');
  assert.ok(lastPrivate(w).reply_markup.keyboard);
  await w.say(null, shared(NEW));
  w.gmail.add({ from: 'sara@x.org', text: 'two' });
  await w.pass(180);
  assert.equal(w.telegram.messages.find((m) => /two/.test(m.text)).chat_id, NEW);
  assert.ok(w.telegram.calls.some((c) => c.method === 'leaveChat' && c.params.chat_id === GROUP));
  assert.equal(w.telegram.topics.size, 2);
});

test('running the setup again gives a new link that works, and keeps the group', async () => {
  const w = await world({ code: 'second-code' });
  await w.say('/start second-code');
  assert.match(lastPrivate(w).text, /My mail/);
  assert.equal(lastPrivate(w).reply_markup?.keyboard, undefined);
});
void BOT;

test('somebody who is connected sees who makes TopicMail when they write /start, and not otherwise', async () => {
  const w = await world();
  await w.say('/start');
  assert.match(lastPrivate(w).text, /works in [^]*🛠 Made by <a href="https:\/\/t\.me\/handylabs_official">HandyLabs<\/a>$/);
  await w.say('hello');
  assert.match(lastPrivate(w).text, /works in/);
  assert.doesNotMatch(lastPrivate(w).text, /HandyLabs/);
});
