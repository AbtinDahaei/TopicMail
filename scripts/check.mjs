// Shows whether Telegram can reach the bot's Worker. Run it with "npm run check".
import { createInterface } from 'node:readline/promises';
import { diagnose, telegram } from './webhook.mjs';

const terminal = createInterface({ input: process.stdin, output: process.stdout });
try {
  const token = (await terminal.question('Paste the token that @BotFather gave you. It is only sent to Telegram:\n> ')).trim();
  const call = telegram(token);
  const { username } = await call('getMe');
  console.log(`\n@${username}\n${diagnose(await call('getWebhookInfo'))}`);
} catch (error) {
  console.error(`\n${error.cause?.message ?? error.message}`);
  process.exitCode = 1;
} finally {
  terminal.close();
}
