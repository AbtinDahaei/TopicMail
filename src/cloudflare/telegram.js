import { TelegramError } from '../core/errors.js';

const TIMEOUT = 30_000;

/** Talks to Telegram over its public Bot API. */
export function createTelegram(token) {
  const base = `https://api.telegram.org/bot${token}`;

  async function read(request) {
    let response;
    try {
      response = await request;
    } catch (error) {
      // The address holds the bot token, so it must not end up in the logs.
      throw new Error(`Telegram could not be reached: ${String(error.message).replaceAll(token, '***')}`);
    }
    const data = await response.json().catch(() => ({ description: `HTTP ${response.status}` }));
    if (!data.ok) throw new TelegramError(data.error_code ?? response.status, data.description, data.parameters?.retry_after, data.parameters?.migrate_to_chat_id);
    return data.result;
  }

  const call = (method, params) => read(fetch(`${base}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(TIMEOUT),
  }));

  return {
    call,
    upload(method, params, field, file) {
      const form = new FormData();
      for (const [key, value] of Object.entries(params)) form.append(key, String(value));
      form.append(field, new File([file.bytes], file.name, { type: file.type }));
      return read(fetch(`${base}/${method}`, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT * 2) }));
    },
    async download(fileId) {
      const { file_path: path } = await call('getFile', { file_id: fileId });
      const response = await fetch(`https://api.telegram.org/file/bot${token}/${path}`, { signal: AbortSignal.timeout(TIMEOUT * 2) })
        .catch(() => { throw new Error('The file could not be downloaded from Telegram'); });
      if (!response.ok) throw new TelegramError(response.status, 'The file could not be downloaded');
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
