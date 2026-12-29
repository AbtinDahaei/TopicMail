// What Telegram needs from the Worker's address: that it answers, and what went wrong if it didn't.
import { setTimeout as sleep } from 'node:timers/promises';

const TRIES = 24;
const PAUSE = 5000;

/** Calls the Telegram Bot API from this computer. */
export const telegram = (token) => async (method, params = {}) => {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  });
  const data = await response.json();
  if (!data.ok) throw new Error(`Telegram said: ${data.description}`);
  return data.result;
};

/** A new workers.dev address and new secrets can take a while to work. An empty update shows when they do. */
export async function waitUntilReady(url, secret, { http = fetch, wait = sleep } = {}) {
  let problem;
  for (let i = 0; i < TRIES; i++) {
    if (i) await wait(PAUSE);
    try {
      const { status } = await http(`${url}/telegram`, {
        method: 'POST', body: '{"update_id":0}', signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
      });
      if (status === 200) return;
      problem = `it answered with status ${status}`;
    } catch (error) {
      problem = error.cause?.message ?? error.message;
    }
  }
  throw new Error(`The Worker at ${url} is uploaded but doesn't work yet: ${problem}.`);
}

/** Puts the answer of getWebhookInfo into words. */
export function diagnose(info, now = Date.now()) {
  if (!info.url) return 'Telegram has no address for this bot. Run "npm run setup" to connect it.';
  const lines = [`Telegram sends messages to ${info.url}`, `Messages still waiting: ${info.pending_update_count ?? 0}`];
  if (info.last_error_date) {
    const minutes = Math.max(0, Math.round((now / 1000 - info.last_error_date) / 60));
    lines.push(`The last failed delivery was ${minutes} minutes ago: ${info.last_error_message}`);
  } else {
    lines.push('Telegram reports no problem with the deliveries.');
  }
  return lines.join('\n');
}
