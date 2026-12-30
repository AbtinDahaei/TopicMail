import { how } from './how.js';
import { clip, escapeHtml, markWords, renderBody } from './format.js';
import { findWords, summary } from './words.js';
import { parseMail, parseMeta } from './mime.js';
import { automaticDomain } from './senders.js';
import { slim } from './store.js';
import { GmailError, isAccessLost, LoginEndedError, TelegramError } from './errors.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How far back the first import goes. */
const FIRST_DAYS = 3;
const RECHECK_DAYS = 7;
const TRIES = 5;
const MAX_TEXT = 3500;
export const MAX_FILE = 10 * 1024 * 1024;
/** Smaller inline pictures are nearly always logos in a signature. */
const MIN_INLINE = 15 * 1024;
/** Gmail's tabs that a setting can leave out. */
const SKIPPABLE = ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL'];
const HISTORY_PAGES = 10;
const LIST_PAGES = 10;

const size = (bytes) => (bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Brings mail from Gmail into Telegram. */
export function createInbox({ config, db, kv, gmail, chat, senders, settings, words, tagsOf, avatars, now, log, run }) {
  const wanted = (labels = []) => (labels.includes('INBOX') || labels.includes('SENT'))
    && !['DRAFT', 'SPAM', 'TRASH', 'CHAT'].some((label) => labels.includes(label));

  async function enqueue(kind, mail, data = '') {
    if (kind !== 'file' && (await db.exec('SELECT 1 FROM mails WHERE user = $me AND id = ?', [mail])).length) return;
    await db.exec('INSERT INTO inbox (user, kind, mail, data) VALUES ($me, ?, ?, ?) ON CONFLICT DO NOTHING', [kind, mail, data]);
  }

  /** Lists mail by date. Used at the start, and when Gmail no longer has the changes since the last look. */
  async function listSince(since) {
    const { emailAddress, historyId } = await gmail.profile();
    await addMe(emailAddress);
    await enqueueSince(since);
    await kv.set('history', historyId);
  }

  async function enqueueSince(since) {
    const ids = [];
    let page;
    for (let i = 0; i < LIST_PAGES; i++) {
      const result = await gmail.list(`{in:inbox in:sent} after:${Math.floor(since / 1000)}`, page);
      ids.push(...(result.messages ?? []).map((m) => m.id));
      page = result.nextPageToken;
      if (!page) break;
    }
    for (const id of ids.reverse()) await enqueue('mail', id);
  }

  async function addMe(address) {
    const me = (await kv.get('me')) ?? [];
    if (!me.includes(address.toLowerCase())) await kv.set('me', [...me, address.toLowerCase()]);
  }

  async function poll() {
    const start = await kv.get('history');
    const last = (await kv.get('last_poll')) ?? now() - FIRST_DAYS * DAY;
    const startedAt = now();
    if (!start) await listSince(last);
    else {
      // Versions before this mark gave up on some mail that can be shown now.
      if (!(await kv.get('rechecked'))) await enqueueSince(now() - RECHECK_DAYS * DAY);
      try {
        let page;
        for (let i = 0; i < HISTORY_PAGES; i++) {
          const result = await gmail.history(start, page);
          for (const record of result.history ?? []) {
            for (const { message } of record.messagesAdded ?? []) {
              if (wanted(message.labelIds)) await enqueue('mail', message.id);
            }
          }
          page = result.nextPageToken;
          // After a partial read, carry on from the last change that was seen.
          const seen = page ? result.history?.at(-1)?.id : result.historyId;
          if (seen) await kv.set('history', seen);
          if (!page) break;
        }
      } catch (error) {
        if (!(error instanceof GmailError && error.status === 404)) throw error;
        await listSince(last - 60 * MINUTE);
      }
    }
    await kv.set('rechecked', true);
    await kv.set('last_poll', startedAt);
  }

  const standsFor = async (person) => ({ ...person, address: await senders.resolve(person.address) });

  /** The address whose topic a mail belongs to. */
  async function topicOwner(mail) {
    if (!mail.outgoing) return standsFor(mail.from);
    await addMe(mail.from.address);
    const me = await kv.get('me');
    const everyone = [...mail.to, ...mail.cc, ...mail.bcc];
    const other = await standsFor(everyone.find((p) => !me.includes(p.address)) ?? everyone[0] ?? mail.from);
    if ((await db.exec('SELECT 1 FROM senders WHERE user = $me AND address = ?', [other.address])).length) return other;
    // Some services use a different address for every answer. Keep those in the conversation's topic.
    const [before] = await db.exec(
      'SELECT s.address, s.name FROM mails m JOIN senders s ON s.user = m.user AND s.address = m.address WHERE m.user = $me AND m.thread = ? ORDER BY m.date DESC LIMIT 1', [mail.thread]);
    return before ?? other;
  }

  async function save(mail) {
    const { segments, files, ...meta } = mail;
    const owner = await topicOwner(meta);
    await senders.add(owner);
    return owner.address;
  }

  async function remember(mail, address) {
    await db.exec('INSERT INTO mails (user, id, address, thread, date, meta) VALUES ($me, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
      [mail.id, address, mail.thread, mail.date, JSON.stringify(slim(mail, (await kv.get('me')) ?? []))]);
    await db.exec('UPDATE senders SET last_mail = ?, last_date = ? WHERE user = $me AND address = ? AND last_date <= ?', [mail.id, mail.date, address, mail.date]);
  }

  /** The message in the topic that shows the mail which this one answers. */
  async function answered(mail, topic) {
    const ids = [mail.inReplyTo, ...mail.references.split(' ').reverse()].filter(Boolean);
    if (!ids.length) return undefined; // Gmail also groups mail that only has the same subject
    const thread = (await db.exec('SELECT id, date, meta FROM mails WHERE user = $me AND thread = ? AND id <> ? ORDER BY date DESC', [mail.thread, mail.id]))
      .map((row) => ({ ...row, messageId: JSON.parse(row.meta).messageId }));
    const direct = ids.map((id) => thread.find((other) => other.messageId === id)).filter(Boolean);
    for (const { id } of [...direct, ...thread.filter((other) => other.date <= mail.date)]) {
      const message = await chat.findMail(id, topic);
      if (message) return message;
    }
    return undefined;
  }

  /** Mail that the owner chose not to see here. It stays in Gmail, and nothing about it is kept. */
  const leftOut = async (labels = []) => SKIPPABLE.some((label) => labels.includes(label)) && !(await settings.showsPromotions());

  async function show(item) {
    const raw = await gmail.message(item.mail);
    const mail = parseMail(raw);
    if (item.kind === 'mail' && !mail.outgoing && await leftOut(raw.labelIds)) return;
    const [before] = item.kind === 'copy' ? await db.exec('SELECT address FROM mails WHERE user = $me AND id = ?', [mail.id]) : [];
    const address = before?.address ?? await save(mail);
    const [sender] = await db.exec('SELECT * FROM senders WHERE user = $me AND address = ?', [address]);
    const me = (await kv.get('me')) ?? [];

    const others = [...mail.to, ...mail.cc].filter((p) => !me.includes(p.address) && p.address !== address);
    const files = mail.files.filter((f) => !(f.inline && f.size < MIN_INLINE));
    const tooBig = files.filter((f) => f.size > MAX_FILE);
    // Only what others write is judged.
    const lists = mail.outgoing ? { good: [], bad: [] } : await words.lists();
    const subject = sender.shown_thread === mail.thread ? '' : renderable(mail.subject);
    const inSubject = findWords(subject, lists);
    const marks = findWords(mail.segments.map(({ text }) => text).join(''), lists);
    const head = [summary([...inSubject, ...marks])].filter(Boolean);
    const { name, address: from } = mail.from;
    const who = `<b>${escapeHtml(clip(name || (mail.outgoing ? 'You' : from), 100))}</b>`;
    // Several people can share a topic after a merge, so their address tells them apart.
    const domain = automaticDomain(from);
    const guest = !mail.outgoing && name && from !== sender.address && !(domain && domain === automaticDomain(sender.address));
    head.push(`${mail.outgoing ? '📤' : '👤'} ${who}${guest ? ` · ${escapeHtml(from)}` : ''}`);
    if (subject) head.push(`<b>${markWords(subject, inSubject, { tag: 'u' })}</b>`);
    if (others.length) {
      const names = others.slice(0, 10).map((p) => p.name || p.address).join(', ');
      head.push(`<i>Also to: ${escapeHtml(names.slice(0, 300))}${others.length > 10 ? ` and ${others.length - 10} more` : ''}</i>`);
    }
    const tags = (await tagsOf(raw.labelIds)).join(' ');
    if (tags) head.push(`🏷 ${escapeHtml(tags)}`);
    const room = MAX_TEXT - tags.length;
    const foot = [];
    if (tooBig.length) foot.push(...tooBig.slice(0, 5).map((f) => `📎 ${escapeHtml(f.name.slice(0, 80))} (${size(f.size)}, open it in Gmail)`));
    const page = (text, ...notes) => [head.join('\n'), text, [...notes.filter(Boolean).map((note) => `<i>${note}</i>`), ...foot].join('\n')].filter(Boolean).join('\n\n') || '📎';
    const full = () => {
      const { html, cut, unlinked } = renderBody(mail.segments, room, { marks });
      return page(html || (files.length ? '' : '<i>(no text)</i>'), cut && '… continues in Gmail', unlinked && 'Some links are left out. Open it in Gmail to see them.');
    };
    // If Telegram refuses the text, a simpler form is better than none.
    const forms = [
      full,
      full, // without the link to the mail it answers
      () => page(renderBody(mail.segments, room, { links: false, marks }).html, 'Shown without its links. Open it in Gmail to see them.'),
      () => page('', "The text can't be shown here. Open it in Gmail."),
    ];
    const link = `https://mail.google.com/mail/?authuser=${encodeURIComponent(me[0] ?? '')}#all/${mail.thread}`;

    const quiet = item.kind === 'copy' || mail.outgoing || !mail.unread || mail.date < now() - 60 * MINUTE;
    const buttons = [[{ text: 'Open in Gmail', url: link }]];
    let message;
    let shownIn;
    for (let first = true; !message; first = false) {
      const html = forms.shift()();
      try {
        message = await chat.inTopic(address, async (topic) => {
          shownIn = topic;
          return chat.send(topic, html, { quiet, buttons, replyTo: first ? await answered(mail, topic) : undefined });
        });
      } catch (error) {
        if (!forms.length || !(error instanceof TelegramError && error.code === 400) || isAccessLost(error)) throw error;
        log(`${item.kind}: shown in a simpler form: ${error.message}`);
      }
    }
    await chat.showsMail(message.message_id, mail.id, shownIn);
    await remember(mail, address);
    if (!mail.outgoing && item.kind === 'mail' && await avatars.due(address)) await enqueue('avatar', address);
    await db.exec('UPDATE senders SET shown_thread = ? WHERE user = $me AND address = ?', [mail.thread, address]);
    for (const [index, file] of files.entries()) {
      if (file.size <= MAX_FILE) await enqueue('file', mail.id, JSON.stringify({ index, address, quiet, name: file.name, type: file.type }));
    }
  }

  const renderable = (subject) => (subject || '(no subject)').slice(0, 250);

  async function showFile(item) {
    const { index, quiet, name, type, ...data } = JSON.parse(item.data);
    const address = await senders.resolve(data.address);
    // Gmail's attachment ids change between requests, so look the file up again.
    const files = parseMail(await gmail.message(item.mail)).files.filter((f) => !(f.inline && f.size < MIN_INLINE));
    const bytes = await gmail.attachment(item.mail, files[index].id);
    await chat.inTopic(address, async (topic) => {
      const message = await chat.file(topic, { bytes, name, type }, { quiet });
      await chat.showsMail(message.message_id, item.mail, topic);
    });
  }

  /** An email sent from Telegram is already visible there, so only its headers are kept. */
  async function noteSent(item) {
    const mail = parseMeta(await gmail.message(item.mail, 'metadata'));
    const address = await senders.resolve(JSON.parse(item.data).address);
    await remember(mail, address);
    await db.exec('UPDATE senders SET shown_thread = ? WHERE user = $me AND address = ?', [mail.thread, address]);
  }

  async function work() {
    const handlers = { mail: show, file: showFile, sent: noteSent, copy: show, avatar: (item) => avatars.refresh(item.mail), close: (item) => senders.close(Number(item.mail)) };
    while (run.hasRoom() && !(await chat.readyAt())) {
      const [item] = await db.exec(
        "SELECT * FROM inbox WHERE user = $me AND not_before <= ? ORDER BY CASE kind WHEN 'sent' THEN 0 WHEN 'file' THEN 1 WHEN 'mail' THEN 2 ELSE 3 END, seq LIMIT 1", [now()]);
      if (!item) return;
      try {
        // A mail sent from Telegram can also turn up in Gmail's list of changes.
        const known = item.kind === 'mail'
          && (await db.exec("SELECT 1 FROM mails WHERE user = $me AND id = ? UNION SELECT 1 FROM inbox WHERE user = $me AND kind = 'sent' AND mail = ?", [item.mail, item.mail])).length;
        if (!known) await handlers[item.kind](item);
      } catch (error) {
        if (error instanceof LoginEndedError || isAccessLost(error)) {
          // Not this mail's fault: it keeps all its tries.
          await db.exec('UPDATE inbox SET not_before = ? WHERE user = $me', [now() + MINUTE]);
          throw error;
        }
        if (error instanceof TelegramError && error.code === 429) return;
        if (!(error instanceof GmailError && error.status === 404)) {
          log(`${item.kind}: ${error.name}: ${error.message}`);
          const attempts = item.attempts + 1;
          await db.exec('UPDATE inbox SET attempts = ?, not_before = ? WHERE user = $me AND seq = ?', [attempts, now() + attempts * MINUTE, item.seq]);
          if (attempts < TRIES) continue;
          if (item.kind !== 'close') await chat.general(`⚠️ ${item.kind === 'file' ? 'A file' : 'An email'} couldn't be shown. <a href="https://mail.google.com/mail/#all/${item.mail}">Open it in Gmail</a>\n<i>${escapeHtml(`${error.name}: ${error.message}`.slice(0, 300))}</i>`);
        }
      }
      await db.exec('DELETE FROM inbox WHERE user = $me AND seq = ?', [item.seq]);
    }
  }

  /** A reaction of the owner marks the email behind the message as read in Gmail. */
  async function reacted({ message_id: message, old_reaction: before = [], new_reaction: after = [] }) {
    if (after.length <= before.length || !(await settings.marksRead())) return;
    const [row] = await db.exec('SELECT mail FROM shown WHERE user = $me AND tg_id = ?', [message]);
    if (!row) return;
    try {
      await gmail.markRead(row.mail);
      await kv.delete('read_refused');
    } catch (error) {
      if (!(error instanceof GmailError && [403, 404].includes(error.status))) throw error;
      log(`read: ${error.message}`);
      if (error.status === 404 || await kv.get('read_refused')) return; // deleted in Gmail, or already said
      await chat.call('sendMessage', {
        chat_id: await kv.get('owner'),
        text: `I may not mark mail as read yet. ${how(config).login} and tick all the permissions, or turn this off in /settings.`,
      });
      await kv.set('read_refused', true);
    }
  }

  return {
    reacted,
    poll,
    work,
    enqueue,
    async nextWake() {
      const [row] = await db.exec('SELECT MIN(not_before) AS at FROM inbox WHERE user = $me');
      if (row.at === null) return Infinity;
      return Math.max(row.at, await chat.readyAt(), now() + 1000);
    },
  };
}
