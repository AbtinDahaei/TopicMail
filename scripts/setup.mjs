// Connects Telegram, Google and Cloudflare. Run it with "npm run setup".
// Everything secret goes straight to Cloudflare. Nothing is written to this folder.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { UPDATES } from '../src/core/setup.js';
import { googleLogin } from './google-login.mjs';
import { telegram, waitUntilReady } from './webhook.mjs';

const terminal = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (question) => {
  for (;;) {
    const answer = (await terminal.question(`${question}\n> `)).trim();
    if (answer) return answer;
  }
};

async function openBrowser(url) {
  const [command, ...args] = { darwin: ['open'], win32: ['rundll32', 'url.dll,FileProtocolHandler'] }[process.platform] ?? ['xdg-open'];
  spawn(command, [...args, url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

function wrangler(args, options = {}) {
  const result = spawnSync('npx', ['wrangler', ...args], {
    stdio: 'inherit', shell: process.platform === 'win32', ...options, env: { ...process.env, ...options.env },
  });
  if (result.status !== 0) throw new Error(`"wrangler ${args.join(' ')}" did not finish.`);
}

const saveSecrets = (secrets) => wrangler(['secret', 'bulk'], { input: JSON.stringify(secrets), stdio: ['pipe', 'inherit', 'inherit'] });

async function connectTelegram() {
  console.log('\n— Telegram —');
  const token = await ask('Paste the token that @BotFather gave you:');
  const call = telegram(token);
  const { username } = await call('getMe');
  console.log(`Found @${username}.`);
  return { call, username, token };
}

async function connectGoogle() {
  console.log('\n— Google —');
  const clientId = await ask('Paste the client ID of your Google desktop app:');
  const clientSecret = await ask('Paste its client secret:');
  const refreshToken = await googleLogin({ clientId, clientSecret, open: openBrowser });
  console.log('Google is connected.');
  return { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, GOOGLE_REFRESH_TOKEN: refreshToken };
}

function deploy() {
  console.log('\n— Cloudflare —');
  const dir = mkdtempSync(join(tmpdir(), 'topicmail-'));
  const output = join(dir, 'deploy.ndjson');
  try {
    terminal.pause();
    wrangler(['deploy'], { env: { WRANGLER_OUTPUT_FILE_PATH: output } });
    const deployed = readFileSync(output, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).find((entry) => entry.type === 'deploy');
    const url = deployed?.targets?.find((target) => /^https:\/\/[^\s]+\.workers\.dev/.test(target));
    if (!url) throw new Error('Cloudflare did not report a workers.dev address for the Worker.');
    return new URL(url).origin;
  } finally {
    rmSync(dir, { recursive: true });
  }
}

try {
  if (process.argv.includes('--login-only')) {
    saveSecrets(await connectGoogle());
    console.log('\nDone. TopicMail reads your mail again within ten minutes.');
  } else {
    const { call, username, token } = await connectTelegram();
    const secrets = {
      TELEGRAM_TOKEN: token, ...await connectGoogle(),
      WEBHOOK_SECRET: randomBytes(32).toString('hex'),
      // Whoever opens the bot with this code first becomes its owner.
      SETUP_CODE: randomBytes(24).toString('base64url'),
    };
    const url = deploy();
    saveSecrets(secrets);
    console.log('\nWaiting until the program answers. A new address can take a minute or two.');
    await waitUntilReady(url, secrets.WEBHOOK_SECRET);
    await call('setWebhook', {
      url: `${url}/telegram`, secret_token: secrets.WEBHOOK_SECRET, max_connections: 40,
      allowed_updates: UPDATES,
    });
    const link = `https://t.me/${username}?start=${secrets.SETUP_CODE}`;
    console.log(`\nDone. Open this link and press Start. The bot then helps you make the group for your mail.\nThe link makes you the owner and works once, so don't share it.\n\n${link}\n`);
    await openBrowser(link);
  }
} catch (error) {
  console.error(`\n${error.message}\nNothing is lost: run the same command again.`);
  process.exitCode = 1;
} finally {
  terminal.close();
}
