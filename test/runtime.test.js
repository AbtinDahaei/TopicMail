// Runs the real Worker in Cloudflare's own runtime, with Gmail and Telegram replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertV4MiniflareOptions, Miniflare, Response } from 'miniflare';
import { FakeGmail, FakeTelegram, CODE, GROUP, OWNER } from './helpers.js';

const SECRETS = {
  TELEGRAM_TOKEN: '1:abc', WEBHOOK_SECRET: 'hook-secret', SETUP_CODE: CODE,
  GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r',
};

async function start(t, bindings) {
  const dir = mkdtempSync(join(tmpdir(), 'topicmail-'));
  execFileSync('npx', ['wrangler', 'deploy', '--dry-run', '--outdir', dir], { stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  const telegram = new FakeTelegram();
  const gmail = new FakeGmail({ get now() { return Date.now(); } });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [{ type: 'ESModule', path: 'worker.js', contents: readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.js'))), 'utf8') }],
    compatibilityDate: '2026-12-01',
    durableObjects: { MAILBOX: { className: 'Mailbox', useSQLite: true }, CLOCK: { className: 'Clock', useSQLite: true } },
    bindings,
    outboundService: async (request) => {
      const url = new URL(request.url);
      if (url.hostname !== 'api.telegram.org') {
        const reply = await gmail.http(request.url, { headers: { Authorization: request.headers.get('authorization') }, body: await request.text() });
        return Response.json(await reply.json(), { status: reply.status });
      }
      if (url.pathname.startsWith('/file/bot1:abc/')) return new Response(telegram.files.get(url.pathname.split('/').at(-1)));
      const method = url.pathname.replace('/bot1:abc/', '');
      if (request.headers.get('content-type').startsWith('multipart/form-data')) {
        const form = await request.formData();
        const field = form.has('photo') ? 'photo' : 'document';
        const file = form.get(field);
        const params = { message_thread_id: Number(form.get('message_thread_id')) };
        return Response.json({ ok: true, result: await telegram.upload(method, params, field, { name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }) });
      }
      const params = await request.json();
      if (method === 'getFile') return Response.json({ ok: true, result: { file_path: params.file_id } });
      try {
        return Response.json({ ok: true, result: await telegram.call(method, params) });
      } catch (error) {
        return Response.json({ ok: false, error_code: error.code, description: error.message }, { status: error.code });
      }
    },
  }));
  t.after(async () => {
    await mf.dispose();
    rmSync(dir, { recursive: true });
  });
  return { mf, telegram, gmail };
}

async function until(check, what) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting for ${what}`);
}

test('mail comes in, a reply with a photo goes out, and strangers are kept out', async (t) => {
  const { mf, telegram, gmail } = await start(t, SECRETS);
  gmail.add({ from: 'Sara <sara@x.org>', subject: 'Trip', text: 'Join us?', files: [{ name: 'map.pdf', type: 'application/pdf', bytes: Buffer.from('map') }] });
  telegram.files.set('P', new Uint8Array([1, 2, 3]));
  const post = (body, secret = 'hook-secret', path = '/telegram') => mf.dispatchFetch(`http://x${path}`, {
    method: 'POST', body: JSON.stringify(body), headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
  });

  assert.equal((await mf.dispatchFetch('http://x/nothing')).status, 404);
  assert.equal((await post({ update_id: 1 }, 'wrong')).status, 404);
  assert.equal((await post({ update_id: 0 })).status, 200); // the setup asks this way whether the Worker is ready
  assert.equal(telegram.calls.length, 0);

  // The owner opens the bot with the code from the setup and picks a group.
  telegram.group(GROUP);
  const chat = { id: OWNER, type: 'private' };
  const from = { id: OWNER, first_name: 'Abtin' };
  assert.equal((await post({ update_id: 10, message: { message_id: 1, date: 1, from, chat, text: `/start ${CODE}` } })).status, 200);
  assert.equal((await post({ update_id: 11, message: { message_id: 2, date: 1, from, chat, chat_shared: { request_id: 1, chat_id: GROUP } } })).status, 200);
  await until(() => telegram.in('Sara').some((m) => m.file), 'the mail and its file');
  assert.equal(Buffer.from(telegram.in('Sara').at(-1).file.bytes).toString(), 'map');

  const message = {
    message_id: 5000, date: Math.floor(Date.now() / 1000), from: { id: OWNER }, chat: { id: GROUP, type: 'supergroup' },
    message_thread_id: telegram.topicId('Sara'), caption: 'Yes!', photo: [{ file_id: 'P', file_size: 3 }],
  };
  assert.equal((await post({ update_id: 2, message })).status, 200);
  const notice = telegram.in('Sara').at(-1);
  const send = notice.reply_markup.inline_keyboard.flat().find((b) => b.text === 'Send now');
  assert.equal((await post({ update_id: 3, callback_query: { id: 'q', from: { id: OWNER }, data: send.callback_data, message: { message_id: notice.message_id, chat: { id: GROUP } } } })).status, 200);
  assert.equal(gmail.sent.length, 1);
  assert.equal(gmail.sent[0].body, 'Yes!');
  assert.match(gmail.sent[0].raw, /AQID/);
  assert.ok(!telegram.messages.some((m) => m.message_id === notice.message_id), 'the confirmation is removed');
  assert.equal(telegram.reactions.get(message.message_id), '👍');
});

test('without its secrets the Worker does nothing', async (t) => {
  const { mf, telegram } = await start(t, {});
  const response = await mf.dispatchFetch('http://x/telegram', { method: 'POST', body: '{}', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'undefined' } });
  assert.equal(response.status, 404);
  assert.equal(telegram.calls.length, 0);
});
