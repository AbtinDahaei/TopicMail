import { fromBase64, toBase64 } from './bytes.js';
import { GmailError, LoginEndedError } from './errors.js';
import { allows } from './scopes.js';

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CONTACTS = 'https://people.googleapis.com/v1/people/me/connections?personFields=emailAddresses,photos&pageSize=1000'
  + '&sources=READ_SOURCE_TYPE_CONTACT&sources=READ_SOURCE_TYPE_PROFILE';

export function createGmail({ http, config, kv, now }) {
  async function accessToken(fresh = false) {
    const saved = fresh ? null : await kv.get('token');
    if (saved && saved.until > now()) return saved.value;
    const body = Object.entries({
      client_id: config.clientId, client_secret: config.clientSecret,
      refresh_token: config.refreshToken, grant_type: 'refresh_token',
    }).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
    const response = await http('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    });
    const data = await response.json();
    if (data.error === 'invalid_grant') throw new LoginEndedError();
    if (!response.ok) throw new GmailError(response.status, data.error_description ?? data.error ?? 'login failed');
    await kv.set('token', { value: data.access_token, until: now() + (data.expires_in - 120) * 1000, scope: data.scope });
    return data.access_token;
  }

  async function request(path, init = {}, url = `${BASE}/${path}`) {
    for (let attempt = 0; ; attempt++) {
      const token = await accessToken(attempt > 0);
      const response = await http(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
      if (response.status === 401 && attempt === 0) continue;
      if (response.ok) return response.json();
      const text = await response.text();
      let message = text.slice(0, 200);
      try {
        message = JSON.parse(text).error.message;
      } catch { /* not JSON: keep the raw text */ }
      throw new GmailError(response.status, message);
    }
  }

  /** Ends the login at Google. A login that has already ended counts as done. */
  async function revoke() {
    const response = await http('https://oauth2.googleapis.com/revoke', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `token=${encodeURIComponent(config.refreshToken)}`,
    });
    if (!response.ok && response.status !== 400) throw new GmailError(response.status, 'the login could not be revoked');
  }

  return {
    accessToken,
    /** Whether the login includes sending mail. Where Google does not say, Gmail decides when an email goes out. */
    async maySend() {
      await accessToken();
      const { scope } = await kv.get('token');
      return !scope || allows(scope).send;
    },
    revoke,
    /** The only change that is ever made to a mail. */
    markRead: (id) => request(`messages/${id}/modify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ removeLabelIds: ['UNREAD'] }),
    }),
    contacts: (pageToken) => request('', {}, `${CONTACTS}${pageToken ? `&pageToken=${pageToken}` : ''}`),
    labels: () => request('labels'),
    profile: () => request('profile'),
    message: (id, format = 'full') => request(`messages/${id}?format=${format}`),
    list: (query, pageToken) => request(`messages?maxResults=200&q=${encodeURIComponent(query)}${pageToken ? `&pageToken=${pageToken}` : ''}`),
    history: (start, pageToken) => request(`history?historyTypes=messageAdded&maxResults=500&startHistoryId=${start}${pageToken ? `&pageToken=${pageToken}` : ''}`),
    attachment: async (id, attachmentId) => fromBase64((await request(`messages/${id}/attachments/${attachmentId}`)).data),
    send: (mime, threadId) => request('messages/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: toBase64(mime, true), ...(threadId ? { threadId } : {}) }),
    }),
  };
}
