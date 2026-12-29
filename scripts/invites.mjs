// Lets other people use the bot. Run it with "npm run invites", after "npm run setup".
// Everything secret goes straight to Cloudflare. Nothing is written to this folder.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

const terminal = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (question) => {
  for (;;) {
    const answer = (await terminal.question(`${question}\n> `)).trim();
    if (answer) return answer;
  }
};

function wrangler(args, options = {}) {
  const result = spawnSync('npx', ['wrangler', ...args], {
    stdio: 'inherit', shell: process.platform === 'win32', ...options, env: { ...process.env, ...options.env },
  });
  if (result.status !== 0) throw new Error(`"wrangler ${args.join(' ')}" did not finish.`);
  return result;
}

function deploy() {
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

/** The key that stored logins are encrypted with must stay the same, or all of them are lost. */
function hasKey() {
  const result = wrangler(['secret', 'list', '--format', 'json'], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
  return JSON.parse(result.stdout).some((secret) => secret.name === 'TOKEN_KEY');
}

try {
  const url = deploy();
  console.log('\n— Google —\nIn a new Google Cloud project: turn on the Gmail API and the People API, set the audience to External,');
  console.log('publish the app, and create an OAuth client of the type "Web application" with this redirect URI:');
  console.log(`\n  ${url}/google/callback\n`);
  const secrets = {
    WEB_CLIENT_ID: await ask('Paste its client ID:'),
    WEB_CLIENT_SECRET: await ask('Paste its client secret:'),
  };
  if (!hasKey()) secrets.TOKEN_KEY = randomBytes(32).toString('base64');
  wrangler(['secret', 'bulk'], { input: JSON.stringify(secrets), stdio: ['pipe', 'inherit', 'inherit'] });
  console.log('\nDone. Anyone can now start your bot and connect their Gmail: share its link.');
  console.log(`Home page: ${url}/\nPrivacy:   ${url}/privacy`);
} catch (error) {
  console.error(`\n${error.message}\nNothing is lost: run the same command again.`);
  process.exitCode = 1;
} finally {
  terminal.close();
}
