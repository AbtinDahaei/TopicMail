import { RELEASES, VERSION, newer } from './changelog.js';
import { escapeHtml } from './format.js';
import { isAccessLost, TelegramError } from './errors.js';
import { groupPhoto } from './photo.js';
import { report } from './settings.js';
import { how } from './how.js';
import { MADE_BY } from './maker.js';

const MINUTE = 60_000;
const COMMANDS = [
  { command: 'new', description: 'Start a new conversation: /new Subject' },
  { command: 'merge', description: 'Join this topic with another one' },
  { command: 'split', description: 'Give a sender here its own topic' },
  { command: 'help', description: 'How to answer email here' },
];
/** Everything that Telegram lets an admin of a group do. Only "Manage topics" is needed for mail to arrive. */
const RIGHTS = {
  manage_topics: 'Manage topics', pin_messages: 'Pin messages', change_info: 'Change group info', delete_messages: 'Delete messages',
  restrict_members: 'Ban users', invite_users: 'Add users', manage_video_chats: 'Manage video chats', promote_members: 'Add new admins',
};
const PRIVATE_COMMANDS = [
  { command: 'connect', description: 'Choose the group for your mail' },
  { command: 'settings', description: 'Time to undo, how often to look for mail, and more' },
  { command: 'good', description: 'Good words to mark ✅ in your mail' },
  { command: 'bad', description: 'Bad words to mark ❌ in your mail' },
  { command: 'status', description: 'Account, last look for mail and version' },
  { command: 'logout', description: 'Disconnect Gmail and delete the stored data' },
];
/** What Telegram has to deliver to the bot. */
export const UPDATES = ['message', 'edited_message', 'callback_query', 'my_chat_member', 'message_reaction'];
const GROUP_NAME = 'Inbox 📬';
const STORIES = ['post_stories', 'edit_stories', 'delete_stories'];
const ADMIN = `admin=${[...Object.keys(RIGHTS), ...STORIES].join('+')}`;
/** Telegram's rule: the user needs every right that the bot is given. Who makes a group has them all. */
const FULL_ACCESS = {
  is_anonymous: false, can_manage_chat: true, ...Object.fromEntries([...Object.keys(RIGHTS), ...STORIES].map((right) => [`can_${right}`, true])),
};
const missing = (member) => Object.keys(RIGHTS).filter((right) => !member[`can_${right}`]).map((right) => RIGHTS[right]);

/** Helps the owner make a group in the private chat with the bot, and watches that it stays usable. */
export function createSetup({ call, upload, revoke, db, kv, config, settings, words, now, log }) {
  const say = async (html, reply_markup) => call('sendMessage', {
    chat_id: await kv.get('owner'), text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}),
  });
  const commands = [
    ...(config.hosted ? [{ command: 'login', description: 'Connect Gmail again' }] : []),
    ...PRIVATE_COMMANDS,
    ...(config.admin ? [{ command: 'users', description: 'Who uses this bot' }, { command: 'report', description: 'Connected accounts' }, { command: 'channel', description: 'Post news to your channel' }] : []),
  ];
  const optional = (promise) => promise.catch((error) => log(`setup: ${error.message}`));

  async function bot() {
    const known = await kv.get('bot');
    if (known) return known;
    const { id, username } = await call('getMe');
    await kv.set('bot', { id, username });
    return { id, username };
  }
  const addLink = async () => `https://t.me/${(await bot()).username}?startgroup=setup&${ADMIN}`;
  const groupLink = (id) => `https://t.me/c/${String(id).replace(/^-100/, '')}/1`;

  const manual = async () => `make a group yourself, turn on Topics in its settings, and <a href="${escapeHtml(await addLink())}">add me to it as an admin</a>.`;

  async function guide(hello = '') {
    await kv.set('choosing', true);
    const button = {
      text: 'Create my mail group',
      request_chat: {
        request_id: 1, chat_is_channel: false, chat_is_forum: true, chat_has_username: false,
        user_administrator_rights: FULL_ACCESS, bot_administrator_rights: FULL_ACCESS,
      },
    };
    const byHand = await manual();
    try {
      await say(
        `${hello}TopicMail needs a private group with only you and me in it.\n\n`
        + '1. Tap <b>Create my mail group</b> below.\n'
        + `2. Choose <b>Create a New Group for This</b>, type any name and confirm. Telegram turns on topics and gives me full access to the group. I then name it <b>${GROUP_NAME}</b>.\n\n`
        + 'I check everything and tell you if something is missing.\n\n'
        + `<i>If the button doesn't work, ${byHand}</i>`,
        { keyboard: [[button]], resize_keyboard: true, one_time_keyboard: true });
    } catch (error) {
      if (error.code !== 400) throw error;
      log(`setup: ${error.message}`);
      await say(`${hello}TopicMail needs a private group with only you and me in it. Please ${byHand}\n\n`
        + `<i>Telegram refused my button that does this for you: ${escapeHtml(error.message)}</i>`);
    }
  }

  /** Looks at a group and lists what still has to change, in words the owner can act on. */
  async function inspect(id) {
    const me = await bot();
    let chat;
    let mine;
    try {
      chat = await call('getChat', { chat_id: id });
      mine = await call('getChatMember', { chat_id: id, user_id: me.id });
    } catch (error) {
      if (error.migrateTo) return inspect(error.migrateTo);
      if (error.code !== 400 && error.code !== 403) throw error;
      mine = { status: 'left' };
    }
    if (['left', 'kicked'].includes(mine.status)) return { id, title: chat?.title, problems: ['I am not in that group. Add me with the button below.'], needsRights: true };
    const owner = await call('getChatMember', { chat_id: id, user_id: await kv.get('owner') }).catch((error) => {
      if (error.code !== 400) throw error;
      return {};
    });
    const canWork = mine.status === 'administrator' && Boolean(mine.can_manage_topics);
    const problems = [];
    if (chat.username) problems.push('This group is public, so anyone could read your mail. Make it <b>private</b> in the group settings.');
    if (!chat.is_forum) problems.push('Turn on <b>Topics</b>: open the group, tap its name, then Edit.');
    if (!canWork) problems.push('Make me an admin with the right <b>Manage topics</b>. The button below does it.');
    if (owner.is_anonymous) problems.push('Turn off <b>Remain anonymous</b> in your own admin rights, so I can see that it is you who writes.');
    const others = problems.length ? 0 : (await call('getChatMemberCount', { chat_id: id })) - 2;
    return { id, title: chat.title, problems, needsRights: !canWork, others };
  }

  /** Keeps one message up to date while the owner fixes things, and sends a new one when they asked. */
  async function note(html, buttons, asked) {
    const last = await kv.get('setup_note');
    if (last && !asked) {
      if (last.html === html) return;
      try {
        await call('editMessageText', {
          chat_id: await kv.get('owner'), message_id: last.id, text: html, parse_mode: 'HTML',
          link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: buttons },
        });
        await kv.set('setup_note', { id: last.id, html });
        return;
      } catch (error) {
        if (error.code !== 400) throw error;
      }
    }
    const { message_id: id } = await say(html, { inline_keyboard: buttons });
    await kv.set('setup_note', { id, html });
  }

  async function check(chatId, { asked = false, accepted = false } = {}) {
    const found = await inspect(chatId);
    const { id } = found;
    const current = await kv.get('group');
    const title = `<b>${escapeHtml(found.title ?? 'The group')}</b>`;
    const choose = { text: 'Choose another group', callback_data: 'setup:choose' };

    if (found.problems.length) {
      if (current === chatId) await pause();
      await kv.set('candidate', id);
      const intro = current === chatId ? `${title} no longer works for TopicMail. Your mail waits until this is fixed:` : `${title} is almost ready:`;
      return note(`${intro}\n\n${found.problems.map((line) => `• ${line}`).join('\n')}`, [
        ...(found.needsRights ? [[{ text: 'Give me the rights', url: await addLink() }]] : []),
        [{ text: 'Check again', callback_data: 'setup:again' }], [choose],
      ], asked);
    }
    if (current === id) {
      if (asked && now() - ((await kv.get('connected_at')) ?? 0) > MINUTE) await status();
      return undefined;
    }
    if (found.others > 0 && !accepted && (await kv.get('accepted')) !== id) {
      await kv.set('candidate', id);
      const people = found.others === 1 ? '1 other person' : `${found.others} other people`;
      return note(`⚠️ ${people} in ${title} would be able to read all your mail. Only you can send.`,
        [[{ text: 'Use it anyway', callback_data: 'setup:accept' }], [choose]], asked);
    }
    return connect(found);
  }

  async function connect({ id, title }) {
    const before = (await kv.get('group')) ?? (await kv.get('last_group'));
    if (before && before !== id) {
      // Topics and messages belong to the old group, so everything is posted afresh in the new one.
      await db.exec('UPDATE senders SET topic = NULL, shown_thread = NULL, card = NULL, avatar = NULL, avatar_checked = 0 WHERE user = $me');
      await db.exec("UPDATE drafts SET notice = NULL, dirty = 1 WHERE user = $me AND state NOT IN ('sent', 'undone')");
      await db.exec("DELETE FROM parts WHERE user = $me AND draft IN (SELECT id FROM drafts WHERE user = $me AND state IN ('sent', 'undone'))");
      await db.exec("DELETE FROM drafts WHERE user = $me AND state IN ('sent', 'undone')");
      await db.exec('DELETE FROM shown WHERE user = $me');
      await db.exec('UPDATE aliases SET topic = NULL WHERE user = $me');
      await db.exec('DELETE FROM closed WHERE user = $me');
      await db.exec("DELETE FROM inbox WHERE user = $me AND kind IN ('copy', 'close')");
      await kv.delete('greeted');
      await optional(call('leaveChat', { chat_id: before }));
    }
    await kv.set('last_group', id);
    await kv.set('accepted', id);
    await kv.set('connected_at', now());
    for (const key of ['candidate', 'choosing', 'setup_note', 'next_poll']) await kv.delete(key);
    await kv.set('group', id);
    await db.exec('UPDATE inbox SET not_before = 0 WHERE user = $me');
    await say(
      `✅ <b>${escapeHtml(title)}</b> is ready. Your mail arrives there from now on: <a href="${groupLink(id)}">open the group</a>.`,
      { remove_keyboard: true });
  }

  /** Asks once for the rights that a group made by hand, or before an update, did not give. */
  async function access(group, member) {
    const before = await kv.get('access');
    const lacking = missing(member);
    if (before?.group !== group && lacking.length) {
      await say(`🔑 I don't have full access to your mail group yet. Missing: ${lacking.join(', ')}.\n\nTap the button, choose the group and confirm. Your mail keeps arriving without it.`,
        { inline_keyboard: [[{ text: 'Give me full access', url: await addLink() }]] });
    } else if (before?.group === group && !before.full && !lacking.length) await say('✅ Thank you, I have full access to the group now.');
    await kv.set('access', { group, full: !lacking.length });
  }

  /** Gives the group its picture once. A picture that the owner chose stays. */
  async function photo(group) {
    const before = await kv.get('photo');
    if (before?.group === group && before.state === 'done') return;
    if (!(await call('getChat', { chat_id: group })).photo) {
      try {
        await upload('setChatPhoto', { chat_id: group }, 'photo', groupPhoto());
      } catch (error) {
        // A picture that Telegram refuses is refused every time, so don't try again.
        if (!(error instanceof TelegramError && error.code === 400) || isAccessLost(error)) throw error;
        log(`photo: ${error.message}`);
      }
    }
    await kv.set('photo', { group, state: 'done' });
  }

  /** Names the group once. If the owner renames it later, that name stays. */
  async function name(group) {
    if ((await kv.get('named')) === group) return;
    try {
      await call('setChatTitle', { chat_id: group, title: GROUP_NAME });
    } catch (error) {
      if (!(error instanceof TelegramError && error.code === 400) || isAccessLost(error)) throw error;
      log(`name: ${error.message}`); // for example, it already has this name
    }
    await kv.set('named', group);
  }

  /** What the bot does with its rights, beyond delivering mail. */
  async function settle() {
    const group = await kv.get('group');
    if (!group) return;
    const member = await call('getChatMember', { chat_id: group, user_id: (await bot()).id });
    if (member.can_change_info) {
      await name(group);
      await photo(group);
    }
    await access(group, member);
    await kv.set('settled', group);
  }

  /** Stops posting. Mail stays in Gmail or in the queue, and emails being written wait for a yes. */
  async function pause() {
    const group = await kv.get('group');
    if (!group) return;
    await kv.set('last_group', group);
    await kv.delete('group');
    await db.exec("UPDATE drafts SET state = 'held', send_at = NULL, dirty = 1 WHERE user = $me AND state = 'writing'");
  }

  async function status(credit = '') {
    const group = await kv.get('group');
    if (!group) {
      const candidate = await kv.get('candidate');
      return candidate ? check(candidate, { asked: true }) : guide();
    }
    const { title } = await call('getChat', { chat_id: group });
    return say(`TopicMail works in <a href="${groupLink(group)}">${escapeHtml(title)}</a>. Write /connect to use another group.${credit}`);
  }

  async function fullStatus() {
    const id = await kv.get('group');
    let group = null;
    if (id) {
      const { title } = await call('getChat', { chat_id: id });
      group = `<a href="${groupLink(id)}">${escapeHtml(title)}</a>`;
    }
    return say(await report({ db, kv, settings, now, group, version: VERSION, login: how(config).loginHtml }));
  }

  /** Removes everything about the owner. The used setup code stays, so that the old link can't be used again. */
  async function forget() {
    for (const table of ['senders', 'mails', 'shown', 'inbox', 'drafts', 'parts', 'aliases', 'closed']) await db.exec(`DELETE FROM ${table} WHERE user = $me`);
    await db.exec("DELETE FROM kv WHERE user = $me AND k <> 'used_code'");
  }

  async function askLogout() {
    await kv.set('logout_asked', now());
    return say(
      'Log out? I end my Google login and delete everything I stored. The messages already in your group stay until you delete the group. ' + how(config).back,
      { inline_keyboard: [[{ text: 'Log out and delete', callback_data: 'setup:logout' }], [{ text: 'Stay connected', callback_data: 'setup:stay' }]] });
  }

  async function logout() {
    if (now() - ((await kv.get('logout_asked')) ?? 0) > 10 * MINUTE) return say('That button is too old. Write /logout again.');
    return await leave() || say('⚠️ Google could not be reached. Nothing was deleted. Write /logout again in a moment.');
  }

  /** Ends the Google login and deletes everything. False if Google could not be reached, and then nothing is deleted. */
  async function leave() {
    try {
      await revoke();
    } catch (error) {
      log(`logout: ${error.message}`);
      return false;
    }
    const chat_id = await kv.get('owner');
    await forget();
    await config.loggedOut?.();
    await optional(call('sendMessage', {
      chat_id, parse_mode: 'HTML', reply_markup: { remove_keyboard: true },
      text: `👋 Logged out. My Google login is ended and the stored data is deleted. ${how(config).back}`,
    }));
    return true;
  }

  async function claim(from, code) {
    const owner = await kv.get('owner');
    if (owner && owner !== from.id) {
      await pause();
      await kv.delete('candidate');
      await kv.delete('accepted');
    }
    await kv.set('owner', from.id);
    if (code) await kv.set('used_code', code);
    await kv.delete('setup_note');
    await optional(call('setMyCommands', {
      scope: { type: 'chat', chat_id: from.id }, commands,
    }));
    if ((await kv.get('group')) || (await kv.get('candidate'))) await status();
    else await guide(`Hi ${escapeHtml(from.first_name ?? 'there')}! `);
  }

  /** Tells the owner once what an update brought. A new user has nothing to compare with. */
  async function announce() {
    const known = await kv.get('version');
    if (known === VERSION) return;
    if (known || (await kv.get('last_poll'))) {
      // Versions before 0.2.0 did not keep theirs.
      const news = RELEASES.filter((release) => newer(release.version, known ?? '0.1.0'));
      if (news.length) {
        const list = news.map((r) => `<b>TopicMail ${r.version}</b>\n${r.changes.map((c) => `• ${escapeHtml(c)}`).join('\n')}`).join('\n\n');
        const app = await config.appUrl?.();
        await say(`🆕 I was updated.\n\n${list}`, app ? { inline_keyboard: [[{ text: '✨ Open the app', web_app: { url: app } }]] } : undefined);
      }
    }
    await kv.set('version', VERSION);
  }

  return {
    guide, leave,
    /** Ends a person's login and forgets them, also when they did not ask. */
    async remove() {
      if (config.refreshToken) await revoke().catch((error) => log(`remove: ${error.message}`));
      if (await kv.get('owner')) await optional(say('You were removed from this TopicMail. My Google login is ended and the stored data is deleted.', { remove_keyboard: true }));
      await forget();
      await db.exec('DELETE FROM updates WHERE user = $me');
    },

    /** A person of a shared bot has connected Gmail, for the first time or again. */
    async welcome(from) {
      const again = (await kv.get('owner')) === from.id;
      if (again) await say('✅ Gmail is connected.');
      await claim(from);
    },

    /** Asks Telegram for the updates of this version, for a bot that was set up before. */
    async webhook() {
      if (!config.webhookSecret || (await kv.get('webhook')) === VERSION) return;
      await optional((async () => {
        const info = await call('getWebhookInfo');
        // A bot that several people use takes their messages side by side.
        const narrow = config.connections && info.max_connections !== config.connections;
        if (info.url && (narrow || !info.allowed_updates?.includes('message_reaction'))) {
          await call('setWebhook', { url: info.url, secret_token: config.webhookSecret, max_connections: config.connections ?? 1, allowed_updates: UPDATES });
        }
        await kv.set('webhook', VERSION);
      })());
    },

    /** Runs on every look for mail. Mail must not wait for this. */
    async announce() {
      await optional(announce());
    },

    /** Runs once for each group. Later changes arrive as a membership update. Mail must not wait for this. */
    async settle() {
      if ((await kv.get('settled')) !== (await kv.get('group'))) await optional(settle());
    },

    /** Shows the commands in the group, again after an update that adds some. */
    async menu() {
      const id = await kv.get('group');
      const shown = `${id} ${[...COMMANDS, ...commands].map(({ command }) => command).join(' ')}`;
      if ((await kv.get('menu')) === shown) return;
      await optional(call('setMyCommands', { scope: { type: 'chat', chat_id: await kv.get('owner') }, commands }));
      await optional(call('setMyCommands', { scope: { type: 'chat', chat_id: id }, commands: COMMANDS }));
      await kv.set('menu', shown);
    },

    /** A message in a private chat with the bot. */
    async privateMessage(message) {
      const code = /^\/start\s+(\S+)$/.exec(message.text ?? '')?.[1];
      if (code && code === config.setupCode && code !== (await kv.get('used_code'))) return claim(message.from, code);
      if (message.from.id !== (await kv.get('owner'))) {
        // Silence here looks like a broken bot to an owner who opened it without the link.
        if (!/^\/start\b/.test(message.text ?? '')) return undefined;
        return call('sendMessage', {
          chat_id: message.chat.id,
          text: 'This is a private TopicMail bot. If it is yours, open the link that "npm run setup" printed at its end, and press Start there. A link works once.',
        });
      }
      if (message.chat_shared) return check(message.chat_shared.chat_id, { asked: true });
      if (/^\/connect\b/.test(message.text ?? '')) return guide();
      if (/^\/settings\b/.test(message.text ?? '')) {
        const { html, buttons } = await settings.menu();
        return say(html, { inline_keyboard: buttons });
      }
      if (/^\/status\b/.test(message.text ?? '')) return fullStatus();
      if (/^\/logout\b/.test(message.text ?? '')) return askLogout();
      const list = /^\/(good|bad)(?:@\w+)?(?:\s+([^]+))?$/.exec(message.text ?? '');
      const added = message.text && !message.text.startsWith('/') ? await words.typed(message.text) : null;
      const screen = list ? await (list[2] ? words.add(list[1], list[2]) : words.open(list[1])) : added;
      if (screen) return say(screen.html, { inline_keyboard: screen.buttons });
      return status(/^\/start\b/.test(message.text ?? '') ? `\n\n${MADE_BY}` : '');
    },

    /** The owner's message could not be answered, even after several tries. */
    async failed(message, error) {
      if (message.from.id !== (await kv.get('owner'))) return;
      await say(`⚠️ Something went wrong: ${escapeHtml(error.message)}\n\nWrite to me again to retry.`);
    },

    async tap(query) {
      await optional(call('answerCallbackQuery', { callback_query_id: query.id }));
      if (query.data.startsWith('set:')) {
        const screen = await settings.tap(query.data);
        if (!screen) return undefined;
        const { html, buttons } = screen;
        return optional(call('editMessageText', {
          chat_id: query.message.chat.id, message_id: query.message.message_id, text: html, parse_mode: 'HTML', reply_markup: { inline_keyboard: buttons },
        }));
      }
      if (query.data === 'setup:logout') return logout();
      if (query.data === 'setup:stay') {
        await kv.delete('logout_asked');
        return say('OK, you stay connected.');
      }
      const candidate = await kv.get('candidate');
      if (query.data === 'setup:choose') return guide();
      if (!candidate) return status();
      return check(candidate, { asked: true, accepted: query.data === 'setup:accept' });
    },

    /** The bot was added to a group, removed from it, or its rights changed. */
    async membership({ chat, from, new_chat_member: member }) {
      if (chat.type === 'private' || chat.type === 'channel') return undefined;
      const group = await kv.get('group');
      if (chat.id === group || chat.id === (await kv.get('candidate'))) {
        await check(chat.id);
        await optional(settle());
        return undefined;
      }
      if (['left', 'kicked'].includes(member.status)) return undefined;
      const owner = await kv.get('owner');
      if (owner && from.id === owner && (!group || (await kv.get('choosing')))) return check(chat.id);
      return call('leaveChat', { chat_id: chat.id });
    },

    /** Any message in a group that is not connected yet can mean that something was fixed. */
    async groupMessage(message) {
      if (message.chat.id !== (await kv.get('candidate'))) return;
      await check(message.migrate_to_chat_id ?? message.chat.id);
    },

    /** Posting failed because the group or the rights are gone. */
    async accessLost() {
      const group = await kv.get('group');
      if (group) await check(group);
    },
  };
}
