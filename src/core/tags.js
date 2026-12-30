import { GmailError } from './errors.js';
import { clip } from './format.js';

const HOUR = 60 * 60_000;
const MAX_TAGS = 5;
const MAX_LENGTH = 50;
/** Gmail's own tabs. Its other labels, such as INBOX or UNREAD, are not folders that say something about a mail. */
const TABS = {
  CATEGORY_SOCIAL: 'Social', CATEGORY_PROMOTIONS: 'Promotions', CATEGORY_UPDATES: 'Updates', CATEGORY_FORUMS: 'Forums',
};

/** A folder's name as a hashtag. Telegram ends a hashtag at any other sign, and needs a letter in it. */
export function hashtag(name) {
  const plain = name.normalize('NFC').replaceAll('\ufe0f', '');
  const tag = clip(plain.split(/[^\p{L}\p{Nd}_\u200c]+/u).filter(Boolean).join('_'), MAX_LENGTH);
  // Without its combining marks, a word of some languages would be a different one.
  return /\p{L}/u.test(tag) && !/\p{M}/u.test(plain) ? `#${tag}` : clip(name.trim(), MAX_LENGTH);
}

/** The Gmail folders of a mail, as tags. Folder names are kept in memory only. */
export function createTags({ gmail, now, log }) {
  let names = new Map();
  let until = 0;

  async function namesOf(ids) {
    if (until <= now() || ids.some((id) => !names.has(id))) {
      const { labels = [] } = await gmail.labels();
      names = new Map(labels.map(({ id, name }) => [id, name]));
      until = now() + HOUR;
    }
    return ids.map((id) => names.get(id)).filter(Boolean);
  }

  return async (labels = []) => {
    const own = labels.filter((id) => !/^[A-Z_]+$/.test(id)); // Gmail's own ones are in capitals
    let folders = [];
    try {
      if (own.length) folders = await namesOf(own);
    } catch (error) {
      if (!(error instanceof GmailError)) throw error;
      log(`tags: ${error.message}`); // the mail matters more than its tags
    }
    const tabs = labels.map((id) => TABS[id]).filter(Boolean);
    return [...new Set([...folders, ...tabs].map(hashtag))].slice(0, MAX_TAGS);
  };
}
