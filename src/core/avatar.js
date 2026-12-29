import { escapeHtml } from './format.js';
import { GmailError, isAccessLost, TelegramError } from './errors.js';
import { personalDomain } from './senders.js';

/** How long a sender's picture is trusted before it is looked up again. */
const CHECK_EVERY = 7 * 24 * 60 * 60_000;
/** After Google refused to show the contacts, they are left alone for this long. */
const CONTACTS_REST = 60 * 60_000;
const CONTACT_PAGES = 5;
/** Smaller icons look bad when Telegram scales them up. */
const MIN_WIDTH = 32;

/** The company's own domain may have the icon when the one that writes mail has none. */
function domainsOf(address) {
  const domain = address.slice(address.lastIndexOf('@') + 1);
  const labels = domain.split('.');
  const short = labels.at(-1).length === 2 && /^(co|com|org|net|ac|gov|edu)$/.test(labels.at(-2));
  return [...new Set([domain, labels.slice(short ? -3 : -2).join('.')])];
}

/** The picture file in these bytes, if it is a PNG or JPEG that is big enough. */
function picture(bytes) {
  const [a, b] = bytes;
  if (a === 0xff && b === 0xd8) return { name: 'logo.jpg', type: 'image/jpeg', bytes };
  if (a !== 0x89 || b !== 0x50 || bytes.length < 24) return null;
  const width = (bytes[18] << 8) + bytes[19];
  return width >= MIN_WIDTH ? { name: 'logo.png', type: 'image/png', bytes } : null;
}

const fingerprint = (bytes) => `${bytes.length}:${bytes.reduce((hash, byte) => Math.imul(hash ^ byte, 16777619) >>> 0, 2166136261)}`;

/** Puts a contact's photo, or a company's logo, on the pinned card of its topic. */
export function createAvatars({ db, kv, gmail, http, chat, log, now }) {
  /** The address of the photo saved in Google Contacts, "" if there is none, or null if contacts can't be read. */
  async function contactPhoto(address) {
    if (((await kv.get('contacts_off')) ?? 0) > now() - CONTACTS_REST) return null;
    let page;
    try {
      for (let i = 0; i < CONTACT_PAGES; i++) {
        const { connections = [], nextPageToken } = await gmail.contacts(page);
        const person = connections.find((c) => c.emailAddresses?.some((e) => e.value.toLowerCase() === address));
        if (person) return person.photos?.find((photo) => !photo.default)?.url ?? '';
        page = nextPageToken;
        if (!page) break;
      }
    } catch (error) {
      // The login may be older than this permission, or the People API is not turned on.
      if (!(error instanceof GmailError && error.status === 403)) throw error;
      log(`contacts: ${error.message}`);
      await kv.set('contacts_off', now());
      return null;
    }
    return '';
  }

  async function load(url) {
    const response = await http(url);
    return response.ok ? picture(new Uint8Array(await response.arrayBuffer())) : null;
  }

  async function logo(address) {
    if (personalDomain(address)) return null;
    for (const domain of domainsOf(address)) {
      // Google's icon service learns the domain and nothing else.
      const found = await load(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`);
      if (found) return found;
    }
    return null;
  }

  async function update(sender) {
    const photo = await contactPhoto(sender.address);
    // Not knowing about the photo, the sender is looked at again with the next email.
    if (photo === null) await db.exec('UPDATE senders SET avatar_checked = 0 WHERE user = $me AND address = ?', [sender.address]);
    const file = (photo && await load(photo.replace(/=s\d+(-c)?$/, '=s512'))) || await logo(sender.address);
    if (!file) return;
    const print = fingerprint(file.bytes);
    if (print === sender.avatar) return;
    const caption = `📧 <code>${escapeHtml(sender.address)}</code>`;
    // Topics from before cards were remembered got theirs as the message right after the topic was made.
    let card = sender.card ?? sender.topic + 1;
    try {
      await chat.picture(card, file, caption);
    } catch (error) {
      if (!(error instanceof TelegramError && /message to edit not found|can't be edited|MESSAGE_ID_INVALID/i.test(error.message))) throw error;
      card = await chat.pinned(sender.topic, caption);
      await chat.picture(card, file, caption);
    }
    await db.exec('UPDATE senders SET card = ?, avatar = ? WHERE user = $me AND address = ?', [card, print, sender.address]);
  }

  return {
    /** Whether it is time to look at this sender's picture. */
    async due(address) {
      const [sender] = await db.exec('SELECT avatar_checked FROM senders WHERE user = $me AND address = ?', [address]);
      return Boolean(sender) && sender.avatar_checked <= now() - CHECK_EVERY;
    },

    /** A picture is a nicety, so only Telegram asking to wait, or the group being gone, is passed on. */
    async refresh(address) {
      const [sender] = await db.exec('SELECT * FROM senders WHERE user = $me AND address = ?', [address]);
      if (!sender?.topic) return;
      await db.exec('UPDATE senders SET avatar_checked = ? WHERE user = $me AND address = ?', [now(), address]);
      try {
        await update(sender);
      } catch (error) {
        if (error.code === 429 || isAccessLost(error)) {
          await db.exec('UPDATE senders SET avatar_checked = 0 WHERE user = $me AND address = ?', [address]);
          throw error;
        }
        log(`avatar: ${error.name}: ${error.message}`);
      }
    },
  };
}
