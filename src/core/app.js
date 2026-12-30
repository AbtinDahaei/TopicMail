import { createGmail } from './gmail.js';
import { createKv, createTables, scoped } from './store.js';
import { createInbox } from './inbox.js';
import { createDrafts, help } from './drafts.js';
import { createChat } from './chat.js';
import { createAvatars } from './avatar.js';
import { createSenders } from './senders.js';
import { createSetup } from './setup.js';
import { createSettings } from './settings.js';
import { createTags } from './tags.js';
import { createWords } from './words.js';
import { createPanel } from './panel.js';
import { escapeHtml } from './format.js';
import { how } from './how.js';
import { isAccessLost, LoginEndedError } from './errors.js';

const MINUTE = 60_000;
const POLL_AFTER_LOGIN_ENDED = 10 * MINUTE;
/** Cloudflare's free plan allows 50 outside requests per run. */
const CALLS_PER_RUN = 35;
const UPDATE_TRIES = 3;

/**
 * The whole app, apart from what differs between hosts:
 * db.exec(sql, params) returns rows, telegram has call/upload/download, http is fetch-like.
 * Calls to handleUpdate and tick must not overlap.
 */
export function createApp({ config, user = 0, db: all, http, telegram, now = Date.now, log = console.error }) {
  const db = scoped(all, user);
  const kv = createKv(db);
  const run = { calls: 0, hasRoom: () => run.calls < CALLS_PER_RUN };
  const counted = (fn) => (...args) => {
    run.calls++;
    return fn(...args);
  };
  const gmail = createGmail({ http: counted(http), config, kv, now });
  const chat = createChat({
    telegram: { call: counted(telegram.call.bind(telegram)), upload: counted(telegram.upload.bind(telegram)), download: counted(telegram.download.bind(telegram)) },
    db, kv, now,
  });
  const words = createWords({ kv, now });
  const settings = createSettings({ db, kv, words, checkStart: config.checkMinutes, appUrl: config.appUrl });
  const setup = createSetup({ call: chat.call, upload: chat.upload, revoke: gmail.revoke, db, kv, config, settings, words, now, log });
  const senders = createSenders({ db, kv, chat });
  const avatars = createAvatars({ db, kv, gmail, http: counted(http), chat, log, now });
  const tagsOf = createTags({ gmail, now, log });
  const inbox = createInbox({ config, db, kv, gmail, chat, senders, settings, words, tagsOf, avatars, now, log, run });
  const drafts = createDrafts({ config, db, kv, gmail, chat, inbox, senders, settings, now, log, run });

  const panel = createPanel({ config, db, kv, settings, words, senders, setup, now });

  async function step(name, fn) {
    try {
      await fn();
    } catch (error) {
      log(`${name}: ${error.name}: ${error.message}`);
      if (error instanceof LoginEndedError) await step('login notice', loginEnded);
      if (isAccessLost(error)) await setup.accessLost().catch((again) => log(`setup: ${again.message}`));
    }
  }

  async function loginEnded() {
    await kv.set('next_poll', now() + POLL_AFTER_LOGIN_ENDED);
    if (await kv.get('login_ended')) return;
    await chat.general(`⚠️ TopicMail can no longer read your Gmail, because the Google login has ended. ${how(config).loginHtml} to connect it again.`);
    await kv.set('login_ended', true);
  }

  async function poll() {
    await kv.set('next_poll', now() + await settings.checkEvery());
    await setup.announce(); // before the first look for mail, which marks the user as not new
    await inbox.poll();
    await setup.menu();
    await setup.webhook();
    await setup.settle();
    if (!(await kv.get('greeted'))) {
      const [address] = await kv.get('me');
      await chat.general(`👋 TopicMail is connected to <b>${escapeHtml(address)}</b>. Mail from the last three days is on its way.\n\n${help(await settings.undoSeconds())}`);
      await kv.set('greeted', true);
    }
    if (await kv.get('login_ended')) {
      await kv.delete('login_ended');
      await chat.general('✅ Gmail is connected again.');
    }
  }

  async function route(update) {
    const { message, edited_message: edited, callback_query: tap, my_chat_member: member, message_reaction: reaction } = update;
    if (member) return setup.membership(member);
    if (reaction) {
      const ours = reaction.user?.id === (await kv.get('owner')) && reaction.chat.id === (await kv.get('group'));
      return ours ? inbox.reacted(reaction) : undefined;
    }
    const from = (message ?? edited ?? tap)?.from?.id;
    const chatOf = (message ?? edited ?? tap?.message)?.chat;
    if (!from || !chatOf) return;
    if (chatOf.type === 'private' && message) return setup.privateMessage(message);
    if (from !== (await kv.get('owner'))) return;
    if (/^(setup|set):/.test(tap?.data)) return setup.tap(tap);
    if (message) await setup.groupMessage(message);
    if (chatOf.id !== (await kv.get('group'))) return;
    if (message) await drafts.write(message);
    else if (edited) await drafts.edit(edited);
    else if (/^(merge|split):/.test(tap?.data)) await senders.tap(tap);
    else if (tap) await drafts.tap(tap);
  }

  return {
    /** For a shared bot: the person has just logged in at Google. Says false for another account than before. */
    async connect(from, address) {
      const [before] = (await kv.get('me')) ?? [];
      if (before && before !== address.toLowerCase()) return false;
      for (const key of ['token', 'next_poll', 'read_refused']) await kv.delete(key);
      await setup.welcome(from);
      return true;
    },

    /** For a shared bot: the person who runs it took this one off. */
    async remove() {
      await setup.remove();
    },

    async init() {
      await createTables(all);
      // Tidying old topics must never keep the bot from starting.
      await senders.mergeAutomatic().catch((error) => log(`merge: ${error.message}`));
    },

    async handleUpdate(update) {
      run.calls = 0;
      const id = update.update_id;
      const [seen] = await db.exec('SELECT tries, done FROM updates WHERE user = $me AND id = ?', [id]);
      if (seen?.done) return;
      const tries = (seen?.tries ?? 0) + 1;
      await db.exec('INSERT INTO updates (user, id, tries, done, at) VALUES ($me, ?, ?, 0, ?) ON CONFLICT (user, id) DO UPDATE SET tries = excluded.tries', [id, tries, now()]);
      try {
        await route(update);
      } catch (error) {
        log(`update: ${error.name}: ${error.message}`);
        // Telegram delivers the update again, but one bad update must not block the rest for ever.
        if (tries < UPDATE_TRIES) throw error;
        if (update.message?.chat.type === 'private') await setup.failed(update.message, error).catch((again) => log(`setup: ${again.message}`));
      }
      await db.exec('UPDATE updates SET done = 1 WHERE user = $me AND id = ?', [id]);
    },

    /** A request of the mini app. The host has to make sure who sent it. Null if it makes no sense. */
    async panel(request) {
      return panel(request);
    },

    async tick() {
      run.calls = 0;
      if (!(await kv.get('group'))) return;
      await step('drafts', () => drafts.work());
      if (((await kv.get('next_poll')) ?? 0) <= now()) await step('poll', poll);
      if (await kv.get('group')) await step('inbox', () => inbox.work());
      await db.exec('DELETE FROM updates WHERE user = $me AND at < ?', [now() - 3 * 24 * 60 * MINUTE]);
      await db.exec("DELETE FROM drafts WHERE user = $me AND state IN ('sent', 'undone') AND dirty = 0");
    },

    /** The time at which tick() should run next. */
    async nextWake() {
      if (!(await kv.get('group'))) return Infinity; // nothing to do until the owner has picked one
      return Math.min((await kv.get('next_poll')) ?? 0, await drafts.nextWake(), await inbox.nextWake());
    },
  };
}
