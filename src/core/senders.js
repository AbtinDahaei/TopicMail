import { clip, escapeHtml } from './format.js';
import { isAccessLost, TelegramError } from './errors.js';

/** How many emails of a merged topic are shown again in the topic that stays. */
const COPIES = 20;
const CHOICES = 8;

const NO_REPLY = /(?:^|[-+_.=])(?:no|not|dont|donot|do[-_.]not)[-_.]?reply(?=$|[-+_.=\d])/;
/** Names of mailboxes that programs write from. Ones that people often answer, such as support or info, are left out. */
const AUTOMATIC = new Set(`account accounts alert alerts auto automated billing bounce bounces daemon digest invoice invoices mailer marketing
  news newsletter newsletters noreply notice notices notification notifications notify offers order orders payment payments postmaster promo promotions
  receipt receipts reminder reminders security statement statements system update updates`.split(/\s+/));
/** At these, a name in front of the @ belongs to a person, whatever it says. */
const PERSONAL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net', 'mail.com', 'yandex.com', 'yandex.ru', 'mail.ru']);

const isCode = (word) => /\d/.test(word) || word.length >= 16;

/** Whether an address belongs to a person at a mail provider, not to a company. */
export const personalDomain = (address) => PERSONAL.has(address.slice(address.lastIndexOf('@') + 1));

/** Splits an address of a program into what it is called and its domain. Null for everyone else. */
function automatic(address) {
  const at = address.lastIndexOf('@');
  const [local, domain] = [address.slice(0, at), address.slice(at + 1)];
  if (PERSONAL.has(domain)) return null;
  const noReply = NO_REPLY.exec(local);
  if (noReply) return { name: local.slice(0, noReply.index + noReply[0].length), domain };
  const words = local.split(/[-+_.=]/).filter(Boolean);
  const code = words.findIndex(isCode);
  const names = code < 0 ? words : words.slice(0, code);
  return names.length && names.every((word) => AUTOMATIC.has(word)) ? { name: names.join('-'), domain } : null;
}

/** "@example.com" for the automatic senders there, which share one topic. */
export function automaticDomain(address) {
  const found = automatic(address);
  return found && `@${found.domain}`;
}

/** The address without a code that changes with every email. This is what can be split off a topic. */
export function unitOf(address) {
  const found = automatic(address);
  return found ? `${found.name}@${found.domain}` : address;
}


/** Decides which topic an address belongs to, and merges and splits topics. */
export function createSenders({ db, kv, chat }) {
  const byAddress = async (address) => (await db.exec('SELECT * FROM senders WHERE user = $me AND address = ?', [address]))[0];
  const byTopic = async (topic) => (topic ? (await db.exec('SELECT * FROM senders WHERE user = $me AND topic = ?', [topic]))[0] : undefined);
  const nameOf = (sender) => sender.name || sender.address;
  const label = (sender) => clip(sender.name ? `${sender.name} · ${unitOf(sender.address)}` : unitOf(sender.address), 60);
  const linkTo = async (sender) => {
    const name = `<b>${escapeHtml(clip(nameOf(sender), 128))}</b>`;
    return sender.topic ? `<a href="https://t.me/c/${String(await kv.get('group')).replace(/^-100/, '')}/${sender.topic}">${name}</a>` : name;
  };

  const ownerOf = async (key) => (key ? (await db.exec('SELECT owner FROM aliases WHERE user = $me AND address = ?', [key]))[0]?.owner : undefined);

  /** The address in "senders" that stands for this one. */
  const resolve = async (address) => (await ownerOf(unitOf(address))) ?? (await ownerOf(automaticDomain(address))) ?? address;

  const point = (key, owner, topic = null) => db.exec(
    'INSERT INTO aliases (user, address, owner, topic) VALUES ($me, ?, ?, ?) ON CONFLICT (user, address) DO UPDATE SET owner = excluded.owner, topic = excluded.topic', [key, owner, topic]);

  /** Makes sure that a sender is known. The first automatic one of a domain stands for all of them. */
  async function add({ address, name }) {
    await db.exec(
      `INSERT INTO senders (user, address, name) VALUES ($me, ?, ?)
       ON CONFLICT (user, address) DO UPDATE SET name = CASE WHEN senders.name = '' THEN excluded.name ELSE senders.name END`, [address, name]);
    const domain = automaticDomain(address);
    if (domain) await db.exec('INSERT INTO aliases (user, address, owner) VALUES ($me, ?, ?) ON CONFLICT DO NOTHING', [domain, address]);
  }

  async function countAgain(address) {
    const [last] = await db.exec('SELECT id, date FROM mails WHERE user = $me AND address = ? ORDER BY date DESC, rowid DESC LIMIT 1', [address]);
    await db.exec('UPDATE senders SET last_mail = ?, last_date = ?, shown_thread = NULL WHERE user = $me AND address = ?', [last?.id ?? null, last?.date ?? 0, address]);
  }

  async function merge(from, to) {
    const recent = from.topic ? await db.exec('SELECT id FROM mails WHERE user = $me AND address = ? ORDER BY date DESC, rowid DESC LIMIT ?', [from.address, COPIES]) : [];
    await db.exec('UPDATE aliases SET owner = ? WHERE user = $me AND owner = ?', [to.address, from.address]);
    if (unitOf(from.address) !== unitOf(to.address)) await point(unitOf(from.address), to.address, from.topic);
    await db.exec('UPDATE mails SET address = ? WHERE user = $me AND address = ?', [to.address, from.address]);
    await db.exec('UPDATE drafts SET address = ? WHERE user = $me AND address = ?', [to.address, from.address]);
    await db.exec('DELETE FROM senders WHERE user = $me AND address = ?', [from.address]);
    await countAgain(to.address);
    for (const { id } of recent.reverse()) await db.exec("INSERT INTO inbox (user, kind, mail) VALUES ($me, 'copy', ?) ON CONFLICT DO NOTHING", [id]);
    if (from.topic) {
      await db.exec('INSERT INTO closed (user, topic, owner) VALUES ($me, ?, ?) ON CONFLICT (user, topic) DO UPDATE SET owner = excluded.owner', [from.topic, to.address]);
      await db.exec("INSERT INTO inbox (user, kind, mail) VALUES ($me, 'close', ?) ON CONFLICT DO NOTHING", [String(from.topic)]);
    }
  }

  /** Gives one address, or one kind of automatic address, its own topic again. */
  async function split({ address: unit, owner, topic }) {
    const domain = automaticDomain(unit);
    // When a company's automatic senders were merged into someone else's topic, they leave it together.
    const together = domain && domain !== automaticDomain(owner) && (await ownerOf(domain)) === owner;
    const leaves = (address) => (together ? automaticDomain(address) === domain : unitOf(address) === unit);
    const mine = (await db.exec('SELECT id, meta FROM mails WHERE user = $me AND address = ? ORDER BY date', [owner]))
      .map(({ id, meta }) => ({ id, person: JSON.parse(meta).people.find((p) => leaves(p.address)) })).filter((mail) => mail.person);
    const address = mine.at(-1)?.person.address ?? unit;
    const name = mine.findLast((mail) => mail.person.name)?.person.name ?? '';
    await db.exec('INSERT INTO senders (user, address, name, topic) VALUES ($me, ?, ?, ?) ON CONFLICT (user, address) DO NOTHING', [address, name, topic]);
    for (const alias of await db.exec('SELECT * FROM aliases WHERE user = $me AND owner = ?', [owner])) {
      if (alias.address === unit || (together && (alias.address === domain || leaves(alias.address)))) await point(alias.address, address);
    }
    for (const { id } of mine) {
      await db.exec('UPDATE mails SET address = ? WHERE user = $me AND id = ?', [address, id]);
      await db.exec("UPDATE drafts SET address = ? WHERE user = $me AND reply_to = ? AND state NOT IN ('sent', 'undone')", [address, id]);
      await db.exec("DELETE FROM inbox WHERE user = $me AND kind = 'copy' AND mail = ?", [id]);
    }
    await countAgain(address);
    await countAgain(owner);
    if (topic) {
      await db.exec('DELETE FROM closed WHERE user = $me AND topic = ?', [topic]);
      await db.exec("DELETE FROM inbox WHERE user = $me AND kind = 'close' AND mail = ?", [String(topic)]);
      await chat.topic('reopenForumTopic', topic).catch((error) => {
        // It may still be open. If it was deleted, the next email makes a new one.
        if (error.code !== 400) throw error;
      });
    }
    return byAddress(address);
  }

  /** Merges a topic into another one and says so there. */
  async function join(from, to) {
    await merge(from, to);
    const [alias] = await db.exec('SELECT id FROM aliases WHERE user = $me AND address = ?', [unitOf(from.address)]);
    return chat.send(to.topic, `Mail from <b>${escapeHtml(nameOf(from))}</b> (${escapeHtml(unitOf(from.address))}) arrives here too from now on.`,
      { quiet: true, ...(alias ? { buttons: [[{ text: 'Undo', callback_data: `split:${alias.id}` }]] } : {}) });
  }

  /** The other senders in a sender's topic, latest first. */
  async function guests(sender) {
    const names = new Map();
    for (const { address } of await db.exec("SELECT address FROM aliases WHERE user = $me AND owner = ? AND address NOT LIKE '@%'", [sender.address])) names.set(address, '');
    for (const { meta } of await db.exec('SELECT meta FROM mails WHERE user = $me AND address = ? ORDER BY date', [sender.address])) {
      const { outgoing, people: [from] } = JSON.parse(meta);
      if (!outgoing) names.set(unitOf(from.address), from.name);
    }
    names.delete(unitOf(sender.address));
    return [...names].reverse().map(([address, name]) => ({ address, name }));
  }

  /** The row that says that this address is in the sender's topic. */
  async function guestAlias(sender, address) {
    await db.exec('INSERT INTO aliases (user, address, owner) VALUES ($me, ?, ?) ON CONFLICT DO NOTHING', [address, sender.address]);
    return (await db.exec('SELECT * FROM aliases WHERE user = $me AND address = ?', [address]))[0];
  }

  return {
    resolve, add, byTopic, byAddress, guests, join,
    separate: async (sender, address) => split(await guestAlias(sender, address)),

    /** Joins topics made before automatic senders shared one. Does nothing once that is done. */
    async mergeAutomatic() {
      const groups = new Map();
      const rows = await db.exec(
        'SELECT s.*, (SELECT COUNT(*) FROM mails m WHERE m.user = s.user AND m.address = s.address) AS mails FROM senders s WHERE s.user = $me ORDER BY s.topic IS NULL, mails DESC, s.last_date DESC');
      for (const sender of rows) {
        const domain = automaticDomain(sender.address);
        // One that the owner split off stays apart.
        if (domain && (await ownerOf(unitOf(sender.address))) !== sender.address) groups.set(domain, [...(groups.get(domain) ?? []), sender]);
      }
      for (const [domain, [first, ...others]] of groups) {
        if (!(await ownerOf(domain))) await point(domain, first.address);
        for (const other of others) await merge(other, first);
      }
    },

    /** Closes a topic whose mail now arrives in another one. */
    async close(topic) {
      const [row] = await db.exec('SELECT owner FROM closed WHERE user = $me AND topic = ?', [topic]);
      const to = row && await byAddress(await resolve(row.owner));
      if (!to) return;
      try {
        await chat.send(topic, `This topic was merged into ${await linkTo(to)}. Up to ${COPIES} of the latest emails were copied there, and new ones arrive there. You can delete this topic.`, { quiet: true });
        await chat.topic('closeForumTopic', topic);
      } catch (error) {
        // The owner may have deleted it already.
        if (!(error instanceof TelegramError && error.code === 400) || isAccessLost(error)) throw error;
      }
    },

    /** The topic that took over a closed one, as a link. */
    async mergedInto(topic) {
      const [row] = topic ? await db.exec('SELECT owner FROM closed WHERE user = $me AND topic = ?', [topic]) : [];
      const to = row && await byAddress(await resolve(row.owner));
      return to ? linkTo(to) : null;
    },

    async offerMerge(sender, words, say) {
      const wanted = words.toLowerCase();
      const end = (address) => address.split(/[@.]/).slice(-2).join('.');
      const others = (await db.exec('SELECT * FROM senders WHERE user = $me AND topic IS NOT NULL AND address <> ? ORDER BY last_date DESC', [sender.address]))
        .filter((other) => `${other.name} ${other.address}`.toLowerCase().includes(wanted));
      if (!others.length) return say(wanted ? 'There is no other topic with that name or address.' : 'There is no other topic yet.');
      const near = (other) => Number(other.name !== '' && other.name === sender.name) + Number(end(other.address) === end(sender.address));
      const shown = others.sort((a, b) => near(b) - near(a)).slice(0, CHOICES);
      const more = others.length > shown.length ? '\n\nNot in the list? Write part of its name or address: <code>/merge sara</code>' : '';
      return say(`Where should mail from <b>${escapeHtml(nameOf(sender))}</b> arrive from now on? This topic is then closed.${more}`,
        shown.map((other) => [{ text: label(other), callback_data: `merge:${sender.topic}:${other.topic}` }]));
    },

    async offerSplit(sender, say) {
      const others = await guests(sender);
      if (!others.length) return say('Only one sender writes in this topic, so there is nothing to split.');
      const buttons = [];
      for (const other of others.slice(0, CHOICES)) {
        const { id } = await guestAlias(sender, other.address);
        buttons.push([{ text: label(other), callback_data: `split:${id}` }]);
      }
      return say('Which sender should get a topic of its own?', buttons);
    },

    async tap(query) {
      const [action, first, second] = query.data.split(':');
      const answer = (text) => chat.call('answerCallbackQuery', { callback_query_id: query.id, text }).catch(() => {}); // an old tap can no longer be answered
      const show = (html) => chat.edit(query.message.message_id, html);
      if (action === 'merge') {
        const [from, to] = [await byTopic(Number(first)), await byTopic(Number(second))];
        if (!from || !to || from === to) return answer('One of these topics has changed. Write /merge again.');
        await join(from, to);
        await answer('Merged');
        return show(`Merged into ${await linkTo(to)}.`);
      }
      const [alias] = await db.exec('SELECT * FROM aliases WHERE user = $me AND id = ?', [Number(first)]);
      // An address that stands for its topic has nothing left to be split from.
      if (!alias || unitOf(alias.owner) === alias.address) return answer('This sender already has its own topic.');
      const sender = await split(alias);
      await answer('Done');
      return show(sender.topic ? `${await linkTo(sender)} has its own topic again.` : `<b>${escapeHtml(nameOf(sender))}</b> gets its own topic with the next email.`);
    },
  };
}
