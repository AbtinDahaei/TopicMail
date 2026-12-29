import { how } from './how.js';
import { escapeHtml, plainText } from './format.js';
import { buildMime, parseMeta } from './mime.js';
import { GmailError, isAccessLost, LoginEndedError, TelegramError } from './errors.js';
import { MAX_FILE } from './inbox.js';
import { duration } from './settings.js';

const MINUTE = 60_000;
/** Text older than this was written while the bot was not running. */
const STALE = 10 * MINUTE;
const MAX_FILES = 10;
const MAX_TOTAL = 15 * 1024 * 1024;
const OPEN = ['writing', 'held', 'failed', 'unsure'];
export const help = (undoSeconds) => [
  `<b>Write in a sender's topic</b> to answer the latest email there. It is sent after ${duration(undoSeconds)}, and everything you write in that time becomes one email.`,
  '<b>Use Telegram\'s reply</b> on an older email to answer that one.',
  '<b>/new Subject</b> starts a new conversation with the sender.',
  '<b>/merge</b> sends the mail of this topic to another one, and <b>/split</b> takes a sender out again. Automatic senders of one company share a topic by themselves.',
].join('\n\n');

/** Commands that belong in the private chat. Here they must not become an email. */
const PRIVATE = ['connect', 'settings', 'good', 'bad', 'status', 'logout', 'users', 'report', 'channel', 'remove'];

const FILE_KINDS = {
  document: 'file', video: 'video.mp4', audio: 'audio.mp3', voice: 'voice.ogg', animation: 'animation.mp4', video_note: 'video.mp4',
};
const NOT_FOR_EMAIL = ['sticker', 'poll', 'contact', 'location', 'venue', 'dice', 'story', 'checklist', 'paid_media', 'game', 'giveaway'];

function fileOf(message) {
  if (message.photo) {
    const photo = message.photo.at(-1);
    return { id: photo.file_id, name: `photo-${message.message_id}.jpg`, type: 'image/jpeg', size: photo.file_size ?? 0 };
  }
  const kind = Object.keys(FILE_KINDS).find((key) => message[key]);
  if (!kind) return null;
  const file = message[kind];
  const defaults = { voice: 'audio/ogg', audio: 'audio/mpeg', document: 'application/octet-stream' };
  return { id: file.file_id, name: file.file_name ?? FILE_KINDS[kind], type: file.mime_type ?? defaults[kind] ?? 'video/mp4', size: file.file_size ?? 0 };
}

/** Turns what the owner writes in a topic into emails. */
export function createDrafts({ config, db, kv, gmail, chat, inbox, senders, settings, now, log, run }) {
  const get = async (id) => (await db.exec('SELECT * FROM drafts WHERE user = $me AND id = ?', [id]))[0];
  const partsOf = (id) => db.exec('SELECT * FROM parts WHERE user = $me AND draft = ? ORDER BY tg_id', [id]);
  /** The headers of an email, straight from Gmail. */
  async function headers(id) {
    try {
      return parseMeta(await gmail.message(id, 'metadata'));
    } catch (error) {
      if (!(error instanceof GmailError && error.status === 404)) throw error;
      return null;
    }
  }

  /** What is needed to answer the draft's email. It is kept with the draft, and goes when the draft goes. */
  async function answering(draft) {
    if (!draft.reply_to) return null;
    if (draft.head) return JSON.parse(draft.head);
    let mail = await headers(draft.reply_to);
    const [row] = await db.exec('SELECT thread, meta FROM mails WHERE user = $me AND id = ?', [draft.reply_to]);
    if (!mail && row) {
      // Deleted in Gmail. Its sender is still known.
      const { people, outgoing, messageId } = JSON.parse(row.meta);
      mail = { thread: row.thread, outgoing, messageId, subject: '', references: '', from: people[0], to: outgoing ? people : [], cc: [], replyTo: [] };
    }
    if (!mail) return null;
    if (mail.outgoing) {
      // After a reply to one person, the rest of the conversation is still offered.
      const rows = await db.exec('SELECT id, meta FROM mails WHERE user = $me AND thread = ? ORDER BY date DESC LIMIT 20', [mail.thread]);
      const incoming = rows.find((r) => !JSON.parse(r.meta).outgoing);
      const earlier = incoming && await headers(incoming.id);
      if (earlier) mail.earlier = [earlier.from, ...earlier.to, ...earlier.cc];
    }
    const { thread, outgoing, messageId, subject, references, from, to, cc, replyTo, earlier } = mail;
    const head = { thread, outgoing, messageId, subject, references, from, to, cc, replyTo, earlier };
    await db.exec('UPDATE drafts SET head = ? WHERE user = $me AND id = ?', [JSON.stringify(head), draft.id]);
    draft.head = JSON.stringify(head);
    return head;
  }

  async function set(id, changes) {
    const all = { dirty: 1, changed: now(), ...changes };
    const keys = Object.keys(all);
    await db.exec(`UPDATE drafts SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE user = $me AND id = ?`, [...Object.values(all), id]);
  }

  /** Who the email goes to, and who Reply all would add. */
  async function recipients(draft) {
    const me = (await kv.get('me')) ?? [];
    const mail = await answering(draft);
    const [sender] = await db.exec('SELECT name, address FROM senders WHERE user = $me AND address = ?', [draft.address]);
    if (!mail) return { to: [sender], others: [] };
    let to = [mail.from];
    if (mail.outgoing) to = mail.to.length ? mail.to : [sender];
    else if (mail.replyTo.length) to = mail.replyTo;
    const candidates = [...mail.to, ...mail.cc, ...(mail.earlier ?? [])];
    const seen = new Set([...me, ...to.map((p) => p.address)]);
    const others = candidates.filter((p) => !seen.has(p.address) && seen.add(p.address));
    return { to, others };
  }

  async function notice(draft) {
    const { to, others } = await recipients(draft);
    const people = [...to, ...(draft.reply_all ? others : [])].map((p) => p.address);
    const listed = people.slice(0, 20).join(', ') + (people.length > 20 ? ` and ${people.length - 20} more` : '');
    const about = `${escapeHtml(listed)}\n<i>${escapeHtml(draft.subject.slice(0, 250))}</i>`;
    const button = (text, action) => ({ text, callback_data: `${action}:${draft.id}` });
    const reason = draft.reason ? ` ${escapeHtml(draft.reason)}` : '';
    const replyAll = others.length ? [[button(draft.reply_all ? 'Reply only to sender' : `Reply all (${others.length} more)`, 'all')]] : [];
    switch (draft.state) {
      case 'writing':
        if (!draft.send_at && !(await partsOf(draft.id)).length) {
          return { html: `New email to ${about}\n\nWrite your message.`, buttons: [[button('Cancel', 'undo')]] };
        }
        return { html: `Sending ${duration(await settings.undoSeconds())} after your last message to ${about}`, buttons: [[button('Undo', 'undo'), button('Send now', 'send')], ...replyAll] };
      case 'held':
        return { html: `You wrote this while TopicMail was offline. Send it to ${about}?`, buttons: [[button('Undo', 'undo'), button('Send now', 'send')], ...replyAll] };
      case 'failed':
        return { html: `❌ Not sent.${reason}\n${about}`, buttons: [[button('Discard', 'undo'), button('Try again', 'send')]] };
      case 'unsure':
        return {
          html: `⚠️ This may have been sent, but the connection broke before Gmail confirmed it. Check Gmail's Sent folder before you try again.\n${about}`,
          buttons: [[button('Discard', 'undo'), button('Try again', 'send')]],
        };
      case 'sent': return { html: `Sent ✓ to ${about}` };
      case 'sending': return { html: `Sending to ${about}` };
      default: return { html: 'Not sent. You stopped this email.' };
    }
  }

  /** Marks what the owner wrote as sent, and takes the bot's note away. False if Telegram won't allow that. */
  async function confirm(draft) {
    try {
      for (const { tg_id: id } of await partsOf(draft.id)) await chat.react(id, '👍');
    } catch (error) {
      if (!(error instanceof TelegramError && error.code === 400) || isAccessLost(error)) throw error;
      log(`react: ${error.message}`); // for example, reactions are turned off, so the note has to say it
      return false;
    }
    if (draft.notice) {
      await chat.remove(draft.notice).catch((error) => {
        if (!/message to delete not found/i.test(error.message)) throw error;
      });
    }
    await db.exec('UPDATE drafts SET notice = NULL, dirty = 0 WHERE user = $me AND id = ?', [draft.id]);
    await db.exec('DELETE FROM parts WHERE user = $me AND draft = ?', [draft.id]);
    return true;
  }

  /** Makes the message in Telegram match the draft. The countdown starts only once it is visible. */
  async function refresh(id) {
    const draft = await get(id);
    if (draft.state === 'sent' && await confirm(draft)) return;
    const { html, buttons } = await notice(draft);
    let shown = draft.notice;
    if (shown) {
      try {
        await chat.edit(shown, html, buttons);
      } catch (error) {
        if (/message to edit not found|MESSAGE_ID_INVALID/i.test(error.message)) shown = null;
        else if (!/not modified/i.test(error.message)) throw error;
      }
    }
    if (!shown) {
      const message = await chat.inTopic(draft.address, async (topic) => chat.send(topic, html, {
        buttons, quiet: true, replyTo: draft.reply_to ? await chat.findMail(draft.reply_to, topic) : undefined,
      }));
      shown = message.message_id;
    }
    const counting = draft.state === 'writing' && (await partsOf(id)).length > 0;
    // A new or repaired message gets the full time again, so there is always a chance to undo.
    const onTime = shown === draft.notice && draft.send_at > now();
    await db.exec('UPDATE drafts SET notice = ?, dirty = 0, send_at = ? WHERE user = $me AND id = ?',
      [shown, counting ? (onTime ? draft.send_at : now() + await settings.undoTime()) : null, id]);
    if (draft.state === 'sent') {
      // The note stays as the confirmation, so it shows the email like the owner's own messages do.
      const [sent] = await db.exec('SELECT mail FROM shown WHERE user = $me AND tg_id = (SELECT MIN(tg_id) FROM parts WHERE user = $me AND draft = ?)', [id]);
      const [sender] = await db.exec('SELECT topic FROM senders WHERE user = $me AND address = ?', [draft.address]);
      if (sent) await chat.showsMail(shown, sent.mail, sender?.topic ?? null);
      await db.exec('DELETE FROM parts WHERE user = $me AND draft = ?', [id]);
    }
  }

  async function tryRefresh(id) {
    try {
      await refresh(id);
    } catch (error) {
      log(`notice: ${error.name}: ${error.message}`);
    }
  }

  async function open({ address, replyTo, subject, state }) {
    const [{ id }] = await db.exec(
      'INSERT INTO drafts (user, address, reply_to, subject, state, changed) VALUES ($me, ?, ?, ?, ?, ?) RETURNING id', [address, replyTo, subject, state, now()]);
    return id;
  }

  async function write(message) {
    const topic = message.message_thread_id;
    const typed = plainText(message.text ?? message.caption ?? '', message.entities ?? message.caption_entities);
    const file = fileOf(message);
    const say = (html, buttons) => chat.send(topic, html, { buttons, replyTo: message.message_id, quiet: true });

    if (NOT_FOR_EMAIL.some((kind) => message[kind])) return say('This can\'t be sent by email. Text, photos and files can.');
    if (!typed && !file) return undefined; // a service message, such as a renamed topic
    const command = /^\/(\w+)(?:@\w+)?(?:[ \t]+([^\n]*))?(?:\n([^]*))?$/.exec(typed);
    if (command && ['help', 'start'].includes(command[1])) return say(help(await settings.undoSeconds()));
    if (command && PRIVATE.includes(command[1])) return say(`Write /${command[1]} in your private chat with me.`);

    const sender = await senders.byTopic(topic);
    const moved = !sender && await senders.mergedInto(topic);
    if (moved) return say(`This topic was merged into ${moved}. Write there.`);
    if (!sender) return say('To send an email, write in the topic of the person it is for. /help explains more.');

    if (command?.[1] === 'merge') return senders.offerMerge(sender, command[2]?.trim() ?? '', say);
    if (command?.[1] === 'split') return senders.offerSplit(sender, say);

    // If Google can't be asked now, the email is queued as usual, and says later if it could not go out.
    if (!(await gmail.maySend().catch(() => true))) {
      return say(`This was not queued, because I am only allowed to show your mail. To answer from here: ${how(config).loginHtml}, and tick the permission to send email.`);
    }

    const stale = message.date * 1000 < now() - STALE;
    const state = stale ? 'held' : 'writing';
    let draftId;
    let text = typed;
    if (command?.[1] === 'new') {
      const subject = command[2]?.trim();
      if (!subject) return say('Add a subject, like this: <code>/new Summer plans</code>');
      draftId = await open({ address: sender.address, replyTo: null, subject, state });
      text = command[3]?.trim() ?? '';
      if (!text && !file) return tryRefresh(draftId);
    } else {
      const [picked] = message.reply_to_message
        ? await db.exec('SELECT m.id FROM shown s JOIN mails m ON m.user = s.user AND m.id = s.mail WHERE s.user = $me AND s.tg_id = ?', [message.reply_to_message.message_id]) : [];
      const [current] = await db.exec(
        `SELECT id FROM drafts WHERE user = $me AND address = ? AND state = ? ${picked ? 'AND reply_to = ?' : ''} ORDER BY id DESC LIMIT 1`,
        [sender.address, state, ...(picked ? [picked.id] : [])]);
      if (current) draftId = current.id;
      else {
        draftId = await open({ address: sender.address, replyTo: picked?.id ?? sender.last_mail, subject: 'Re:', state });
        try {
          const subject = (await answering(await get(draftId)))?.subject;
          if (subject) await set(draftId, { subject: /^(re|aw|sv|antw)\s*:/i.test(subject) ? subject : `Re: ${subject}` });
        } catch (error) {
          log(`reply: ${error.name}: ${error.message}`);
          await db.exec('DELETE FROM drafts WHERE user = $me AND id = ?', [draftId]);
          const why = error instanceof LoginEndedError ? `the Google login has ended. ${how(config).login}` : 'Gmail could not be reached. Send it again in a moment';
          return say(`This was not queued, because ${why}.`);
        }
      }
    }

    let kept = file;
    const problem = file && await tooMuch(draftId, file);
    if (problem) {
      await say(problem);
      kept = null;
    }
    if (!text && !kept) {
      const draft = await get(draftId);
      if (!draft.notice) await db.exec('DELETE FROM drafts WHERE user = $me AND id = ?', [draftId]);
      return undefined;
    }
    await db.exec('INSERT INTO parts (user, tg_id, draft, text, file) VALUES ($me, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
      [message.message_id, draftId, text, kept ? JSON.stringify(kept) : null]);
    return restart(draftId);
  }

  async function tooMuch(draftId, file) {
    const name = escapeHtml(file.name.slice(0, 80));
    if (file.size > MAX_FILE) return `<b>${name}</b> was left out, because files can be 10 MB at most.`;
    const files = (await partsOf(draftId)).filter((p) => p.file).map((p) => JSON.parse(p.file));
    if (files.length >= MAX_FILES) return `<b>${name}</b> was left out, because an email can carry ${MAX_FILES} files at most.`;
    if (files.reduce((sum, f) => sum + f.size, file.size) > MAX_TOTAL) return `<b>${name}</b> was left out, because the files in one email can be 15 MB together at most.`;
    return null;
  }

  /** Starts the countdown again. The visible text stays the same unless this is the first message. */
  async function restart(id) {
    const draft = await get(id);
    if (draft.state === 'writing' && draft.notice && draft.send_at && !draft.dirty) {
      await db.exec('UPDATE drafts SET send_at = ? WHERE user = $me AND id = ?', [now() + await settings.undoTime(), id]);
    } else {
      await set(id, { send_at: now() + await settings.undoTime() });
      await tryRefresh(id);
    }
  }

  async function edit(message) {
    const [part] = await db.exec(
      "SELECT p.*, d.state FROM parts p JOIN drafts d ON d.user = p.user AND d.id = p.draft WHERE p.user = $me AND p.tg_id = ? AND d.state IN ('writing', 'held', 'failed')", [message.message_id]);
    if (!part) return;
    let text = plainText(message.text ?? message.caption ?? '', message.entities ?? message.caption_entities);
    if (/^\/new\b/.test(text)) text = text.split('\n').slice(1).join('\n').trim();
    await db.exec('UPDATE parts SET text = ? WHERE user = $me AND tg_id = ?', [text, message.message_id]);
    if (part.state === 'writing') await restart(part.draft);
  }

  async function tap(query) {
    const [action, id] = (query.data ?? '').split(':');
    const draft = await get(Number(id));
    const answer = (text) => chat.call('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text } : {}) })
      .catch((error) => log(`answer: ${error.message}`)); // an old tap can no longer be answered
    if (!draft || !OPEN.includes(draft.state)) return answer(draft?.state === 'undone' ? 'This email was stopped.' : 'This email was already sent.');
    if (action === 'undo') {
      await db.exec('DELETE FROM parts WHERE user = $me AND draft = ?', [draft.id]);
      await set(draft.id, { state: 'undone', send_at: null });
      await answer('Not sent');
      return tryRefresh(draft.id);
    }
    if (action === 'all') {
      await set(draft.id, { reply_all: draft.reply_all ? 0 : 1, ...(draft.state === 'writing' ? { send_at: now() + await settings.undoTime() } : {}) });
      await answer();
      return tryRefresh(draft.id);
    }
    if (action === 'send' && (await partsOf(draft.id)).length) {
      await answer('Sending');
      return send(draft.id);
    }
    return answer();
  }

  async function send(id) {
    const draft = await get(id);
    const fail = async (reason) => {
      await set(id, { state: 'failed', send_at: null, reason });
      await tryRefresh(id);
    };
    let mime;
    let mail;
    try {
      const parts = await partsOf(id);
      const { to, others } = await recipients(draft);
      mail = await answering(draft);
      const files = [];
      for (const part of parts.filter((p) => p.file)) {
        const file = JSON.parse(part.file);
        files.push({ ...file, bytes: await chat.download(file.id) });
      }
      mime = buildMime({
        to, cc: draft.reply_all ? others : [], subject: draft.subject, files,
        text: parts.map((p) => p.text).filter(Boolean).join('\n'),
        inReplyTo: mail?.messageId, references: mail && [mail.references, mail.messageId].filter(Boolean).join(' '),
      });
      await gmail.accessToken();
    } catch (error) {
      // Nothing has gone out yet, so trying again is safe.
      log(`prepare: ${error.name}: ${error.message}`);
      await fail(error instanceof LoginEndedError ? `The Google login has ended. ${how(config).login}.` : 'The email could not be prepared.');
      return;
    }

    // From here on, a crash leaves the draft in "sending", which is never sent again by itself.
    await set(id, { state: 'sending', send_at: null, dirty: 0, reason: '' });
    let result;
    try {
      result = await gmail.send(mime, mail?.thread);
    } catch (error) {
      log(`send: ${error.name}: ${error.message}`);
      const refused = error instanceof LoginEndedError || (error instanceof GmailError && error.status < 500);
      if (refused) {
        await fail(`Gmail refused it: ${error.message}`.slice(0, 300));
        return;
      }
      await set(id, { state: 'unsure' });
      await tryRefresh(id);
      return;
    }
    const parts = await partsOf(id);
    await set(id, { state: 'sent' });
    const [sender] = await db.exec('SELECT topic FROM senders WHERE user = $me AND address = ?', [draft.address]);
    for (const { tg_id: tgId } of parts) {
      await chat.showsMail(tgId, result.id, sender?.topic ?? null);
    }
    await inbox.enqueue('sent', result.id, JSON.stringify({ address: draft.address }));
    await tryRefresh(id);
  }

  async function work() {
    // Runs never overlap, so a draft still in "sending" was cut off by a crash.
    await db.exec("UPDATE drafts SET state = 'unsure', dirty = 1 WHERE user = $me AND state = 'sending'");
    if (!(await waiting())) {
      for (const { id } of await db.exec('SELECT id FROM drafts WHERE user = $me AND dirty = 1 ORDER BY id')) {
        if (!run.hasRoom()) return;
        await tryRefresh(id);
      }
    }
    for (const { id } of await db.exec("SELECT id FROM drafts WHERE user = $me AND state = 'writing' AND dirty = 0 AND send_at <= ? ORDER BY id", [now()])) {
      if (run.calls > 10) return; // an email with ten files needs over 20 requests
      await send(id);
    }
  }

  async function waiting() {
    const until = (await kv.get('telegram_wait')) ?? 0;
    return until > now() ? until : 0;
  }

  return {
    write, edit, tap, work,
    async nextWake() {
      const [{ due }] = await db.exec("SELECT MIN(send_at) AS due FROM drafts WHERE user = $me AND state = 'writing' AND dirty = 0");
      const [{ dirty }] = await db.exec("SELECT COUNT(*) AS dirty FROM drafts WHERE user = $me AND (dirty = 1 OR state = 'sending')");
      return Math.min(due ?? Infinity, dirty ? Math.max(now() + 5000, await waiting()) : Infinity);
    },
  };
}
