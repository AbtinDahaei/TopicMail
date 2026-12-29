// The characters of the bot's and the group's avatars, in the coordinates of those pictures.
// The page is the envelope that they look out of.
const NAVY = '#17233F';
const FLAP = 'M190 508Q202 434 266 472L476 594Q512 614 548 594L758 472Q822 434 834 508V640H190z';

const eye = (x, y, w, h, shut) => (shut
  ? `<rect x="${x - 6}" y="${y + h / 2}" width="${w + 12}" height="14" rx="7" fill="${NAVY}"/>`
  : `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${w / 2}" fill="${NAVY}"/>`);
const eyes = (x, y) => eye(x, y, 40, 68) + eye(x + 68, y, 40, 68);
const sign = (x, y, d) => `<path d="${d}" transform="translate(${x} ${y})" fill="none" stroke="${NAVY}" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/>`;
const gloss = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${w / 2}" fill="#fff" opacity=".3"/>`;

const MOUTHS = { ok: 'M470 472Q512 514 554 472', paused: 'M484 484H540', ended: 'M470 496Q512 454 554 496' };
const LAMPS = { ok: '#FFF6EA', paused: '#8CC8FF', ended: '#FFC23D' };

function bot(mood) {
  const shut = mood === 'paused';
  return `<g class="fig"><path d="M512 270V176" stroke="${NAVY}" stroke-width="28"/><circle cx="512" cy="160" r="38" fill="${LAMPS[mood]}"/><circle cx="500" cy="148" r="10" fill="#fff"/>
  <rect x="312" y="236" width="400" height="460" rx="150" fill="#FFC23D"/>${gloss(338, 330, 20, 130)}<circle cx="352" cy="300" r="12" fill="#fff" opacity=".4"/>
  <g class="lids">${eye(402, 330, 56, 94, shut)}${eye(566, 330, 56, 94, shut)}</g><path d="${MOUTHS[mood]}" fill="none" stroke="${NAVY}" stroke-width="26" stroke-linecap="round"/></g>`;
}
const head = (x, y, w, fill, face) => `<g class="fig"><rect x="${x}" y="${y}" width="${w}" height="560" rx="${w / 2}" fill="${fill}"/>${gloss(x + 20, y + w / 2, 14, 70)}<g class="lids">${face}</g></g>`;

/** Each screen's color, a lighter one behind the characters, how much of the picture shows, and who is in it. */
const HEROES = {
  home: (mood) => ({ colors: mood === 'ok' ? ['#FF6A45', '#FF9A70'] : ['#5C7BB5', '#86A3D6'], top: 96, art: bot(mood) }),
  people: () => ({
    colors: ['#12806F', '#2BA18D'], top: 196,
    art: head(210, 292, 212, '#FF6A45', eyes(262, 364)) + head(602, 292, 212, '#8CC8FF', eyes(654, 364)) + head(384, 226, 256, '#FFC23D', eyes(458, 320)),
  }),
  words: () => ({
    colors: ['#FFC23D', '#FFDB85'], top: 196,
    art: head(276, 256, 224, '#12806F', sign(338, 350, 'M0 44 34 78 100 4')) + head(524, 256, 224, '#FF6A45', sign(594, 352, 'M0 0 84 84M84 0 0 84')),
  }),
  settings: () => ({ colors: ['#8CC8FF', '#BCE0FF'], top: 196, art: `<g transform="translate(0 96)">${bot('ok')}</g>` }),
};

/** The top of a screen: { color, html }. `mood` is ok, paused or ended. */
export function hero(screen, mood) {
  const { colors: [color, glow], top, art } = HEROES[screen](mood);
  return {
    color,
    html: `<div class="hero" id="hero" style="--field:${color};--glow:${glow}"><svg viewBox="202 ${top} 620 ${622 - top}" aria-hidden="true">${art}<path class="flap" d="${FLAP}"/></svg></div>`,
  };
}
