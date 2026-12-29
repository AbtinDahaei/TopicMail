import { clip, escapeHtml } from './format.js';
import { TelegramError } from './errors.js';

const MINUTE = 60_000;
/** Telegram allows 20 a minute in a group. The rest is kept free for answers to the owner. */
const POSTS_PER_MINUTE = 14;
const COLORS = [0x6fb9f0, 0xffd67e, 0xcb86db, 0x8eee98, 0xff93b2, 0xfb6f5f];

/** Everything the app says in the Telegram group. */
export function createChat({ telegram, db, kv, now }) {
  const groupId = () => kv.get('group');

  async function noteLimit(error) {
    if (error instanceof TelegramError && error.code === 429) {
      await kv.set('telegram_wait', now() + ((error.retryAfter ?? 30) + 1) * 1000);
    }
    throw error;
  }
  const call = (method, params = {}) => telegram.call(method, params).catch(noteLimit);
  const inGroup = async (method, params) => call(method, { chat_id: await groupId(), ...params });

  async function recent() {
    return ((await kv.get('posts')) ?? []).filter((at) => at > now() - MINUTE);
  }
  async function posted(count = 1) {
    await kv.set('posts', [...await recent(), ...Array(count).fill(now())]);
  }

  async function send(topic, html, { buttons, replyTo, quiet = false } = {}) {
    await posted();
    return inGroup('sendMessage', {
      text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, disable_notification: quiet,
      ...(topic ? { message_thread_id: topic } : {}),
      ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
      ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
    });
  }

  async function createTopic(sender) {
    const hash = [...sender.address].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) >>> 0, 7);
    const { message_thread_id: topic } = await inGroup('createForumTopic', {
      name: clip(sender.name || sender.address, 128), icon_color: COLORS[hash % COLORS.length],
    });
    await db.exec('UPDATE senders SET topic = ?, shown_thread = NULL WHERE user = $me AND address = ?', [topic, sender.address]);
    const card = await pinned(topic, `📧 <code>${escapeHtml(sender.address)}</code>`);
    await db.exec('UPDATE senders SET card = ?, avatar = NULL, avatar_checked = 0 WHERE user = $me AND address = ?', [card, sender.address]);
    return topic;
  }

  /** Posts a message, pins it and returns its id. */
  async function pinned(topic, html) {
    const { message_id: id } = await send(topic, html, { quiet: true });
    try {
      await inGroup('pinChatMessage', { message_id: id, disable_notification: true });
      await posted();
    } catch (error) {
      // Pinning is a nicety: the bot may lack the right to do it.
      if (error.code !== 400 && error.code !== 403) throw error;
    }
    return id;
  }

  /** Runs `post(topic)` in the sender's topic, making the topic first if it is missing or was deleted. */
  async function inTopic(address, post) {
    const [sender] = await db.exec('SELECT * FROM senders WHERE user = $me AND address = ?', [address]);
    const topic = sender.topic ?? await createTopic(sender);
    try {
      return await post(topic);
    } catch (error) {
      if (!/thread not found|TOPIC_DELETED/i.test(error.message)) throw error;
      return post(await createTopic(sender));
    }
  }

  /** The message in a topic that shows a mail, or undefined. Telegram can only reply to it from the same topic. */
  async function findMail(mail, topic) {
    const [row] = await db.exec('SELECT MIN(tg_id) AS id FROM shown WHERE user = $me AND mail = ? AND topic = ?', [mail, topic]);
    if (row.id) return row.id;
    // Older rows don't say which topic they are in. Without a merge, it can only be the sender's own.
    const [old] = await db.exec(
      `SELECT MIN(s.tg_id) AS id FROM shown s JOIN mails m ON m.user = s.user AND m.id = s.mail JOIN senders p ON p.user = s.user AND p.address = m.address
       WHERE s.user = $me AND s.mail = ? AND s.topic IS NULL AND p.topic = ? AND s.tg_id > p.topic AND NOT EXISTS (SELECT 1 FROM closed c WHERE c.user = s.user AND c.owner = p.address)`, [mail, topic]);
    return old.id ?? undefined;
  }
  const showsMail = (message, mail, topic) => db.exec('INSERT INTO shown (user, tg_id, mail, topic) VALUES ($me, ?, ?, ?) ON CONFLICT DO NOTHING', [message, mail, topic]);

  return {
    call,
    pinned,
    /** Turns a message of the bot into a picture with a caption. */
    async picture(message_id, file, caption) {
      const media = JSON.stringify({ type: 'photo', media: 'attach://photo', caption, parse_mode: 'HTML' });
      await posted();
      await telegram.upload('editMessageMedia', { chat_id: await groupId(), message_id, media }, 'photo', file).catch(noteLimit);
    },
    findMail,
    showsMail,
    upload: (...args) => telegram.upload(...args).catch(noteLimit),
    send,
    inTopic,
    general: (html, options) => send(null, html, options),
    react: (message_id, emoji) => inGroup('setMessageReaction', { message_id, reaction: [{ type: 'emoji', emoji }] }),
    remove: (message_id) => inGroup('deleteMessage', { message_id }),
    edit: (message_id, html, buttons) => inGroup('editMessageText', {
      message_id, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: buttons ?? [] },
    }),
    async file(topic, file, { quiet = false } = {}) {
      const params = { chat_id: await groupId(), message_thread_id: topic, disable_notification: quiet };
      await posted();
      if (/^image\/(jpeg|png)$/.test(file.type)) {
        try {
          return await telegram.upload('sendPhoto', params, 'photo', file);
        } catch (error) {
          // Telegram refuses some pictures as photos, for example very long ones.
          if (error.code !== 400 || /thread not found/i.test(error.message)) return noteLimit(error);
        }
      }
      return telegram.upload('sendDocument', params, 'document', file).catch(noteLimit);
    },
    topic: (method, topic) => inGroup(method, { message_thread_id: topic }),
    download: (fileId) => telegram.download(fileId),
    /** The time from which more mail can be posted, or 0 for now. */
    async readyAt() {
      const wait = (await kv.get('telegram_wait')) ?? 0;
      const posts = await recent();
      const free = posts.length < POSTS_PER_MINUTE ? 0 : posts[posts.length - POSTS_PER_MINUTE] + MINUTE + 1;
      const at = Math.max(wait, free);
      return at > now() ? at : 0;
    },
  };
}
