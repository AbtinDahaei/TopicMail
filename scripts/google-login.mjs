import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { MAIL_SCOPES, SCOPES } from '../src/core/scopes.js';

export { SCOPES };

/** Opens Google's login page and waits for the answer on this computer. Returns a refresh token. */
export async function googleLogin({ clientId, clientSecret, open, say = console.log, fetchToken = fetch }) {
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(24).toString('base64url');
  const server = createServer();
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const redirect = `http://127.0.0.1:${server.address().port}`;

  const answer = new Promise((resolve, reject) => {
    server.on('request', (request, response) => {
      const query = new URL(request.url, redirect).searchParams;
      if (!query.has('code') && !query.has('error')) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
      response.end('You can close this page and go back to the terminal.');
      if (query.get('state') !== state) reject(new Error('The answer from the browser did not match this login. Please try again.'));
      else if (query.has('error')) reject(new Error(`Google said: ${query.get('error')}`));
      else resolve(query.get('code'));
    });
  });

  try {
    const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), state,
      access_type: 'offline', prompt: 'consent',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })}`;
    say(`\nLog in with the Gmail account you want to connect. If no browser opens, use this address:\n${url}\n`);
    const [code] = await Promise.all([answer, open(url)]);
    const response = await fetchToken('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(`Google refused the login: ${data.error_description ?? data.error}`);
    if (!MAIL_SCOPES.every((scope) => data.scope?.split(' ').includes(scope))) {
      throw new Error('TopicMail needs both permissions, reading and sending mail. Please try again and tick both. Marking mail as read and reading contacts are optional.');
    }
    if (!data.refresh_token) throw new Error('Google did not return a lasting login. Please try again.');
    return data.refresh_token;
  } finally {
    server.close();
  }
}
