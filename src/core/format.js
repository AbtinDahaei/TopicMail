const MAX_LINKS = 60;
const MAX_HREF = 1500;
/** Telegram allows about 9500 characters of links and formatting in one message. The rest is for the bot's own lines. */
const MAX_ALL_HREFS = 7000;
const PER_LINK = 40;
/** Marked words count towards Telegram's limit too. */
const MAX_MARKS = 40;

export const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Cuts text to a length without splitting an emoji in half. */
export function clip(text, length) {
  if (text.length <= length) return text;
  const end = /[\ud800-\udbff]/.test(text[length - 1]) ? length - 1 : length;
  return text.slice(0, end);
}

/** The HTML of a part of a text that starts at `offset`, with a sign and a style for each marked word in it. */
export function markWords(text, marks, { offset = 0, tag = 'b' } = {}) {
  let html = '';
  let at = 0;
  for (const { start, end, icon } of marks.slice(0, MAX_MARKS)) {
    const from = Math.max(start - offset, at);
    const to = Math.min(end - offset, text.length);
    if (from >= to) continue;
    // A phrase can go on in the next part, for example in a link. It gets one sign.
    html += `${escapeHtml(text.slice(at, from))}${start >= offset ? `${icon} ` : ''}<${tag}>${escapeHtml(text.slice(from, to))}</${tag}>`;
    at = to;
  }
  return html + escapeHtml(text.slice(at));
}

/** Turns { text, href? } pieces into Telegram HTML that shows at most `limit` characters. `marks` are places in their joined text. */
export function renderBody(segments, limit, { links: withLinks = true, marks = [] } = {}) {
  let left = limit;
  let offset = 0;
  let links = 0;
  let room = MAX_ALL_HREFS;
  let unlinked = false;
  let html = '';
  for (const { text, href } of segments) {
    const part = clip(text, left);
    const wanted = href && /^https?:\/\//i.test(href) && part.trim();
    const link = wanted && withLinks && href.length <= MAX_HREF && href.length + PER_LINK <= room && links < MAX_LINKS;
    if (link) {
      links++;
      room -= href.length + PER_LINK;
    } else if (wanted) unlinked = true;
    const shown = markWords(part, marks, { offset });
    offset += text.length;
    html += link ? `<a href="${escapeHtml(href)}">${shown}</a>` : shown;
    if (part.length < text.length) return { html, cut: true, unlinked };
    left -= part.length;
  }
  return { html, cut: false, unlinked };
}

/** Removes the copy of earlier mail that sits under a plain-text reply. */
export function stripQuoted(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let end = lines.length;
  const original = lines.findIndex((line) => /^-{2,}\s*Original Message\s*-{2,}$/i.test(line.trim()));
  if (original > 0) end = original;
  else {
    let i = lines.length - 1;
    let quoted = false;
    while (i >= 0 && (/^\s*>/.test(lines[i]) || !lines[i].trim())) {
      quoted ||= /^\s*>/.test(lines[i]);
      i--;
    }
    if (quoted) {
      end = i + 1;
      // The "On <date>, <name> wrote:" line may be wrapped over up to three lines.
      if (/[:：]\s*$/.test(lines[i] ?? '')) {
        for (let back = 0; back < 3 && i - back >= 0; back++) {
          const line = lines[i - back];
          if (!line.trim()) break;
          if (/\d/.test(line)) {
            end = i - back;
            break;
          }
        }
      }
    }
  }
  const kept = lines.slice(0, end).join('\n').trim();
  return kept || text.trim();
}

/** Message text as typed, with the address of any link that was hidden behind words. */
export function plainText(text, entities = []) {
  const links = entities.filter((e) => e.type === 'text_link').sort((a, b) => b.offset - a.offset);
  for (const { offset, length, url } of links) {
    const end = offset + length;
    text = `${text.slice(0, end)} (${url})${text.slice(end)}`;
  }
  return text;
}
