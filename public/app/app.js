// The mini app. Everything it shows comes from the bot, which knows who asks from the text that Telegram signed.
import { hero } from './art.js';
import { makerLogo } from './maker.js';

const tg = window.Telegram?.WebApp;
const $ = (id) => document.getElementById(id);
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const icon = (d, size = 22) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  home: '<path d="M3 9.5 12 15l9-5.5V18a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18zM7 9V7a5 5 0 0 1 10 0v2"/>',
  people: '<path d="M8 20v-9a4 4 0 0 1 8 0v9M8 13.5a2.8 2.8 0 0 0-5 1.7V20h18v-4.8a2.8 2.8 0 0 0-5-1.7"/>',
  words: '<path d="m3 7 2.5 2.5L10 5M14 7h7M4 15l5 5M9 15l-5 5M14 17.5h7"/>',
  settings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.7"/><circle cx="8" cy="17" r="2.7"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', cross: '<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  find: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>', go: '<path d="m9 5 7 7-7 7"/>',
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const LIST_LENGTH = 100;
const TABS = [['home', 'Home'], ['people', 'Senders'], ['words', 'Words'], ['settings', 'Settings']];
const COLORS = ['#FF6A45', '#8CC8FF', '#FFC23D', '#5FC7B4'];

/** What the bot answered last. `at` is the time here when it did, since the two clocks can differ. */
let data = null;
let at = 0;
let tab = 'home';
/** The sender whose sheet is open. */
let chosen = null;

/* ---- talking to the bot ---- */
async function ask(action, params = {}) {
  let response;
  try {
    response = await fetch('api', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': tg.initData },
      body: JSON.stringify({ action, ...params }), signal: AbortSignal.timeout?.(60_000),
    });
  } catch {
    throw new Error('No connection. Try again in a moment.');
  }
  const answer = await response.json().catch(() => ({ error: 'Something went wrong. Try again in a moment.' }));
  if (answer.error) throw new Error(answer.error);
  if (answer.new && action !== 'state') throw new Error('Gmail is not connected any more. Close the app and open it again.');
  return answer;
}
function take(answer) {
  data = { ...data, ...answer };
  if (answer.now) at = Date.now();
}
const load = async () => take(await ask('state', { offset: new Date().getTimezoneOffset() }));
const age = (time) => Math.max(0, data.now + (Date.now() - at) - time);

/* ---- pieces ---- */
function ago(ms) {
  if (ms < MIN) return 'just now';
  if (ms < HOUR) return `${Math.floor(ms / MIN)} min`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h`;
  return ms < 2 * DAY ? '1 day' : `${Math.floor(ms / DAY)} days`;
}
const every = (minutes) => (minutes === 1 ? 'every minute' : `every ${minutes} minutes`);
const mood = () => (!data || data.new ? 'ok' : !data.group ? 'paused' : data.ended ? 'ended' : 'ok');
const nameOf = (sender) => sender.name || sender.address;
const btn = (label, act, kind = '') => `<button class="btn ${kind}" data-act="${act}">${label}</button>`;
const title = (head, text) => `<div class="title"><h1>${head}</h1><p>${text}</p></div>`;

function picture(sender) {
  const color = COLORS[[...sender.address].reduce((sum, char) => sum + char.codePointAt(0), 0) % COLORS.length];
  const letter = /[\p{L}\p{N}]/u.exec(nameOf(sender))?.[0] ?? '?';
  return `<span class="ava" style="background-color:${color}" aria-hidden="true">${esc(letter.toUpperCase())}</span>`;
}
const person = (sender, act = 'sender') => `<button class="item" data-act="${act}" data-v="${esc(sender.address)}">${picture(sender)}<span><b>${esc(nameOf(sender))}</b><em>${esc(sender.address)}</em></span>${sender.last ? `<time>${ago(age(sender.last))}</time>` : ''}</button>`;

function people(query, act, except) {
  const wanted = query.trim().toLowerCase();
  const hits = data.senders.filter((s) => s.address !== except && `${s.name} ${s.address}`.toLowerCase().includes(wanted));
  if (!hits.length) return `<p class="note" style="padding:18px">${data.senders.length ? 'No sender with that name or address.' : 'Senders appear here with their first email.'}</p>`;
  const more = hits.length > LIST_LENGTH ? `<p class="note" style="padding:14px">${hits.length - LIST_LENGTH} more. Search to find them.</p>` : '';
  return hits.slice(0, LIST_LENGTH).map((s) => person(s, act)).join('') + more;
}
const search = (id, list) => `<label class="field">${icon(I.find)}<input id="${id}" type="search" placeholder="Name or address" aria-label="Find a sender" autocomplete="off" data-list="${list}"></label>`;

/* ---- screens ---- */
const LABELS = {
  undo: (s) => (s < 60 ? `${s} s` : `${s / 60} min`),
  check: (m) => `${m} min`,
};
const choice = (name, label) => `<div class="seg" role="radiogroup" aria-label="${label}">${data.choices[name].map((value) => `<button role="radio" aria-checked="${data.settings[name] === value}" data-act="set" data-k="${name}" data-v="${value}">${LABELS[name](value)}</button>`).join('')}</div>`;
const toggle = (name, head, about) => `<button class="switch" role="switch" aria-checked="${data.settings[name]}" data-act="flip" data-k="${name}"><span><h3>${head}</h3><p>${about}</p></span><i></i></button>`;
const row = (head, text, act) => `<button class="item" data-act="${act}"><span style="flex:1"><b>${head}</b><em>${text}</em></span>${icon(I.go, 18)}</button>`;

function week() {
  const total = data.week.reduce((a, b) => a + b, 0);
  const most = Math.max(...data.week, 1);
  const days = data.week.map((count, i) => {
    const today = i === data.week.length - 1;
    const date = new Date();
    date.setDate(date.getDate() - (data.week.length - 1 - i));
    return `<div class="day${today ? ' today' : ''}${count ? '' : ' none'}"><b>${count}</b><div class="body" style="height:${34 + (count / most) * 76}px;animation-delay:${i * 40}ms"><i></i><i></i></div><span>${today ? 'Today' : date.toLocaleDateString('en', { weekday: 'short' })}</span></div>`;
  }).join('');
  return `<section class="card"><div class="head"><h2>Mail this week</h2><small>${total} email${total === 1 ? '' : 's'}</small></div><div class="week">${days}</div></section>`;
}

const coming = () => `${data.waiting} email${data.waiting === 1 ? ' is' : 's are'} on the way to your group`;
const checked = () => (data.waiting ? coming() : data.last ? `Last checked ${age(data.last) < MIN ? 'just now' : `${ago(age(data.last))} ago`}, ${every(data.settings.check)}` : 'The first look for mail is about to start.');
const STATES = {
  ok: () => title('Your mail is arriving', `<span id="last">${checked()}</span>`) + `<div class="row2">${btn('Open my group', 'group', 'main')}${btn('Check now', 'look')}</div>`,
  paused: () => title('No mail group connected', 'New mail waits safely in Gmail until you choose a group.') + btn('Choose a group', 'choose', 'main'),
  ended: () => (data.hosted
    ? title('Google signed me out', 'I can no longer read your Gmail. Connect it again and I will pick up where I stopped.') + btn('Connect Gmail again', 'login', 'main')
    : title('Google signed me out', 'I can no longer read your Gmail. Run “npm run login” on your computer to connect it again.')),
};

const SCREENS = {
  home() {
    const latest = data.senders.slice(0, 3).map((s) => person(s)).join('');
    return `${STATES[mood()]()}${week()}
    ${latest && `<section><div class="head" style="padding:6px 6px 10px"><h2>Latest senders</h2><button class="link" data-act="tab" data-v="people">See all</button></div><div class="card list">${latest}</div></section>`}`;
  },
  people() {
    const count = data.senders.length;
    return `${title(count ? `${count} sender${count === 1 ? '' : 's'}` : 'No senders yet', 'Each one has a topic in your group.')}
    ${count ? search('find', 'found') : ''}<div class="card list" id="found">${people('', 'sender')}</div>`;
  },
  words: () => `${title('Words to look for', 'I mark these in new mail and count them at the top.')}
    ${['good', 'bad'].map((name) => `<section class="card words ${name}"><h2><span class="sign">${icon(name === 'good' ? I.check : I.cross, 17)}</span>${name === 'good' ? 'Good words' : 'Bad words'}</h2><div class="chips" id="chips-${name}">${chips(name)}</div>
      <form class="field" data-list="${name}"><input id="add-${name}" placeholder="${name === 'good' ? 'Add a word you like' : 'Add a word to avoid'}" aria-label="Add to ${name} words" autocomplete="off" enterkeyhint="done" maxlength="500"><button class="round" aria-label="Add">${icon(I.plus)}</button></form><p class="error" id="error-${name}" role="alert"></p></section>`).join('')}
    <section class="card"><h2>How it looks in an email</h2><div id="sample">${sample()}</div></section>`,
  settings: () => `${title('Settings', 'Changes are saved right away.')}
    <section class="card set"><div><h3>Time to undo</h3><p>How long an email waits before it is sent.</p></div>${choice('undo', 'Time to undo')}</section>
    <section class="card set"><div><h3>Check for mail every</h3></div>${choice('check', 'Check for mail every')}</section>
    <section class="card set">${toggle('read', 'React to mark as read', 'Any reaction on an email marks it as read in Gmail.')}</section>
    <section class="card set">${toggle('promotions', 'Show promotions', "Mail from Gmail's Promotions and Social tabs.")}</section>
    <section class="card list">${row('Mail group', data.group ? 'Connected' : 'Not connected', 'choose')}${row('Gmail account', esc(data.address ?? 'Not known yet'), 'account')}${row("What's new", `Version ${esc(data.version)}`, 'news')}${row('TopicMail News', 'Our Telegram channel', 'channel')}
      <button class="item" data-act="maker"><span style="flex:1"><b>Made by HandyLabs</b><em>The team behind TopicMail</em></span>${makerLogo(36)}</button></section>
    ${btn('Log out and delete my data', 'logout', 'warn')}`,
};

const chips = (name) => data.words[name].map((word) => `<button class="chip" data-act="drop" data-k="${name}" data-v="${esc(word)}" aria-label="Remove ${esc(word)}">${esc(word)}${icon(I.cross, 16)}</button>`).join('') || '<p class="note">No words yet.</p>';

/** An example with the person's words marked, by the rules of the bot. */
function sample() {
  const words = ['good', 'bad'].flatMap((name) => data.words[name].map((word) => [word, name])).sort((a, b) => b[0].length - a[0].length);
  const text = 'Hi! We have a remote design role open and would love to set up an interview. The first week is an unpaid trial, and there is no relocation.';
  if (!words.length) return `<p class="mail">${text}</p>`;
  const count = { good: 0, bad: 0 };
  const pattern = words.map(([word]) => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&').replaceAll(' ', '\\s+')).join('|');
  const html = text.split(new RegExp(`(?<![\\p{L}\\p{N}_])(${pattern})(?![\\p{L}\\p{N}_])`, 'giu')).map((part, i) => {
    if (i % 2 === 0) return esc(part);
    const kind = words.find(([word]) => word.toLowerCase() === part.toLowerCase())?.[1] ?? 'good';
    count[kind]++;
    return `<mark class="${kind}">${esc(part)}</mark>`;
  }).join('');
  return `<div class="tally"><mark class="good">${count.good} good</mark><mark class="bad">${count.bad} bad</mark></div><p class="mail">${html}</p>`;
}

/* ---- showing them ---- */
function paint(color) {
  tg?.setHeaderColor?.(color);
}
function draw() {
  const { color, html } = hero(tab, mood());
  paint(color);
  $('nav').hidden = false;
  $('nav').innerHTML = TABS.map(([name, label]) => `<button class="tab" data-act="tab" data-v="${name}"${tab === name ? ' aria-current="page"' : ''}><span>${icon(I[name])}</span>${label}</button>`).join('');
  $('view').innerHTML = `${html}<main>${SCREENS[tab]()}</main>`;
}
/** A screen without the rest of the app, for when there is nothing to control yet. */
function alone(face, head, text, button = '') {
  const { color, html } = hero('home', face);
  paint(color);
  $('nav').hidden = true;
  $('view').innerHTML = `${html}<main>${title(head, text)}${button}</main>`;
}
let timer;
function toast(text) {
  $('toast').textContent = text;
  clearTimeout(timer);
  timer = setTimeout(() => { $('toast').textContent = ''; }, 2600);
}
function failed(error) {
  toast(error.message);
  tg.HapticFeedback?.notificationOccurred('error');
}
function done(text) {
  if (text) toast(text);
  tg.HapticFeedback?.notificationOccurred('success');
}
let back = null;
function close() {
  if (!$('over').firstChild) return;
  $('over').innerHTML = '';
  tg.BackButton?.hide();
  back?.focus?.({ preventScroll: true });
}
function sheet(html, label) {
  if (!$('over').firstChild) back = document.activeElement;
  $('over').innerHTML = `<div class="shade"><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(label)}" tabindex="-1">${html}</div></div>`;
  $('over').querySelector('.sheet').focus({ preventScroll: true });
  tg.BackButton?.show();
}
/** Marks the pressed button as busy while the bot works. */
async function busy(button, work) {
  button.classList.add('wait');
  button.disabled = true;
  try {
    return await work();
  } finally {
    button.classList.remove('wait');
    button.disabled = false;
  }
}

/* ---- what the buttons do ---- */
const find = (address) => data.senders.find((s) => s.address === address);
const who = (sender) => `<div class="who">${picture(sender)}<div><h2>${esc(nameOf(sender))}</h2><p>${esc(sender.address)}</p></div></div>`;

function showSender(also) {
  const others = also === null ? '<p class="note">Looking for others in this topic…</p>'
    : also.length ? `<div class="card list">${also.map((other) => `<div class="item"><span style="flex:1"><b>${esc(other.name || other.address)}</b><em>${other.name ? esc(other.address) : 'Shares this topic'}</em></span><button class="link" data-act="split" data-v="${esc(other.address)}">Separate</button></div>`).join('')}</div>` : '';
  sheet(`${who(chosen)}${others}${btn('Open topic', 'topic', 'main')}${data.senders.length > 1 ? btn('Merge with another sender', 'merge') : ''}${btn('Close', 'close')}`, nameOf(chosen));
}

/** Stores a setting. It shows right away and goes back if the bot can't store it. */
async function store(name, value) {
  const before = data.settings[name];
  if (before === value) return;
  const show = () => {
    for (const el of document.querySelectorAll(`[data-k="${name}"]`)) {
      el.setAttribute('aria-checked', el.dataset.act === 'flip' ? data.settings[name] : el.dataset.v === String(data.settings[name]));
    }
  };
  data.settings[name] = value;
  show();
  tg.HapticFeedback?.selectionChanged();
  try {
    await ask('set', { name, value });
    toast('Saved');
  } catch (error) {
    // A newer tap may have changed it again meanwhile.
    if (data.settings[name] === value) data.settings[name] = before;
    show();
    failed(error);
  }
}

function showWords() {
  if (tab !== 'words') return;
  for (const name of ['good', 'bad']) $(`chips-${name}`).innerHTML = chips(name);
  $('sample').innerHTML = sample();
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function look() {
  const before = data.last;
  const known = data.senders[0]?.last ?? 0;
  take(await ask('look'));
  // The look itself happens in the background.
  for (let i = 0; i < 12 && data.last === before && age(before) > 15_000 && !data.ended; i++) {
    await wait(1500);
    take(await ask('last'));
  }
  const looked = data.last !== before || age(before) <= 15_000;
  await load();
  if (data.ended) return failed(new Error('Google signed me out'));
  if (!looked) return done('Still looking. New mail will arrive in your group');
  if (data.waiting) return done(coming());
  return done((data.senders[0]?.last ?? 0) > known ? 'New mail arrived' : 'You are up to date');
}

/** Things that go on in the chat with the bot, where Telegram has the buttons for them. */
const inChat = (action) => (_, el) => busy(el, async () => {
  await ask(action);
  tg.close();
});

const ACTS = {
  tab(name) {
    tab = name;
    close();
    draw();
    $('view').scrollTop = 0;
    tg.HapticFeedback?.selectionChanged();
  },
  close,
  again: () => start(),
  group: () => tg.openTelegramLink(`${data.group}1`),
  channel: () => tg.openTelegramLink(data.channel),
  maker: () => tg.openTelegramLink(data.maker),
  topic: () => tg.openTelegramLink(`${data.group}${chosen.topic}`),
  choose() {
    sheet(`<h2>${data.group ? 'Use another mail group?' : 'Choose a mail group'}</h2><p class="note">Telegram makes the group from our chat, so I send you the button there.</p>${btn('Go to the chat', 'connect', 'main')}${btn('Cancel', 'close')}`, 'Mail group');
  },
  connect: inChat('connect'),
  login: inChat('login'),
  account() {
    sheet(`<h2 style="overflow-wrap:anywhere">${esc(data.address ?? 'Your Gmail')}</h2><p class="note">I read new mail, send what you write in your group, and mark mail as read. To use another account, log out first.</p>${btn('Close', 'close')}`, 'Gmail account');
  },
  news() {
    sheet(`<h2>New in ${esc(data.version)}</h2>${data.changes.map((change) => `<p>${esc(change)}</p>`).join('')}${btn('Close', 'close')}`, "What's new");
  },
  async look(_, el) {
    el.textContent = 'Checking…';
    $('hero').classList.add('looking');
    try {
      await busy(el, look);
    } finally {
      if (tab === 'home' && !$('over').firstChild) draw();
    }
  },
  async sender(address) {
    chosen = find(address);
    const mine = chosen;
    showSender(null);
    const { also } = await ask('sender', { address });
    if (chosen === mine && $('over').firstChild) showSender(also);
  },
  merge() {
    sheet(`<h2>Where should mail from ${esc(nameOf(chosen))} go?</h2><p class="note">Their topic is closed, and new mail arrives in the one you pick.</p>${search('find-into', 'into-list')}<div class="card list" id="into-list">${people('', 'into', chosen.address)}</div>${btn('Cancel', 'close')}`, 'Merge');
  },
  into(address) {
    const to = find(address);
    sheet(`<h2>Merge these two?</h2>${who(chosen)}<p class="note">goes into</p>${who(to)}<button class="btn main" data-act="join" data-v="${esc(address)}">Merge</button>${btn('Cancel', 'close')}`, 'Merge');
  },
  join: (address, el) => busy(el, async () => {
    const to = find(address);
    take(await ask('merge', { from: chosen.address, to: address }));
    close();
    draw();
    done(`Merged into ${nameOf(to)}`);
  }),
  split: (unit, el) => busy(el, async () => {
    const before = data.senders.length;
    take(await ask('split', { address: chosen.address, unit }));
    close();
    draw();
    done(data.senders.length > before ? 'It has its own topic now' : 'It gets its own topic with the next email');
  }),
  set: (value, el) => store(el.dataset.k, Number(value)),
  flip: (_, el) => store(el.dataset.k, !data.settings[el.dataset.k]),
  async drop(word, el) {
    take(await busy(el, () => ask('drop', { list: el.dataset.k, word })));
    showWords();
    tg.HapticFeedback?.impactOccurred('light');
  },
  logout() {
    sheet(`<h2>Log out of TopicMail?</h2><p class="note">I end my Google login and delete everything I stored. Messages already in your group stay there.</p>${btn('Log out and delete', 'leave', 'warn')}${btn('Stay connected', 'close')}`, 'Log out');
  },
  leave: (_, el) => busy(el, async () => {
    await ask('logout');
    close();
    data = null;
    alone('paused', 'You are logged out', 'My Google login is ended and what I stored is deleted. To come back, write /start in our chat.');
  }),
};

document.addEventListener('click', (event) => {
  if (event.target.classList.contains('shade')) return close();
  const el = event.target.closest('[data-act]');
  if (!el || el.disabled) return undefined;
  return Promise.resolve(ACTS[el.dataset.act](el.dataset.v, el)).catch(failed);
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
document.addEventListener('input', ({ target }) => {
  if (target.dataset.list === 'found') $('found').innerHTML = people(target.value, 'sender');
  if (target.dataset.list === 'into-list') $('into-list').innerHTML = people(target.value, 'into', chosen.address);
});
document.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const name = form.dataset.list;
  const input = form.querySelector('input');
  const text = input.value;
  if (!text.trim()) return;
  try {
    const answer = await busy(form.querySelector('button'), () => ask('add', { list: name, text }));
    take({ words: answer.words });
    showWords();
    if (input.value === text) input.value = '';
    $(`error-${name}`).textContent = answer.notes.join(' ');
    tg.HapticFeedback?.impactOccurred('light');
  } catch (error) {
    failed(error);
  }
});
// The keyboard leaves little room, so the bar with the tabs makes way for it.
document.addEventListener('focusin', ({ target }) => $('app').classList.toggle('typing', target.matches('input')));
document.addEventListener('focusout', () => $('app').classList.remove('typing'));

function theme() {
  document.documentElement.dataset.theme = tg.colorScheme;
  const paper = tg.colorScheme === 'dark' ? '#141E36' : '#FFF6EA';
  tg.setBackgroundColor?.(paper);
  if (tg.isVersionAtLeast?.('7.10')) tg.setBottomBarColor(paper);
}

async function start() {
  alone('ok', 'One moment', 'I am looking at your mail.');
  $('hero').classList.add('looking');
  try {
    await load();
  } catch (error) {
    return alone('ended', 'I could not open', esc(error.message), btn('Try again', 'again', 'main'));
  }
  if (data.new) return alone('ok', 'Your mail, as a chat', 'Connect your Gmail and get a Telegram group with a topic for every sender. I send you the button in our chat.', btn('Connect Gmail', 'login', 'main')
    + `<button class="maker" data-act="maker">${makerLogo(28)}Made by HandyLabs</button>`);
  return draw();
}

if (tg?.initData) {
  tg.ready();
  tg.expand();
  if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes();
  if (tg.isVersionAtLeast('6.1')) tg.BackButton.onClick(close);
  theme();
  tg.onEvent('themeChanged', theme);
  // Mail goes on arriving while the app is open in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !data || data.new || Date.now() - at < MIN) return;
    load().then(() => { if (tab !== 'words' && !$('over').firstChild) draw(); }).catch(() => {});
  });
  start();
} else alone('paused', 'Open me in Telegram', 'This page works from the Open button in your chat with the TopicMail bot.');
