// Turns email HTML into a list of { text, href? } pieces in one pass.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const SKIP = new Set(['script', 'style', 'head', 'title', 'template', 'svg', 'noscript']);
const RAW = new Set(['script', 'style', 'title']);
const PARAGRAPH = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'blockquote', 'pre', 'hr']);
const LINE = new Set(['div', 'tr', 'li', 'section', 'article', 'header', 'footer', 'center', 'dt', 'dd', 'br']);
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', zwnj: '\u200c', zwj: '\u200d', shy: '\u00ad',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°',
  times: '×', rarr: '→', larr: '←', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ouml: 'ö', auml: 'ä',
  uuml: 'ü', Ouml: 'Ö', Auml: 'Ä', Uuml: 'Ü', szlig: 'ß', ntilde: 'ñ', aring: 'å', oslash: 'ø', aelig: 'æ',
};

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name) => {
    if (name[0] !== '#') return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}

function attribute(tag, name) {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3]).trim() : '';
}

/** Finds the end of a tag, looking past any ">" inside quoted attributes. */
function tagEnd(html, start) {
  let quote = '';
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (quote) {
      if (char === quote) quote = '';
    } else if ((char === '"' || char === "'") && html[i - 1] === '=') quote = char;
    else if (char === '>') return i;
  }
  return html.indexOf('>', start);
}

/** How mail programs mark the copy of earlier mail under an answer. */
const QUOTE_CLASS = /(?:^|\s)(?:gmail_quote|yahoo_quoted|protonmail_quote|tutanota_quote|moz-cite-prefix|zmail_extra)(?:\s|$)/;
const QUOTE_START = /^(?:divRplyFwdMsg|appendonsend|mail-editor-reference-message-container|ms-outlook-mobile-reference-message|reply-intro)$/i;

export function htmlToSegments(html, { keepQuotes = false } = {}) {
  const out = [];
  let breaks = 0; // line breaks waiting for the next visible text
  let space = false;
  let href = '';
  let skip = null; // { name, depth } of the element being left out
  let done = false;

  const add = (raw) => {
    // Newsletters pad their preview with invisible characters. Persian needs them inside words.
    const text = decodeEntities(raw).replace(/[\s\u00ad\u034f\u200b\u200c\ufeff]+/g, (run) => (/\s/.test(run) ? ' ' : run));
    if (!text.trim()) {
      if (text) space = true;
      return;
    }
    let lead = '';
    if (out.length) lead = breaks ? '\n'.repeat(breaks) : (space || text[0] === ' ' ? ' ' : '');
    if (lead) {
      const last = out.at(-1);
      if (last.href) out.push({ text: lead });
      else last.text += lead;
    }
    breaks = 0;
    space = text.endsWith(' ');
    const last = out.at(-1);
    if (last && (last.href ?? '') === href) last.text += text.trim();
    else out.push(href ? { text: text.trim(), href } : { text: text.trim() });
  };

  let i = 0;
  while (i < html.length && !done) {
    const open = html.indexOf('<', i);
    if (open < 0) {
      if (!skip) add(html.slice(i));
      break;
    }
    if (!/[a-z/!?]/i.test(html[open + 1] ?? '')) {
      const next = html.indexOf('<', open + 1);
      if (!skip) add(html.slice(i, next < 0 ? undefined : next));
      i = next < 0 ? html.length : next;
      continue;
    }
    if (open > i && !skip) add(html.slice(i, open));
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const end = tagEnd(html, open + 1);
    if (end < 0) break;
    const tag = html.slice(open, end + 1);
    i = end + 1;
    const [, slash, rawName] = /^<(\/?)([a-z][a-z0-9:-]*)/i.exec(tag) ?? [];
    if (!rawName) continue;
    const name = rawName.toLowerCase();
    const closing = slash === '/';
    const standalone = VOID.has(name) || tag.endsWith('/>');

    if (skip) {
      if (name === skip.name && !standalone) {
        skip.depth += closing ? -1 : 1;
        if (skip.depth === 0) skip = null;
      }
      continue;
    }
    if (!closing && !standalone) {
      if (RAW.has(name)) {
        // Searches on from here only. Going over the whole email for each tag would let one email use up all the time.
        const close = new RegExp(`</${name}`, 'gi');
        close.lastIndex = i;
        i = close.exec(html)?.index ?? html.length;
      }
      const hidden = /display\s*:\s*none/i.test(attribute(tag, 'style'));
      const quoted = (name === 'blockquote' && /cite/i.test(attribute(tag, 'type')))
        || (QUOTE_CLASS.test(attribute(tag, 'class')) && !/forwarded message/i.test(html.slice(i, i + 600)));
      if (SKIP.has(name) || hidden || (quoted && out.length && !keepQuotes)) {
        skip = { name, depth: 1 };
        continue;
      }
      if (QUOTE_START.test(attribute(tag, 'id')) && out.length && !keepQuotes) {
        done = true;
        continue;
      }
    }
    if (PARAGRAPH.has(name)) breaks = 2;
    else if (name === 'br') breaks = Math.min(2, breaks + 1);
    else if (LINE.has(name)) breaks = Math.max(1, breaks);
    else if (name === 'td' || name === 'th') space = true;
    if (name === 'li' && !closing) add('• ');
    if (name === 'a') href = closing ? '' : attribute(tag, 'href');
  }
  return out;
}
