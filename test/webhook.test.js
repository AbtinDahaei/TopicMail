import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnose, waitUntilReady } from '../scripts/webhook.mjs';

const wait = async () => {};

test('the setup waits until the new address really answers', async () => {
  const seen = [];
  const answers = [new TypeError('fetch failed'), { status: 404 }, { status: 200 }];
  await waitUntilReady('https://x.workers.dev', 'secret', {
    wait,
    http: async (url, init) => {
      seen.push([url, init.headers['X-Telegram-Bot-Api-Secret-Token']]);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[0], ['https://x.workers.dev/telegram', 'secret']);
});

test('an address that never answers stops the setup with the reason', async () => {
  await assert.rejects(waitUntilReady('https://x.workers.dev', 's', { wait, http: async () => ({ status: 500 }) }), /500/);
});

test('the check explains what Telegram reports', () => {
  const at = 1_800_000_000;
  const now = at * 1000 + 5 * 60_000;
  assert.match(diagnose({ url: '' }, now), /npm run setup/);
  const failing = diagnose({ url: 'https://x/telegram', pending_update_count: 2, last_error_date: at, last_error_message: 'SSL error' }, now);
  assert.match(failing, /waiting: 2\n[^]*5 minutes ago[^]*SSL error/);
  assert.match(diagnose({ url: 'https://x/telegram', pending_update_count: 0 }, now), /no problem/i);
});
