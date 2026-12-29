/** How the owner reconnects, which depends on whether they run the bot themselves or share one. */
export function how({ hosted } = {}) {
  return hosted
    ? { login: 'Write /login to me in our private chat', loginHtml: 'Write /login to me in our private chat', back: 'To come back, send /start.' }
    : { login: 'Run npm run login on your computer', loginHtml: 'Run <code>npm run login</code> on your computer', back: 'To connect again, run <code>npm run setup</code> on your computer.' };
}
