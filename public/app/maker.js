// The logo of HandyLabs, who make TopicMail. Its first letter is partly white, so it always stands on its own dark tile.
// The web pages of the bot draw it from here too.
export const makerLogo = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 1024 1024" aria-hidden="true"><defs>
<linearGradient id="hl-h" gradientUnits="userSpaceOnUse" x1="168" y1="239" x2="514" y2="731"><stop stop-color="#fff"/><stop offset="1" stop-color="#A8D6FF"/></linearGradient>
<linearGradient id="hl-l" gradientUnits="userSpaceOnUse" x1="149" y1="365" x2="413" y2="1012"><stop stop-color="#46DCFF"/><stop offset="1" stop-color="#FF46AF"/></linearGradient></defs>
<rect width="1024" height="1024" rx="256" fill="#0B0A12"/><g transform="translate(154 154) scale(.7)" fill="none" stroke-width="151" stroke-linecap="round" stroke-linejoin="round">
<path d="M213.5 198.5V825.5M213.5 512H558.5" stroke="url(#hl-h)"/><path d="M558.5 198.5V825.5H811" stroke="url(#hl-l)"/></g></svg>`;
