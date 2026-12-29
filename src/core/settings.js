import { escapeHtml } from './format.js';
import { LISTS } from './words.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** What the owner can choose, with the values that hold until they do. */
const CHOICES = {
  undo: { start: 30, values: [10, 30, 60, 300] }, // seconds
  check: { start: 1, values: [1, 5, 15, 30] }, // minutes
  promotions: { start: true, values: [true, false] },
  read: { start: true, values: [true, false] }, // on a reaction
};
const count = (number, unit) => `${number} ${unit}${number === 1 ? '' : 's'}`;
export const duration = (seconds) => (seconds < 60 ? count(seconds, 'second') : count(seconds / 60, 'minute'));
const every = (minutes) => (minutes === 1 ? 'every minute' : minutes === 60 ? 'every hour' : `every ${minutes} minutes`);

function ago(ms) {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 1) return 'less than a minute ago';
  if (minutes < 60) return `${count(minutes, 'minute')} ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${count(hours, 'hour')} ago` : `${Math.floor(hours / 24)} days ago`;
}

/** How each setting is shown. */
const SCREENS = {
  undo: { icon: '↩️', title: 'Time to undo', about: 'How long an email waits before it is sent.', value: (s) => (s < 60 ? `${s} s` : `${s / 60} min`) },
  check: { icon: '🔄', title: 'Look for mail', about: 'How often I look in Gmail.', value: every },
  promotions: {
    icon: '🏷', title: 'Promotions', about: "Mail in Gmail's Promotions and Social tabs. What is not shown stays in Gmail.",
    value: (shown) => (shown ? 'shown' : "don't show"),
  },
  read: {
    icon: '👀', title: 'Mark as read', about: 'React to an email to mark it as read in Gmail. Telegram does not tell bots what you only look at.',
    value: (on) => (on ? 'on reaction' : 'off'),
  },
};

/** What the owner has set. */
export function createSettings({ db, kv, words, checkStart, appUrl }) {
  const starts = { check: checkStart };
  const get = async (name) => (await kv.get('settings'))?.[name] ?? starts[name] ?? CHOICES[name].start;

  /** The first screen: one button for each setting, saying what it is set to. */
  async function main() {
    await words.close();
    const app = await appUrl?.();
    const buttons = app ? [[{ text: '✨ Open the app', web_app: { url: app } }]] : [];
    for (const [name, screen] of Object.entries(SCREENS)) {
      buttons.push([{ text: `${screen.icon} ${screen.title}: ${screen.value(await get(name))}`, callback_data: `set:open:${name}` }]);
    }
    const lists = await words.lists();
    for (const [name, { icon, title }] of Object.entries(LISTS)) {
      buttons.push([{ text: `${icon} ${title}: ${lists[name].length || 'none'}`, callback_data: `set:words:${name}` }]);
    }
    return { html: '⚙️ <b>Settings</b>\nTap one to change it.', buttons };
  }

  /** The screen of one setting, with its choices two to a row so that they fit a phone. */
  async function open(name) {
    const { icon, title, about, value: label } = SCREENS[name];
    const current = await get(name);
    const choices = CHOICES[name].values.map((value, i) => {
      const text = label(value);
      return { text: `${value === current ? '✅ ' : ''}${text[0].toUpperCase()}${text.slice(1)}`, callback_data: `set:${name}:${i}` };
    });
    const buttons = [];
    for (let i = 0; i < choices.length; i += 2) buttons.push(choices.slice(i, i + 2));
    buttons.push([{ text: '‹ Back', callback_data: 'set:menu' }]);
    return { html: `${icon} <b>${title}</b>\n${about}`, buttons };
  }

  /** Stores a choice. False if it was the choice already. */
  async function choose(name, value) {
    if (value === await get(name)) return false;
    await kv.set('settings', { ...await kv.get('settings'), [name]: value });
    if (name === 'check') await kv.delete('next_poll');
    // A running countdown says how long it is, so it starts again with the new time.
    if (name === 'undo') await db.exec("UPDATE drafts SET send_at = NULL, dirty = 1 WHERE user = $me AND state = 'writing' AND send_at IS NOT NULL");
    return true;
  }

  /** What the message becomes after a tap on one of its buttons, or null to leave it. */
  async function tap(data) {
    const [, name, part, word] = data.split(':');
    if (name === 'menu') return main();
    if (name === 'words' || name === 'drop') {
      if (!Object.hasOwn(LISTS, part)) return null;
      return name === 'words' ? words.open(part) : words.drop(part, word);
    }
    if (name === 'open') return Object.hasOwn(SCREENS, part) ? open(part) : null;
    const value = Object.hasOwn(CHOICES, name) ? CHOICES[name].values[Number(part)] : undefined;
    return value !== undefined && await choose(name, value) ? open(name) : null;
  }

  return {
    menu: main, tap, every, choose,
    choices: Object.fromEntries(Object.entries(CHOICES).map(([name, { values }]) => [name, values])),
    allows: (name, value) => Object.hasOwn(CHOICES, name) && CHOICES[name].values.includes(value),
    async all() {
      const all = {};
      for (const name of Object.keys(CHOICES)) all[name] = await get(name);
      return all;
    },
    undoSeconds: () => get('undo'),
    undoTime: async () => (await get('undo')) * SECOND,
    checkMinutes: () => get('check'),
    checkEvery: async () => (await get('check')) * MINUTE,
    showsPromotions: () => get('promotions'),
    marksRead: () => get('read'),
  };
}

/** The answer to /status. `group` is a link to the mail group, or null if there is none. */
export async function report({ db, kv, settings, now, group, version, login }) {
  const [address] = (await kv.get('me')) ?? [];
  const last = await kv.get('last_poll');
  const ended = await kv.get('login_ended');
  const [{ waiting }] = await db.exec("SELECT COUNT(*) AS waiting FROM inbox WHERE user = $me AND kind = 'mail'");
  let state = '✅ <b>TopicMail is working</b>';
  if (!group) state = '⏸ <b>Paused: no mail group is connected.</b> Write /connect.';
  else if (ended) state = `⚠️ <b>The Google login has ended.</b> ${login}.`;
  return [
    `${state}\n`,
    `📧 Account: ${address ? escapeHtml(address) : 'not known yet'}`,
    ...(group ? [`👥 Group: ${group}`] : []),
    `🔄 Last look for mail: ${last ? ago(now() - last) : 'not yet'} (${settings.every(await settings.checkMinutes())})`,
    ...(waiting ? [`📥 Waiting to be posted: ${count(waiting, 'email')}`] : []),
    `🏷 Version: ${version}`,
  ].join('\n');
}
