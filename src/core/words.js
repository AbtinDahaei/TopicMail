import { escapeHtml } from './format.js';

const MAX_WORDS = 50;
const MAX_LENGTH = 50;
/** How long a list that was opened takes what is typed next as new words. */
const TYPING_TIME = 10 * 60_000;
/** Telegram has no colored text, so a green or red sign stands before each word. */
export const LISTS = {
  good: { icon: '✅', title: 'Good words', about: 'What you like to see in an email, such as <i>remote</i>.' },
  bad: { icon: '❌', title: 'Bad words', about: 'What puts you off, such as <i>unpaid</i>.' },
};

const tidy = (word) => word.trim().replace(/\s+/g, ' ');
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
/** A short name for a word in a button, whose data can't hold a long one. */
const key = (word) => [...word].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) >>> 0, 7).toString(36);

/** The good and bad words that one person looks for in their mail. */
export function createWords({ kv, now }) {
  const lists = async () => ({ good: [], bad: [], ...await kv.get('words') });

  /** The screen of one list. While it is open, words can be typed. */
  async function open(name, note = '') {
    const { icon, title, about } = LISTS[name];
    const words = (await lists())[name];
    await kv.set('typing_words', { name, until: now() + TYPING_TIME });
    const buttons = [];
    for (let i = 0; i < words.length; i += 2) {
      buttons.push(words.slice(i, i + 2).map((word) => ({ text: `🗑 ${word}`, callback_data: `set:drop:${name}:${key(word)}` })));
    }
    buttons.push([{ text: '‹ Back', callback_data: 'set:menu' }]);
    const html = [
      `${icon} <b>${title}</b>\n${about} I mark them with ${icon} in new mail and count them at the top.`,
      ...(words.length ? [words.map((word) => `${icon} <b>${escapeHtml(word)}</b>`).join('\n')] : []),
      ...(note ? [note] : []),
      `✏️ Send me words to add, with commas between them.${words.length ? ' Tap a word to remove it.' : ''}`,
    ].join('\n\n');
    return { html, buttons };
  }

  /** Adds words that were typed, and says what could not be added. A word is in one list only, so the other one loses it. */
  async function insert(name, text) {
    const typed = text.split(/[,،\n]/).map(tidy).filter(Boolean);
    const all = await lists();
    const other = name === 'good' ? 'bad' : 'good';
    const notes = [];
    if (typed.some((word) => word.length > MAX_LENGTH)) notes.push(`A word or phrase can have at most ${MAX_LENGTH} characters.`);
    for (const word of typed) {
      if (word.length > MAX_LENGTH || all[name].some((known) => same(known, word))) continue;
      if (all[name].length >= MAX_WORDS) {
        notes.push(`A list can have at most ${MAX_WORDS} words.`);
        break;
      }
      all[name].push(word);
      all[other] = all[other].filter((known) => !same(known, word));
    }
    await kv.set('words', all);
    return notes;
  }

  const add = async (name, text) => open(name, (await insert(name, text)).map((note) => `⚠️ ${note}`).join('\n'));

  async function remove(name, word) {
    const all = await lists();
    await kv.set('words', { ...all, [name]: all[name].filter((known) => known !== word) });
  }

  return {
    lists, open, add, insert, remove,
    async drop(name, id) {
      const all = await lists();
      await kv.set('words', { ...all, [name]: all[name].filter((word) => key(word) !== id) });
      return open(name);
    },
    close: () => kv.delete('typing_words'),
    /** Takes a message as new words if a list is open. Null if none is. */
    async typed(text) {
      const typing = await kv.get('typing_words');
      return typing && typing.until > now() ? add(typing.name, text) : null;
    },
  };
}

const LETTER = '[\\p{L}\\p{M}\\p{N}_\\u200c]'; // the last one joins parts of a Persian word

/** Where the words stand in a text: [{ start, end, icon }] in order, never overlapping. */
export function findWords(text, { good, bad }) {
  const words = [...good.map((word) => ({ word, icon: LISTS.good.icon })), ...bad.map((word) => ({ word, icon: LISTS.bad.icon }))]
    .sort((a, b) => b.word.length - a.word.length); // so that "not remote" wins over "not"
  if (!words.length) return [];
  const pattern = words.map(({ word }) => `(${word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&').replaceAll(' ', '\\s+')})`).join('|');
  // A sign inside an address would break the link that Telegram makes of it.
  const addresses = [...text.matchAll(/\S+/g)].filter(([part]) => /:\/\/|www\.|@/i.test(part)).map((m) => [m.index, m.index + m[0].length]);
  const found = [];
  let next = 0;
  for (const match of text.matchAll(new RegExp(`(?<!${LETTER})(?:${pattern})(?!${LETTER})`, 'giu'))) {
    const start = match.index;
    const end = start + match[0].length;
    while (addresses[next]?.[1] <= start) next++;
    if (addresses[next]?.[0] < end) continue;
    found.push({ start, end, icon: words[match.slice(1).findIndex((group) => group !== undefined)].icon });
  }
  return found;
}

/** The line at the top of an email, such as "✅ 3 · ❌ 1", or nothing if no word was found. */
export function summary(found) {
  if (!found.length) return '';
  const count = (icon) => found.filter((mark) => mark.icon === icon).length;
  return `${LISTS.good.icon} <b>${count(LISTS.good.icon)}</b> · ${LISTS.bad.icon} <b>${count(LISTS.bad.icon)}</b>`;
}
