import assert from 'node:assert/strict';
// Stand-ins for Telegram and Gmail that keep state and enforce the real limits
// the app has to respect.
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/core/app.js';
import { TelegramError } from '../src/core/errors.js';

export const GROUP = -100123;
export const OWNER = 42;
export const BOT = 1;
export const CODE = 'setup-code';
const FULL = Object.fromEntries(['manage_topics', 'pin_messages', 'change_info', 'delete_messages', 'restrict_members', 'invite_users', 'manage_video_chats', 'promote_members'].map((right) => [`can_${right}`, true]));
const START = Date.UTC(2026, 11, 26, 9, 0, 0);
const b64url = (value) => Buffer.from(value).toString('base64url');

export function sqlite() {
  const sql = new DatabaseSync(':memory:');
  return {
    async exec(query, params = []) {
      return sql.prepare(query).all(...params).map((row) => ({ ...row }));
    },
  };
}

export class FakeTelegram {
  constructor() {
    this.nextId = 1000;
    this.topics = new Map();
    this.messages = [];
    this.pins = [];
    this.webhook = { url: 'https://bot.example/telegram', allowed_updates: ['message', 'callback_query'] };
    this.reactions = new Map();
    this.calls = [];
    this.files = new Map();
    this.failNext = null;
    this.down = false;
    this.chats = new Map();
  }
  /** A group as Telegram describes it. By default everything is as TopicMail needs it. */
  group(id, { bot = {}, owner = {}, count = 2, ...chat } = {}) {
    this.chats.set(id, {
      chat: { id, type: 'supergroup', title: 'My mail', is_forum: true, ...chat }, count,
      members: new Map([
        [BOT, { status: 'administrator', ...FULL, ...bot }],
        [OWNER, { status: 'creator', is_anonymous: false, ...owner }],
      ]),
    });
  }
  async call(method, params = {}) {
    if (this.down) throw new Error('Telegram is down');
    this.calls.push({ method, params });
    if (this.failNext?.method === method) {
      const { error } = this.failNext;
      this.failNext = null;
      throw error;
    }
    if (method === 'getWebhookInfo') return { ...this.webhook };
    if (method === 'setWebhook') this.webhook = params;
    if (method === 'getMe') return { id: BOT, username: 'my_mail_bot' };
    if (/^getChat/.test(method)) {
      const found = this.chats.get(params.chat_id);
      if (!found) throw new TelegramError(400, 'Bad Request: chat not found');
      if (found.movedTo) throw new TelegramError(400, 'Bad Request: group chat was upgraded to a supergroup chat', undefined, found.movedTo);
      return { getChat: found.chat, getChatMemberCount: found.count, getChatMember: found.members.get(params.user_id) }[method];
    }
    if (method === 'createForumTopic') {
      if (params.name.length < 1 || params.name.length > 128) throw new TelegramError(400, 'Bad Request: invalid topic name');
      const id = this.nextId++;
      this.topics.set(id, params.name);
      return { message_thread_id: id, name: params.name };
    }
    if (method === 'sendMessage') {
      const visible = params.text.replace(/<[^>]+>/g, '').replace(/&(lt|gt|amp|quot);/g, '.');
      if (!visible.trim()) throw new TelegramError(400, 'Bad Request: message text is empty');
      // Telegram limits the links and formatting of one message to about 9500 characters together.
      if ([...params.text.matchAll(/ href="([^"]*)"/g)].reduce((sum, [, href]) => sum + href.length, 0) > 9500) throw new TelegramError(400, 'Bad Request: ENTITIES_TOO_LONG');
      if (visible.length > 4096) throw new TelegramError(400, 'Bad Request: message is too long');
      return this.post(method, params);
    }
    if (method === 'editMessageText') {
      const message = this.messages.find((m) => m.message_id === params.message_id);
      if (!message) throw new TelegramError(400, 'Bad Request: message to edit not found');
      Object.assign(message, { text: params.text, reply_markup: params.reply_markup });
      return message;
    }
    if (/^(close|reopen)ForumTopic$/.test(method) && !this.topics.has(params.message_thread_id)) {
      throw new TelegramError(400, 'Bad Request: message thread not found');
    }
    if (method === 'pinChatMessage') this.pins.push(params.message_id);
    if (method === 'setMessageReaction') this.reactions.set(params.message_id, params.reaction.map((r) => r.emoji).join(''));
    if (method === 'deleteMessage') {
      const at = this.messages.findIndex((m) => m.message_id === params.message_id);
      if (at < 0) throw new TelegramError(400, 'Bad Request: message to delete not found');
      this.messages.splice(at, 1);
    }
    return true;
  }
  async upload(method, params, field, file) {
    this.calls.push({ method, params, file });
    if (method === 'setChatPhoto') return true;
    if (method === 'editMessageMedia') {
      const message = this.messages.find((m) => m.message_id === params.message_id);
      if (!message) throw new TelegramError(400, 'Bad Request: message to edit not found');
      const { media, caption } = JSON.parse(params.media);
      assert.equal(media, `attach://${field}`);
      return Object.assign(message, { text: caption, file });
    }
    return this.post(method, { ...params, file });
  }
  post(method, params) {
    if (params.message_thread_id && !this.topics.has(params.message_thread_id)) {
      throw new TelegramError(400, 'Bad Request: message thread not found');
    }
    const target = this.messages.find((m) => m.message_id === params.reply_parameters?.message_id);
    if (target && target.message_thread_id !== params.message_thread_id) throw new TelegramError(400, 'Bad Request: message to be replied is in another topic');
    const message = { method, message_id: this.nextId++, ...params };
    this.messages.push(message);
    return message;
  }
  async download(fileId) {
    if (!this.files.has(fileId)) throw new TelegramError(400, 'Bad Request: file not found');
    return this.files.get(fileId);
  }
  topicId(name) {
    return [...this.topics].find(([, value]) => value === name)?.[0];
  }
  in(name) {
    const id = this.topicId(name);
    return this.messages.filter((m) => m.message_thread_id === id);
  }
  general() {
    return this.messages.filter((m) => m.chat_id === GROUP && !m.message_thread_id);
  }
  private() {
    return this.messages.filter((m) => m.chat_id === OWNER);
  }
}

export class FakeGmail {
  constructor(clock) {
    this.clock = clock;
    this.me = 'abtin@example.com';
    this.mails = [];
    this.history = [];
    this.historyId = 100;
    this.oldestHistory = 0;
    this.sent = [];
    this.nextId = 1;
    this.tokenOk = true;
    this.revoked = [];
    this.exchanges = [];
    this.granted = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send';
    this.modified = [];
    this.labels = [];
    this.labelsStatus = 200;
    this.labelRequests = 0;
    this.modifyStatus = 200;
    this.icons = new Map();
    this.iconRequests = [];
    this.contacts = [];
    this.photos = new Map();
    this.contactsStatus = 200;
    this.contactRequests = 0;
    this.revokeStatus = 200;
    this.access = 'access';
    this.sendStatus = 200;
    this.attachments = new Map();
  }
  add({ from, to = this.me, cc, replyTo, subject = 'Hello', text, html, thread, labels = ['INBOX', 'UNREAD'], files = [], date, headers = {} }) {
    const id = `m${this.nextId++}`;
    const list = [
      ['From', from], ['To', to], ['Subject', subject], ['Message-ID', `<${id}@mail>`],
      ...(cc ? [['Cc', cc]] : []), ...(replyTo ? [['Reply-To', replyTo]] : []), ...Object.entries(headers),
    ].map(([name, value]) => ({ name, value }));
    const parts = [];
    if (text !== undefined) parts.push({ mimeType: 'text/plain', filename: '', headers: [], body: { size: text.length, data: b64url(text) } });
    if (html !== undefined) parts.push({ mimeType: 'text/html', filename: '', headers: [], body: { size: html.length, data: b64url(html) } });
    for (const file of files) {
      const attachmentId = `a${this.attachments.size + 1}`;
      this.attachments.set(attachmentId, file.bytes ?? Buffer.from('x'));
      parts.push({
        mimeType: file.type, filename: file.name,
        headers: [{ name: 'Content-Disposition', value: file.inline ? 'inline' : 'attachment' }],
        body: { size: file.size ?? file.bytes.length, attachmentId },
      });
    }
    const mail = {
      id, threadId: thread ?? `t-${id}`, labelIds: labels, internalDate: String(date ?? this.clock.now),
      payload: { mimeType: 'multipart/mixed', filename: '', headers: list, body: { size: 0 }, parts },
    };
    this.mails.push(mail);
    this.history.push({ id: String(++this.historyId), messagesAdded: [{ message: { id, threadId: mail.threadId, labelIds: labels } }] });
    return mail;
  }
  http = async (url, init = {}) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const reply = (status, body) => ({ status, ok: status < 300, json: async () => body, text: async () => JSON.stringify(body) });
    if (hostname === 'people.googleapis.com') {
      this.contactRequests++;
      if (this.contactsStatus !== 200) return reply(this.contactsStatus, { error: { message: 'Request had insufficient authentication scopes.' } });
      return reply(200, { connections: this.contacts.map(([email, url, isDefault]) => ({ emailAddresses: [{ value: email }], photos: [{ url, default: isDefault }] })) });
    }
    if (hostname === 'lh3.googleusercontent.com') {
      const bytes = this.photos.get(pathname);
      return { status: bytes ? 200 : 404, ok: Boolean(bytes), arrayBuffer: async () => bytes.slice().buffer, json: async () => ({}), text: async () => '' };
    }
    if (hostname === 'www.google.com' && pathname === '/s2/favicons') {
      const domain = searchParams.get('domain');
      this.iconRequests.push(domain);
      const bytes = this.icons.get(domain);
      return { status: bytes ? 200 : 404, ok: Boolean(bytes), arrayBuffer: async () => bytes.slice().buffer, json: async () => ({}), text: async () => '' };
    }
    if (hostname === 'oauth2.googleapis.com') {
      if (pathname === '/revoke') {
        this.revoked.push(new URLSearchParams(init.body).get('token'));
        return reply(this.revokeStatus, this.revokeStatus === 200 ? {} : { error: 'invalid_token' });
      }
      const asked = new URLSearchParams(init.body);
      if (asked.get('grant_type') === 'authorization_code') {
        this.exchanges.push(Object.fromEntries(asked));
        return asked.get('code') === 'bad' ? reply(400, { error: 'invalid_grant' })
          : reply(200, { access_token: this.access, expires_in: 3600, refresh_token: `refresh-${asked.get('code')}`, scope: this.granted });
      }
      return this.tokenOk ? reply(200, { access_token: this.access, expires_in: 3600, ...(this.scope ? { scope: this.scope } : {}) }) : reply(400, { error: 'invalid_grant' });
    }
    if (init.headers?.Authorization !== `Bearer ${this.access}`) return reply(401, { error: { message: 'no token' } });
    const path = pathname.replace('/gmail/v1/users/me/', '');
    if (path === 'profile') return reply(200, { emailAddress: this.me, historyId: String(this.historyId) });
    if (path === 'labels') {
      this.labelRequests++;
      return this.labelsStatus === 200 ? reply(200, { labels: this.labels }) : reply(this.labelsStatus, { error: { message: 'Backend Error' } });
    }
    if (path === 'messages') {
      const q = searchParams.get('q');
      const after = /after:(\d+)/.exec(q);
      const since = after ? Number(after[1]) * 1000 : this.clock.now - 7 * 864e5;
      const messages = this.mails.filter((m) => Number(m.internalDate) >= since && !m.labelIds.includes('SPAM'))
        .map(({ id, threadId }) => ({ id, threadId })).reverse();
      return reply(200, { messages });
    }
    if (path === 'history') {
      const start = Number(searchParams.get('startHistoryId'));
      if (start < this.oldestHistory) return reply(404, { error: { message: 'gone' } });
      return reply(200, { history: this.history.filter((h) => Number(h.id) > start), historyId: String(this.historyId) });
    }
    if (path === 'messages/send') {
      if (this.sendStatus === 'network') throw new Error('connection reset');
      if (this.sendStatus !== 200) return reply(this.sendStatus, { error: { message: 'refused' } });
      const body = JSON.parse(init.body);
      const raw = Buffer.from(body.raw, 'base64url').toString();
      const header = (name) => new RegExp(`^${name}: (.*)$`, 'mi').exec(raw)?.[1];
      const mail = this.add({ from: this.me, to: header('To'), cc: header('Cc'), subject: header('Subject'), text: 'sent', thread: body.threadId, labels: ['SENT'] });
      this.sent.push({ raw, threadId: body.threadId, id: mail.id, to: header('To'), cc: header('Cc'), header, body: mailBody(raw) });
      return reply(200, { id: mail.id, threadId: mail.threadId, labelIds: ['SENT'] });
    }
    const modify = /^messages\/(\w+)\/modify$/.exec(path);
    if (modify) {
      if (this.modifyStatus !== 200) return reply(this.modifyStatus, { error: { message: 'Request had insufficient authentication scopes.' } });
      this.modified.push({ id: modify[1], ...JSON.parse(init.body) });
      return reply(200, { id: modify[1] });
    }
    const attachment = /^messages\/\w+\/attachments\/(\w+)$/.exec(path);
    if (attachment) return reply(200, { data: Buffer.from(this.attachments.get(attachment[1])).toString('base64url') });
    const mail = this.mails.find((m) => path === `messages/${m.id}`);
    return mail ? reply(200, mail) : reply(404, { error: { message: 'not found' } });
  };
}

function mailBody(raw) {
  const text = /Content-Type: text\/plain[^]*?\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(raw);
  return Buffer.from(text[1], 'base64').toString();
}

export async function world(options = {}) {
  const clock = { now: START };
  const telegram = new FakeTelegram();
  const gmail = new FakeGmail(clock);
  const db = sqlite();
  options.before?.({ gmail, telegram, clock });
  const make = () => createApp({
    config: { webhookSecret: 'hook-secret', setupCode: options.code ?? CODE, clientId: 'c', clientSecret: 's', refreshToken: 'r' },
    db, telegram, http: gmail.http, now: () => clock.now, log: process.env.LOG ? console.error : () => {},
  });
  const w = { clock, telegram, gmail, db, app: make(), updateId: 1 };
  await w.app.init();
  telegram.group(GROUP);
  if (!options.fresh) {
    for (const [key, value] of [['owner', OWNER], ['group', GROUP], ['used_code', CODE]]) {
      await db.exec('INSERT INTO kv (user, k, v) VALUES (0, ?, ?)', [key, JSON.stringify(value)]);
    }
  }
  w.restart = async () => { w.app = make(); await w.app.init(); };
  // Runs every wake-up the app asks for during the given number of seconds.
  w.pass = async (seconds) => {
    const end = clock.now + seconds * 1000;
    for (let i = 0; i < 500; i++) {
      const next = await w.app.nextWake();
      if (next > end) break;
      clock.now = Math.max(clock.now, next);
      await w.app.tick();
    }
    clock.now = end;
  };
  w.update = (update) => w.app.handleUpdate({ update_id: w.updateId++, ...update });
  w.write = async (topic, text, extra = {}) => {
    const message = {
      message_id: telegram.nextId++, date: Math.floor(clock.now / 1000), from: { id: OWNER },
      chat: { id: GROUP, type: 'supergroup' }, message_thread_id: telegram.topicId(topic), ...(text === null ? {} : { text }), ...extra,
    };
    await w.update({ message });
    return message;
  };
  w.tap = async (message, label, from = OWNER) => {
    const button = message.reply_markup.inline_keyboard.flat().find((b) => b.text.startsWith(label));
    if (!button) throw new Error(`No button "${label}"`);
    await w.update({ callback_query: { id: 'q', from: { id: from }, data: button.callback_data, message: { message_id: message.message_id, chat: { id: GROUP } } } });
  };
  /** Taps the newest button with this label in a topic, whichever message it is on. */
  w.choose = (topic, label) => {
    const has = (m) => m.reply_markup?.inline_keyboard?.flat().some((b) => b.callback_data && b.text.startsWith(label));
    const message = telegram.in(topic).findLast(has);
    if (!message) throw new Error(`No button "${label}" in ${topic}`);
    return w.tap(message, label);
  };
  w.say = (text, extra = {}) => w.update({
    message: { message_id: telegram.nextId++, date: Math.floor(clock.now / 1000), from: { id: OWNER, first_name: 'Abtin' }, chat: { id: OWNER, type: 'private' }, ...(text ? { text } : {}), ...extra },
  });
  // What Telegram reports when the bot is added to a group or its rights change there.
  w.member = (chatId, { from = OWNER, ...member } = {}) => w.update({
    my_chat_member: { chat: { id: chatId, type: 'supergroup' }, from: { id: from }, new_chat_member: { status: 'administrator', ...member } },
  });
  w.press = async (label) => {
    const message = telegram.private().findLast((m) => m.reply_markup?.inline_keyboard?.flat().some((b) => b.text === label));
    if (!message) throw new Error(`No button "${label}"`);
    const { callback_data: data } = message.reply_markup.inline_keyboard.flat().find((b) => b.text === label);
    await w.update({ callback_query: { id: 'q', from: { id: OWNER }, data, message: { message_id: message.message_id, chat: { id: OWNER } } } });
  };
  w.last = (topic) => telegram.in(topic).at(-1);
  return w;
}

/** What Telegram gives an app about the person who opened it. */
export function initData(user, { token = '1:abc', at = Date.now(), ...more } = {}) {
  const fields = { auth_date: String(Math.floor(at / 1000)), query_id: 'q', user: JSON.stringify(user), ...more };
  const text = Object.entries(fields).map(([key, value]) => `${key}=${value}`).sort().join('\n');
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', key).update(text).digest('hex') }).toString();
}
