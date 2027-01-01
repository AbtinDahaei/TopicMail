// Who may use the bot besides its owner, and the Google login for them. It keeps its tables in the same database as
// everybody's mail; the mail code only ever sees the rows of the one person it is working for.
import { toBase64 } from '../core/bytes.js';
import { RELEASES, VERSION, newer } from '../core/changelog.js';
import { escapeHtml } from '../core/format.js';
import { MADE_BY } from '../core/maker.js';
import { botPhoto } from '../core/photo.js';
import { INTRO } from '../core/posts.js';
import { allows, SCOPES } from '../core/scopes.js';
import { createKv, createTables, scoped, TABLE_NAMES } from '../core/store.js';
import { open, seal } from './seal.js';
import { page } from './pages.js';

/** How long the Connect Gmail button can be used. */
const BUTTON_TIME = 24 * 60 * 60_000;
/** How long the tap in Telegram may take once Google has handed over a login. */
const CONFIRM_TIME = 10 * 60_000;
const SCHEMA = [
  // "login" is the person's Google login, encrypted.
  'CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, connected INTEGER NOT NULL DEFAULT 0, login TEXT)',
  // A Google login in progress. "state" goes to Google; "confirm" comes back through the person's own Telegram.
  'CREATE TABLE IF NOT EXISTS logins (user INTEGER PRIMARY KEY, state TEXT, verifier TEXT, confirm TEXT, sealed TEXT, address TEXT, at INTEGER NOT NULL)',
];
/** For a bot without the second Google project, which only its owner can use. */
const PRIVATE_BOT = 'This is a private TopicMail bot. If it is yours, run "npm run setup" and open the link that it prints.';
/** Stands for the login that the bot was set up with, which is the owner's. */
const OWN = 'own';

const urlSafe = (bytes) => toBase64(bytes, true).replace(/=+$/, '');
const random = (length) => urlSafe(crypto.getRandomValues(new Uint8Array(length)));
const form = (values) => Object.entries(values).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');

export function createHub({ db, telegram, http, config, now = Date.now, log = console.error }) {
  const kv = createKv(scoped(db, 0)); // the bot's own values; 0 is nobody's Telegram number
  const maxUsers = config.maxUsers ?? 100; // Google's limit for an app that it has not reviewed
  const send = (chat_id, text, reply_markup) => telegram.call('sendMessage', {
    chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}),
  });
  // Others can use the bot once it has a Google project that serves them.
  const forOthers = Boolean(config.clientId && config.clientSecret && config.tokenKey);
  const user = async (id) => (await db.exec('SELECT * FROM users WHERE id = ?', [id]))[0];
  const full = async () => (await db.exec('SELECT COUNT(*) AS n FROM users'))[0].n >= maxUsers;

  async function botName() {
    const known = await kv.get('bot');
    if (known) return known;
    const { username } = await telegram.call('getMe', {});
    await kv.set('bot', username);
    return username;
  }

  const post = (url, values) => http(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(values) });

  async function revoke(token) {
    await post('https://oauth2.googleapis.com/revoke', { token }).catch((error) => log(`hub: revoke: ${error.message}`));
  }

  /**
   * Forgets a login that was started but not confirmed. It is also ended at Google, unless the person is connected:
   * ending one token there ends every login of the account, the working one included.
   */
  async function drop(id) {
    const [login] = await db.exec('SELECT sealed FROM logins WHERE user = ?', [id]);
    await db.exec('DELETE FROM logins WHERE user = ?', [id]);
    if (login?.sealed && !(await user(id))?.connected) await revoke(await open(config.tokenKey, id, login.sealed));
  }

  async function offerLogin(id, origin, { hello = '', credit = false } = {}) {
    // A button that was not used yet is offered again as it is, so that the older message works too.
    let [login] = await db.exec('SELECT state, verifier FROM logins WHERE user = ? AND state IS NOT NULL AND at >= ?', [id, now() - BUTTON_TIME]);
    if (login) await db.exec('UPDATE logins SET at = ? WHERE user = ?', [now(), id]);
    else {
      await drop(id);
      // The time is for whyNot(), once the login is gone. Nothing else trusts it.
      login = { state: `${random(24)}.${now().toString(36)}`, verifier: random(48) };
      await db.exec('INSERT INTO logins (user, state, verifier, at) VALUES (?, ?, ?, ?)', [id, login.state, login.verifier, now()]);
    }
    const { state, verifier } = login;
    const url = `https://accounts.google.com/o/oauth2/v2/auth?${form({
      client_id: config.clientId, redirect_uri: `${origin}/google/callback`, response_type: 'code', scope: SCOPES.join(' '), state,
      access_type: 'offline', prompt: 'consent', code_challenge_method: 'S256',
      code_challenge: urlSafe(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))),
    })}`;
    await send(id, `${hello}Connect your Gmail. The button works once, for a day.\n\n`
      + 'Google warns that it has not reviewed this app. To go on, choose <b>Advanced</b>, then the link to TopicMail.\n\n'
      + `What is read and kept: <a href="${origin}/privacy">privacy</a>.${credit ? `\n\n${MADE_BY}` : ''}`,
    { inline_keyboard: [[{ text: 'Connect Gmail', url }]] });
  }

  /**
   * The page for a login that can't go on. A used one gets no second look at its confirmation: whoever sent the link
   * to somebody else knows its state too.
   */
  function whyNot(state, error) {
    const [reason, text] = (() => {
      if (error === 'access_denied') {
        return ['cancelled', 'The login was cancelled at Google, or no permission was ticked there, so nothing was connected. If you stopped at the warning that Google has not reviewed '
          + 'this app: to go on, choose <b>Advanced</b>, then the link to TopicMail. Go back to Telegram and write /login to try again.'];
      }
      if (error) return [/^[a-z_]{1,40}$/.test(error) ? error : 'other', 'Google did not complete the login. Go back to Telegram and write /login to try again.'];
      const stamp = /^[\w-]+\.([0-9a-z]{8})$/.exec(state ?? '')?.[1];
      const started = stamp ? parseInt(stamp, 36) : NaN;
      if (!(started <= now())) return ['unknown', 'This login link is not valid. Go back to Telegram and write /login to get a new one.'];
      if (now() - started > BUTTON_TIME) {
        return ['expired', 'This login was started more than a day ago. If your Gmail is not connected yet, go back to Telegram and write /login to get a new button.'];
      }
      return ['used', 'This button was already used, and it works once. Go back to Telegram to see if your Gmail is connected. If it is not, write /login to get a new button.'];
    })();
    log(`hub: login: ${reason}`);
    return page(400, 'Not connected', `<p>${text}</p>`);
  }

  async function join(from, origin, credit) {
    await db.exec('INSERT INTO users (id, name) VALUES (?, ?)', [from.id, from.first_name ?? '']);
    await offerLogin(from.id, origin, { hello: `Hi ${escapeHtml(from.first_name ?? 'there')}! `, credit });
  }

  /** The tap in Telegram that shows that the person who logged in at Google is the one who asked. */
  async function confirmed(from, code) {
    const [login] = await db.exec('SELECT * FROM logins WHERE confirm = ?', [code]);
    if (!login || login.user !== from.id || now() - login.at > CONFIRM_TIME) {
      // Someone else finished this login, or it is old. Either way it must not be used.
      if (login) await drop(login.user);
      await send(from.id, '⚠️ That login link is not valid any more. Nothing was connected. Write /login to start again.');
      return { done: true };
    }
    await db.exec('DELETE FROM logins WHERE user = ?', [from.id]);
    return { connect: { from, sealed: login.sealed, address: login.address } };
  }

  /** Before version 0.9 one person used the bot, and their rows had no number yet. */
  async function adopt() {
    const owner = await kv.get('owner');
    if (!owner) return;
    await db.exec("INSERT INTO users (id, name, connected, login) VALUES (?, 'Owner', 1, ?) ON CONFLICT DO NOTHING", [owner, OWN]);
    await kv.set('admin', owner);
    const used = await kv.get('used_code');
    for (const table of TABLE_NAMES) {
      if (table !== 'kv') await db.exec(`UPDATE ${table} SET user = ? WHERE user = 0`, [owner]);
    }
    await db.exec("UPDATE kv SET user = ? WHERE user = 0 AND k NOT IN ('admin', 'used_code')", [owner]);
    if (used) await createKv(scoped(db, owner)).set('used_code', used);
  }

  /** Whoever opens the bot with the code from the setup owns it. Their Google login came with the setup. */
  async function own(from, code) {
    const before = await kv.get('admin');
    if (before !== null && before !== from.id) await forget(before);
    await db.exec(`INSERT INTO users (id, name, connected, login) VALUES (?, ?, 1, ?)
      ON CONFLICT (id) DO UPDATE SET connected = 1, login = excluded.login`, [from.id, from.first_name ?? '', OWN]);
    await kv.set('admin', from.id);
    await kv.set('used_code', code);
  }

  /** How many people have connected a Gmail account, and which. Nothing about their mail. */
  async function report(to) {
    const connected = await db.exec('SELECT id FROM users WHERE connected = 1 ORDER BY name');
    const lines = [];
    for (const { id } of connected) {
      const [address] = (await createKv(scoped(db, id)).get('me')) ?? [];
      lines.push(`• ${address ? escapeHtml(address) : 'address not known yet'}`);
    }
    const title = `📊 <b>${connected.length} connected account${connected.length === 1 ? '' : 's'}</b>`;
    // Telegram limits how long a message may be.
    for (let i = 0; i === 0 || i < lines.length; i += 50) {
      await send(to, [...(i ? [] : [title]), ...lines.slice(i, i + 50)].join('\n'));
    }
  }

  const changes = (release) => `<b>TopicMail ${release.version}</b>\n${release.changes.map((c) => `• ${escapeHtml(c)}`).join('\n')}`;

  /** Gives the channel its name, description and picture. Answers which of them Telegram refused. */
  async function dress(chat_id) {
    const steps = {
      title: () => telegram.call('setChatTitle', { chat_id, title: 'TopicMail News' }),
      description: () => telegram.call('setChatDescription', {
        chat_id, description: 'Official news from TopicMail: your Gmail as a Telegram group, with a topic for every sender. New versions and what changed.',
      }),
      picture: () => telegram.upload('setChatPhoto', { chat_id }, 'photo', botPhoto()),
    };
    const refused = [];
    for (const [name, step] of Object.entries(steps)) {
      await step().catch((error) => {
        // Saying it again is refused too, and that is fine.
        if (/not modified/i.test(error.message)) return;
        log(`hub: channel ${name}: ${error.message}`);
        refused.push(name);
      });
    }
    return refused;
  }

  /** Posts what the channel has not had of the introduction. */
  async function introduce(channel) {
    const done = await kv.get('intro');
    for (let i = done?.channel === channel ? done.count : 0; i < INTRO.length; i++) {
      // Noted first, so that another run does not post it too; taken back if Telegram refuses it.
      await kv.set('intro', { channel, count: i + 1 });
      try {
        await send(channel, INTRO[i]);
      } catch (error) {
        await kv.set('intro', { channel, count: i });
        throw error;
      }
    }
  }

  /** Takes a public channel for the news and tells it what TopicMail is. The bot must be an admin of it. */
  async function nameChannel(to, text) {
    const channel = /^\/channel\s+(@[A-Za-z]\w{3,31})$/.exec(text)?.[1];
    if (!channel) return send(to, 'Write /channel @name, with the public channel that I am an admin of.');
    try {
      await introduce(channel);
    } catch (error) {
      log(`hub: channel: ${error.message}`);
      return send(to, `I could not post in ${channel}. Make me an admin of it with the right to post, then try again.`);
    }
    await kv.set('channel', channel);
    await kv.set('channel_version', VERSION);
    const refused = await dress(channel);
    const rest = refused.length ? `\n\nI could not set its ${refused.join(' and ')}. Allow me to change the channel's info, then send this again.` : '';
    return send(to, `Done. The introduction posts are in ${channel}, and I will post each new version there.${rest}`);
  }

  async function adminCommand(from, text, origin) {
    if (/^\/channel\b/.test(text)) return nameChannel(from.id, text);
    if (/^\/report\b/.test(text)) return report(from.id);
    const users = await db.exec('SELECT * FROM users ORDER BY name');
    const lines = users.map((u) => `• ${escapeHtml(u.name)} <code>${u.id}</code>${u.connected ? '' : ' (not connected)'}`);
    return send(from.id, `${users.length} of ${maxUsers} places are taken.\n${lines.join('\n')}\n\nRemove someone with /remove and their number.`);
  }

  async function forget(id) {
    await drop(id);
    await db.exec('DELETE FROM users WHERE id = ?', [id]);
    // Whatever the mail code left, such as the numbers of handled messages.
    for (const table of TABLE_NAMES) await db.exec(`DELETE FROM ${table} WHERE user = ?`, [id]);
  }

  return {
    async init() {
      await createTables(db);
      for (const statement of SCHEMA) await db.exec(statement);
      await adopt();
    },
    forget,
    /** The person's mailbox took the login. */
    signedIn: async (id, sealed) => { await db.exec('UPDATE users SET connected = 1, login = ? WHERE id = ?', [sealed, id]); },
    signedOut: async (id) => { await db.exec('UPDATE users SET connected = 0, login = NULL WHERE id = ?', [id]); },
    login: async (id) => (await user(id))?.login ?? null,
    has: async (id) => Boolean((await user(id))?.connected),
    connected: async () => (await db.exec('SELECT id FROM users WHERE connected = 1')).map((u) => u.id),

    /**
     * A message in a private chat. Answers it here, or says what the person's own mailbox has to do:
     * { forward } for the mailbox to answer, { connect } after a login, { remove } for the admin.
     */
    async privateMessage({ from, text = '' }, origin) {
      const start = /^\/start\s+(\S+)$/.exec(text)?.[1];
      if (start?.startsWith('ok_')) return confirmed(from, start);
      if (start && start === config.adminCode && start !== await kv.get('used_code')) {
        await own(from, start);
        return { forward: true };
      }
      const credit = /^\/start\b/.test(text);
      const known = await user(from.id);
      const admin = await kv.get('admin');
      if (!known) {
        if (!forOthers) await send(from.id, PRIVATE_BOT);
        else if (!/^\/(start|login)\b/.test(text)) await send(from.id, 'To use TopicMail, send /start.');
        else if (await full()) await send(from.id, 'Sorry, TopicMail is full at the moment.');
        else await join(from, origin, credit);
        return { done: true };
      }
      if (from.id === admin) {
        const target = Number(/^\/remove\s+(\d+)$/.exec(text)?.[1]);
        if (target && target !== admin && await user(target)) return { remove: target };
        if (/^\/(users|report|channel|remove)\b/.test(text)) {
          await adminCommand(from, text, origin);
          return { done: true };
        }
      }
      if (known.login === OWN) return { forward: true };
      if (/^\/login\b/.test(text)) await offerLogin(from.id, origin);
      else if (known.connected) return { forward: true };
      else if (/^\/logout\b/.test(text)) {
        await forget(from.id);
        await send(from.id, 'Done. Nothing about you is kept.');
      } else await offerLogin(from.id, origin, { credit });
      return { done: true };
    },

    /** Google sends the browser here after the login. */
    async callback({ state, code, error }, origin) {
      const retry = 'Go back to Telegram and write /login to try again.';
      const [login] = state ? await db.exec('SELECT * FROM logins WHERE state = ?', [state]) : [];
      if (!login || !code || now() - login.at > BUTTON_TIME) return whyNot(state, error);
      await db.exec('UPDATE logins SET state = NULL WHERE user = ?', [login.user]); // it works once
      const response = await post('https://oauth2.googleapis.com/token', {
        client_id: config.clientId, client_secret: config.clientSecret, code, code_verifier: login.verifier,
        grant_type: 'authorization_code', redirect_uri: `${origin}/google/callback`,
      });
      const data = await response.json();
      if (!response.ok || !data.refresh_token) {
        log(`hub: login: ${data.error ?? 'no refresh token'}`);
        return page(400, 'Not connected', `<p>Google did not complete the login. ${retry}</p>`);
      }
      const may = allows(data.scope);
      const profile = may.read && await http('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: `Bearer ${data.access_token}` } });
      if (!profile?.ok) {
        // For somebody who is connected, this would end the working login too.
        if (!(await user(login.user))?.connected) await revoke(data.refresh_token);
        log(`hub: login: ${may.read ? `profile ${profile.status}` : 'no permission to read'}`);
        if (may.read) return page(400, 'Not connected', `<p>Gmail did not answer. ${retry}</p>`);
        // The button works again, unless there is a newer one by now.
        await db.exec('UPDATE logins SET state = ? WHERE user = ? AND state IS NULL AND verifier = ?', [state, login.user, login.verifier]);
        return page(400, 'Not connected', '<p>TopicMail can\'t show your mail without the permission to read it. Go back to Telegram, tap <b>Connect Gmail</b> again, '
          + 'and tick the box for viewing your email messages at Google. The other boxes are optional, but without the one for sending you can\'t answer from Telegram.</p>');
      }
      const without = [[may.send, 'answer mail from Telegram'], [may.mark, 'mark mail as read'], [may.contacts, 'show photos from your contacts']]
        .filter(([allowed]) => !allowed).map(([, what]) => what);
      const { emailAddress } = await profile.json();
      const confirm = `ok_${random(24)}`;
      await db.exec('UPDATE logins SET confirm = ?, sealed = ?, address = ?, at = ? WHERE user = ?',
        [confirm, await seal(config.tokenKey, login.user, data.refresh_token), emailAddress, now(), login.user]);
      return page(200, 'One step left', `<p>Google allowed access to <b>${escapeHtml(emailAddress)}</b>.</p>`
        + `<p><a class="button" href="https://t.me/${await botName()}?start=${confirm}">Open Telegram and press Start</a></p>`
        + (without.length ? `<p>You did not allow everything, and that is fine. TopicMail will show your mail, but can't ${without.join(' or ')}. To change that later, write /login.</p>` : '')
        + '<p>Only do this if you started this login yourself in Telegram. If someone sent you the link, close this page.</p>');
    },

    /** Posts to the channel what came out since it was last told. */
    async news() {
      const channel = await kv.get('channel');
      const known = await kv.get('channel_version');
      if (!channel) return;
      await introduce(channel);
      if (known === VERSION) return;
      const fresh = RELEASES.filter((release) => newer(release.version, known));
      // Noted before it is sent: a post that is missing is better than one that repeats every few minutes.
      await kv.set('channel_version', VERSION);
      if (fresh.length) await send(channel, `🆕 ${fresh.map(changes).join('\n\n')}`);
    },

    /** The address of the mini app, or null while the button for it is not there yet. */
    appUrl: async () => (await kv.get('app'))?.url ?? null,

    /** Puts the button that opens the mini app beside the message box of every private chat with the bot. */
    async appButton() {
      if ((await kv.get('app'))?.version === VERSION) return;
      const { url: webhook } = await telegram.call('getWebhookInfo', {});
      if (!webhook) return;
      const url = `${new URL(webhook).origin}/app/`;
      await telegram.call('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Open', web_app: { url } } });
      await kv.set('app', { url, version: VERSION });
    },

    /** Ends logins that nobody started at Google, or confirmed afterwards, and frees the place of who never connected. */
    async sweep() {
      const old = await db.exec('SELECT user FROM logins WHERE at < CASE WHEN sealed IS NULL THEN ? ELSE ? END', [now() - BUTTON_TIME, now() - CONFIRM_TIME]);
      for (const { user: id } of old) {
        await drop(id);
        await db.exec('DELETE FROM users WHERE id = ? AND connected = 0', [id]);
      }
    },
  };
}
