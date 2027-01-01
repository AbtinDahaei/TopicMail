// The bot, for its owner and everyone else who starts it. Everything is in one database. The mail code is given
// one person's part of it at a time, so that nobody's mail is within reach of anybody else's work.
import { DurableObject } from 'cloudflare:workers';
import { createApp } from '../core/app.js';
import { MAKER_URL } from '../core/maker.js';
import { QUICK } from '../core/panel.js';
import { createHub } from './hub.js';
import { appUser } from './init-data.js';
import { home, page, privacy } from './pages.js';
import { sameText } from './same-text.js';
import { open } from './seal.js';
import { createTelegram } from './telegram.js';

// The owner's login. Serving others also takes WEB_CLIENT_ID, WEB_CLIENT_SECRET and TOKEN_KEY, see "npm run invites".
const NEEDED = ['TELEGRAM_TOKEN', 'WEBHOOK_SECRET', 'SETUP_CODE', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'];
const ready = (env) => NEEDED.every((name) => env[name]);
// The name it had when the bot had one user, so that their data is where it was.
const main = (env) => env.MAILBOX.get(env.MAILBOX.idFromName('mailbox'));
const clockOf = (env, id) => env.CLOCK.get(env.CLOCK.idFromName(String(id)));
/** More than the longest request that the mini app makes. */
const MAX_REQUEST = 10_000;
const gone = (member) => ['left', 'kicked'].includes(member?.status);

const html = ({ status, html: body }) => new Response(body, {
  status,
  headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  },
});

/** A request of the mini app, whose files in "public" Cloudflare serves by itself. */
async function answerApp(request, env, origin) {
  const answer = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  const from = await appUser(request.headers.get('X-Telegram-Init-Data') ?? '', env.TELEGRAM_TOKEN);
  if (!from) return answer(401, { error: 'Close the app and open it again from the bot.' });
  const text = await request.text();
  let body = null;
  try {
    body = text.length <= MAX_REQUEST ? JSON.parse(text) : null;
  } catch { /* answered below */ }
  try {
    const result = typeof body?.action === 'string' ? await main(env).panel(from, body, origin) : null;
    return result ? answer(200, result) : answer(400, { error: 'That did not work. Close the app and open it again.' });
  } catch (error) {
    console.error(`app: ${error.name}: ${error.message}`);
    return answer(500, { error: 'Something went wrong. Try again in a moment.' });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const notFound = () => new Response('Not found', { status: 404 });
    if (!ready(env)) return notFound();
    if (request.method === 'GET') {
      if (url.pathname === '/') return html(home());
      if (url.pathname === '/privacy') return html(privacy());
      if (url.pathname !== '/google/callback') return notFound();
      const [state, code, error] = ['state', 'code', 'error'].map((name) => url.searchParams.get(name));
      return html(await main(env).callback({ state, code, error }, url.origin)
        .catch((failure) => {
          console.error(`callback: ${failure.name}: ${failure.message}`);
          return page(500, 'Not connected', '<p>Something went wrong. Go back to Telegram and write /login to try again.</p>');
        }));
    }
    if (request.method === 'POST' && url.pathname === '/app/api') return answerApp(request, env, url.origin);
    const known = request.method === 'POST' && url.pathname === '/telegram'
      && sameText(request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '', env.WEBHOOK_SECRET);
    if (!known) return notFound();
    await main(env).deliver(await request.json(), url.origin);
    return new Response('ok');
  },

  async scheduled(_event, env) {
    if (ready(env)) await main(env).watch();
  },
};

/** Holds the one database and does everybody's work. Jobs of one person queue; other people's go on beside them. */
export class Mailbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.people = new Map();
    this.db = { exec: async (sql, params = []) => ctx.storage.sql.exec(sql, ...params).toArray() };
    this.telegram = createTelegram(env.TELEGRAM_TOKEN);
    this.http = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    this.hub = createHub({
      db: this.db, telegram: this.telegram, http: this.http,
      config: { clientId: env.WEB_CLIENT_ID, clientSecret: env.WEB_CLIENT_SECRET, tokenKey: env.TOKEN_KEY, adminCode: env.SETUP_CODE },
    });
    ctx.blockConcurrencyWhile(() => this.hub.init());
  }

  /** The mail code for one person, which sees their rows only. */
  person(id) {
    if (!this.people.has(id)) {
      this.people.set(id, this.load(id).catch((error) => {
        this.people.delete(id);
        throw error;
      }));
    }
    return this.people.get(id);
  }

  async load(id) {
    const env = this.env;
    const person = { last: Promise.resolve() };
    const login = await this.hub.login(id);
    const loggedOut = () => this.signedOut(id);
    const appUrl = () => this.hub.appUrl();
    person.config = login === 'own'
      // The owner: the bot as it was when it had one user, on the login that it was set up with.
      ? {
        admin: true, connections: 40, setupCode: env.SETUP_CODE, webhookSecret: env.WEBHOOK_SECRET, loggedOut, appUrl,
        clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken: env.GOOGLE_REFRESH_TOKEN,
      }
      : {
        hosted: true, checkMinutes: 5, loggedOut, appUrl, clientId: env.WEB_CLIENT_ID, clientSecret: env.WEB_CLIENT_SECRET,
        refreshToken: login ? await open(env.TOKEN_KEY, id, login) : null,
      };
    person.app = createApp({ config: person.config, user: id, db: this.db, telegram: this.telegram, http: this.http });
    await person.app.init();
    return person;
  }

  /** While one job waits for Gmail or Telegram, others could start. This makes one person's jobs queue. */
  async inTurn(id, job) {
    const person = await this.person(id);
    const result = person.last.then(() => job(person));
    person.last = result.catch(() => {});
    return result;
  }

  async wakeAt(id) {
    const person = await this.person(id);
    if (!person.config.refreshToken) return null;
    const next = await person.app.nextWake();
    return next === Infinity ? null : Math.max(Date.now() + 250, Math.min(next, Date.now() + 10 * 60_000));
  }

  async signedOut(id) {
    const person = await this.person(id);
    person.config.refreshToken = null;
    await this.hub.signedOut(id);
    await this.hub.forget(id);
  }

  async deliver(update, origin) {
    const { message, edited_message: edited, callback_query: tap, my_chat_member: member, message_reaction: reaction } = update;
    const who = (message ?? edited ?? tap ?? member)?.from ?? reaction?.user;
    if (!who) return;

    if (message?.chat.type === 'private') {
      const action = await this.hub.privateMessage(message, origin);
      // The code from the setup may just have made this person the owner.
      if (action.forward && message.text?.startsWith('/start ')) this.people.delete(who.id);
      if (action.forward) await this.handle(who.id, update);
      if (action.connect) await this.signIn(action.connect);
      if (action.remove) await this.remove(action.remove, who.id);
      return;
    }
    if (await this.hub.has(who.id)) await this.handle(who.id, update);
    // Somebody who is not a user added the bot to a group of theirs.
    else if (member && member.chat.type !== 'private' && gone(member.old_chat_member) && !gone(member.new_chat_member)) {
      await this.telegram.call('leaveChat', { chat_id: member.chat.id });
    }
  }

  async handle(id, update) {
    await this.inTurn(id, async ({ app }) => {
      try {
        await app.handleUpdate(update);
      } finally {
        await clockOf(this.env, id).set(id, await this.wakeAt(id));
      }
    });
  }

  /** A request of the mini app, from the person that Telegram named. */
  async panel(from, request, origin) {
    if (!(await this.hub.has(from.id))) {
      if (request.action !== 'login') return { new: true, maker: MAKER_URL };
      await this.hub.privateMessage({ from, text: '/login' }, origin);
      return {};
    }
    if (request.action === 'login') {
      // The owner's login comes from their computer, and the app says how.
      if (await this.hub.login(from.id) === 'own') return null;
      await this.hub.privateMessage({ from, text: '/login' }, origin);
      return {};
    }
    if (QUICK.has(request.action)) {
      const result = await (await this.person(from.id)).app.panel(request);
      if (request.action === 'look') await clockOf(this.env, from.id).set(from.id, await this.wakeAt(from.id));
      return result;
    }
    return this.inTurn(from.id, async ({ app }) => {
      try {
        return await app.panel(request);
      } finally {
        await clockOf(this.env, from.id).set(from.id, await this.wakeAt(from.id));
      }
    });
  }

  async signIn({ from, sealed, address }) {
    await this.inTurn(from.id, async ({ app, config }) => {
      const token = await open(this.env.TOKEN_KEY, from.id, sealed);
      if (!(await app.connect(from, address))) {
        // That login is not going to be used, so it ends.
        await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token }) })
          .catch((error) => console.error(`revoke: ${error.message}`));
        await this.telegram.call('sendMessage', {
          chat_id: from.id, text: 'That is a different Gmail account from before. To change accounts, write /logout first.',
        });
        return;
      }
      config.refreshToken = token;
      await this.hub.signedIn(from.id, sealed);
      await clockOf(this.env, from.id).set(from.id, await this.wakeAt(from.id));
    });
  }

  async remove(id, admin) {
    await this.inTurn(id, async ({ app, config }) => {
      await app.remove();
      config.refreshToken = null;
      await this.hub.forget(id);
    });
    await clockOf(this.env, id).set(id, null);
    await this.telegram.call('sendMessage', { chat_id: admin, text: 'Removed.' });
  }

  /** Called by a person's clock. Answers when to call next. */
  async tick(id) {
    if (!(await this.hub.has(id))) return null;
    return this.inTurn(id, async ({ app }) => {
      try {
        await app.tick();
      } catch (error) {
        console.error(`tick: ${error.name}: ${error.message}`);
      }
      return this.wakeAt(id);
    });
  }

  /** The alarm that the bot with one user had set. Each person has a clock of their own now. */
  async alarm() {
    await this.watch();
  }

  callback(query, origin) {
    return this.hub.callback(query, origin);
  }

  /** Restarts clocks that stopped, and ends logins that nobody confirmed. */
  async watch() {
    await this.hub.sweep();
    await this.hub.appButton().catch((error) => console.error(`app button: ${error.message}`));
    await this.hub.news().catch((error) => console.error(`news: ${error.message}`));
    await Promise.allSettled((await this.hub.connected()).map((id) => clockOf(this.env, id).ensure(id)));
  }
}

/**
 * An alarm clock for one person, holding their number and nothing else. Each ring is a request of its own to the
 * database, so one person's work does not use up the limits of another's.
 */
export class Clock extends DurableObject {
  async set(id, at) {
    if (at === null) return this.ctx.storage.deleteAlarm();
    if ((await this.ctx.storage.get('user')) !== id) await this.ctx.storage.put('user', id);
    return this.ctx.storage.setAlarm(at);
  }

  async ensure(id) {
    if ((await this.ctx.storage.getAlarm()) === null) await this.set(id, Date.now() + 250);
  }

  async alarm() {
    const id = await this.ctx.storage.get('user');
    const next = await main(this.env).tick(id);
    // A message that came in meanwhile may have asked for an earlier ring.
    const asked = await this.ctx.storage.getAlarm();
    if (next !== null) await this.ctx.storage.setAlarm(asked === null ? next : Math.min(asked, next));
  }
}
