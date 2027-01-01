// The few web pages of a shared TopicMail: what it is, what it keeps, and the end of the Google login.
// The pictures are the bot's and the group's avatars, drawn into the page so that nothing is loaded from elsewhere.
import { makerLogo } from '../../public/app/maker.js';
import { MAKER_URL } from '../core/maker.js';

/** The speech bubble that both avatars carry. */
const BUBBLE = 'M202 508Q202 434 266 472L476 594Q512 614 548 594L758 472Q822 434 822 508V672a96 96 0 0 1-96 96H432L314 860Q286 880 286 844V767A96 96 0 0 1 202 672z';

const picture = (name, background, figures) => `<svg role="img" aria-label="${name}" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${background}"/>${figures}<path fill="#FFF6EA" d="${BUBBLE}"/></svg>`;

const eyes = (left, right, y) => [left, right].map((x) => `<rect x="${x}" y="${y}" width="40" height="68" rx="20" fill="#17233F"/>`).join('');

const BOT = picture('The TopicMail bot', '#FF6A45', '<path d="M512 270V176" stroke="#17233F" stroke-width="28" stroke-linecap="round"/><circle cx="512" cy="160" r="38" fill="#FFF6EA"/>'
  + '<rect x="312" y="236" width="400" height="460" rx="150" fill="#FFC23D"/><rect x="402" y="330" width="56" height="94" rx="28" fill="#17233F"/><rect x="566" y="330" width="56" height="94" rx="28" fill="#17233F"/>'
  + '<path d="M470 472Q512 514 554 472" fill="none" stroke="#17233F" stroke-width="26" stroke-linecap="round"/>');

const GROUP = picture('A mail group with a topic for every sender', '#12806F', `<rect x="210" y="272" width="212" height="380" rx="106" fill="#FF6A45"/>${eyes(262, 330, 344)}`
  + `<rect x="602" y="272" width="212" height="380" rx="106" fill="#8CC8FF"/>${eyes(654, 722, 344)}<rect x="384" y="168" width="256" height="560" rx="128" fill="#FFC23D"/>${eyes(458, 526, 262)}`);

const CSS = ':root{--bg:#FFF6EA;--card:#fff;--ink:#17233F;--soft:#4b5573;--link:#b4381a}'
  + '@media(prefers-color-scheme:dark){:root{--bg:#10182c;--card:#17233F;--ink:#FFF6EA;--soft:#c3c9da;--link:#8CC8FF}}'
  + '*{box-sizing:border-box}body{margin:0;font:17px/1.6 system-ui,sans-serif;background:var(--bg);color:var(--ink)}'
  + 'main{max-width:56rem;margin:0 auto;padding:2.5rem 1.25rem 3rem}a{color:var(--link)}svg{display:block;width:100%;height:auto}'
  + 'h1{font-size:clamp(2rem,6vw,3.25rem);line-height:1.1;margin:0 0 1rem;text-wrap:balance}h2{font-size:1.25rem;margin:1.75rem 0 .5rem}'
  + '.hero,.band{display:grid;gap:2rem;align-items:center}.hero svg{border-radius:28%;max-width:17rem;margin:0 auto}'
  + '.lead{font-size:1.2rem;color:var(--soft)}a.button{display:inline-block;padding:.75rem 1.25rem;border-radius:2rem;background:#FF6A45;color:#17233F;font-weight:700;text-decoration:none}'
  + '.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));gap:1rem;margin:3rem 0;padding:0;list-style:none}'
  + '.cards li{background:var(--card);border-radius:1.25rem;padding:1.25rem;border-top:.4rem solid #FFC23D}.cards li:nth-child(2){border-color:#FF6A45}.cards li:nth-child(3){border-color:#8CC8FF}'
  + '.cards h2{margin:0 0 .35rem}.cards p{margin:0;color:var(--soft)}'
  + '.band{background:#12806F;color:#fff;border-radius:1.75rem;padding:1.75rem}.band svg{border-radius:50%;max-width:14rem;margin:0 auto}.band h2{margin-top:0}'
  + 'footer{margin-top:2.5rem;color:var(--soft);font-size:.95rem}.maker{display:inline-flex;align-items:center;gap:.6rem;margin-bottom:.75rem;font-weight:600;color:var(--ink);text-decoration:none}.maker svg{width:2.25rem}'
  + '@media(min-width:40rem){.hero{grid-template-columns:3fr 2fr}.band{grid-template-columns:2fr 3fr}}'
  // The plain pages: one narrow column of text under a small picture.
  + 'main.text{max-width:38rem}.text h1{font-size:2rem}.mark{display:block;width:3.5rem;margin-bottom:1rem}.mark svg{border-radius:28%}';

const document = (status, title, body, head = '') => ({
  status,
  html: `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>${title}</title>${head}<style>${CSS}</style></head><body>${body}</body></html>`,
});

export function page(status, title, body) {
  return document(status, `${title} · TopicMail`, `<main class="text"><a class="mark" href="/">${BOT}</a><h1>${title}</h1>${body}</main>`);
}

const CONTACT = '<a href="mailto:abtin.dahaei@gmail.com">abtin.dahaei@gmail.com</a>';

/** Shows Google's Search Console who the site belongs to. It has to stay for the proof to hold. */
const VERIFICATION = '<meta name="google-site-verification" content="Vdg9LssjUMRvaCi1gOn7pYVZhVZA7zhAQ-k3LArn-wE">';

export const home = () => document(200, 'TopicMail', '<main>'
  + '<header class="hero"><div><h1>Your mail, as a chat.</h1>'
  + '<p class="lead">TopicMail shows your Gmail as a private Telegram group, with a topic for every sender.</p>'
  + `<p><a class="button" href="/privacy">Privacy policy</a></p></div>${BOT}</header>`
  + '<ul class="cards">'
  + '<li><h2>🗂 One topic per person</h2><p>Each sender has a place of their own, so a conversation stays together.</p></li>'
  + '<li><h2>✉️ Write to reply</h2><p>A message in a topic goes out as an email from your address. You have time to undo it.</p></li>'
  + '<li><h2>👀 React to mark read</h2><p>Put a reaction on an email and it is marked as read in Gmail.</p></li>'
  + '</ul>'
  + `<section class="band">${GROUP}<div><h2>Free to use</h2>`
  + '<p>Your mail is shown in a private group of your own. TopicMail keeps no subjects and no text of the mail it shows.</p>'
  + '<p>Write /logout to the bot at any time: it ends the Google login and deletes what it stored.</p></div></section>'
  + `<footer><a class="maker" href="${MAKER_URL}">${makerLogo(36)}Made by HandyLabs</a><br>TopicMail · <a href="/privacy">Privacy policy</a> · Contact: ${CONTACT}</footer></main>`, VERIFICATION);

export const privacy = () => page(200, 'Privacy', `<p>TopicMail shows your Gmail in a private Telegram group of your own. The person who runs this bot operates the server.</p>
<h2>What it may do with your Google account</h2>
<ul>
<li>Read your mail and the names of its folders, to show them in your group. Folder names are not stored.</li>
<li>Send mail that you write in your group.</li>
<li>If you allow it: remove the unread mark from a mail that you react to. Google's permission for this would also allow other changes; TopicMail makes none.</li>
<li>If you allow it: read your contacts, only to show their photos.</li>
</ul>
<h2>What it stores</h2>
<ul>
<li>Your Google login, encrypted.</li>
<li>Your Telegram number and first name.</li>
<li>Your Gmail address. The person who runs this bot can see which addresses are connected.</li>
<li>For each sender: address, name and which topic is theirs. For each mail: its ID, date and who it was with. No subjects and no text.</li>
<li>Your settings, with the good and bad words you choose. Mail is checked for them as it is shown, and the result is not kept.</li>
<li>Text and file references of an email that you are writing, until it is sent.</li>
</ul>
<p>Mail shown in your group is stored by Telegram, not by TopicMail. Nothing is sold, shared, used for ads or used to train any model.
The person who runs the server could technically read your mail through your login, so use it only if you trust them.</p>
<h2>Leaving</h2>
<p>Write /logout to the bot. It ends the Google login and deletes what it stored. You can also end it at
<a href="https://myaccount.google.com/permissions">your Google account</a>.</p>
<p>TopicMail's use of information received from Google APIs follows the
<a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
<h2>Contact</h2>
<p>Questions about this page or your data: ${CONTACT}</p>`);
