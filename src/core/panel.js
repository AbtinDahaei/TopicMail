import { RELEASES, VERSION } from './changelog.js';
import { MAKER_URL } from './maker.js';

const DAY = 24 * 60 * 60_000;
const DAYS = 7;
/** A look for mail that is this fresh is not repeated. */
const FRESH = 15_000;
const MAX_SENDERS = 500;
const CHANNEL = 'https://t.me/TopicMailNews';

/** What these ask for is in the database, so they don't have to wait until other work of the person is done. */
export const QUICK = new Set(['state', 'last', 'sender', 'look', 'add', 'drop']);

/** What the mini app shows and changes, for one person. */
export function createPanel({ config, db, kv, settings, words, senders, setup, now }) {
  /** How many emails came on each of the last days, today last. `offset` is the person's, as in getTimezoneOffset(). */
  async function week(offset) {
    const minutes = Number.isFinite(offset) ? Math.max(-840, Math.min(840, offset)) : 0;
    const local = now() - minutes * 60_000;
    const start = local - (local % DAY) - (DAYS - 1) * DAY + minutes * 60_000;
    const counts = Array(DAYS).fill(0);
    const rows = await db.exec(
      "SELECT CAST((date - ?) / ? AS INTEGER) AS day, COUNT(*) AS n FROM mails WHERE user = $me AND date >= ? AND NOT json_extract(meta, '$.outgoing') GROUP BY day", [start, DAY, start]);
    for (const { day, n } of rows) if (day < DAYS) counts[day] = n;
    return counts;
  }

  async function last() {
    const [{ waiting }] = await db.exec("SELECT COUNT(*) AS waiting FROM inbox WHERE user = $me AND kind = 'mail'");
    return { now: now(), last: await kv.get('last_poll'), ended: Boolean(await kv.get('login_ended')), waiting };
  }

  const people = async () => (await db.exec(
    'SELECT address, name, topic, last_date AS last FROM senders WHERE user = $me AND topic IS NOT NULL ORDER BY last_date DESC LIMIT ?', [MAX_SENDERS]));

  async function state({ offset }) {
    const group = await kv.get('group');
    const [address] = (await kv.get('me')) ?? [];
    return {
      ...await last(), address: address ?? null, hosted: Boolean(config.hosted),
      // The link to a topic is this and the topic's number.
      group: group ? `https://t.me/c/${String(group).replace(/^-100/, '')}/` : null,
      settings: await settings.all(), choices: settings.choices, words: await words.lists(), week: await week(offset), senders: group ? await people() : [],
      version: VERSION, changes: RELEASES[0].changes, channel: CHANNEL, maker: MAKER_URL,
    };
  }

  const find = async (address) => (typeof address === 'string' ? senders.byAddress(address) : undefined);
  const list = (name) => (['good', 'bad'].includes(name) ? name : null);
  const gone = { error: 'This sender has changed. Open the app again.' };

  const actions = {
    state,
    last,
    /** Lets the next look for mail start right away. */
    async look() {
      if (now() - ((await kv.get('last_poll')) ?? 0) > FRESH) await kv.delete('next_poll');
      return last();
    },
    async set({ name, value }) {
      if (!settings.allows(name, value)) return null;
      await settings.choose(name, value);
      return { settings: await settings.all() };
    },
    async add({ list: name, text }) {
      if (!list(name) || typeof text !== 'string') return null;
      const notes = await words.insert(name, text);
      return { words: await words.lists(), notes };
    },
    async drop({ list: name, word }) {
      if (!list(name) || typeof word !== 'string') return null;
      await words.remove(name, word);
      return { words: await words.lists() };
    },
    /** Who else writes in this sender's topic. */
    async sender({ address }) {
      const sender = await find(address);
      return sender ? { also: await senders.guests(sender) } : gone;
    },
    async merge({ from, to }) {
      const [source, target] = [await find(from), await find(to)];
      if (!source?.topic || !target?.topic || source.address === target.address) return gone;
      await senders.join(source, target);
      return { senders: await people() };
    },
    async split({ address, unit }) {
      const sender = await find(address);
      if (!sender || !(await senders.guests(sender)).some((guest) => guest.address === unit)) return gone;
      await senders.separate(sender, unit);
      return { senders: await people() };
    },
    async connect() {
      await setup.guide();
      return {};
    },
    async logout() {
      return await setup.leave() ? { out: true } : { error: 'Google could not be reached. Nothing was deleted. Try again in a moment.' };
    },
  };

  /** Answers one request of the app, or null if there is no such thing. */
  return async ({ action, ...params }) => (Object.hasOwn(actions, action) ? actions[action](params) : null);
}
