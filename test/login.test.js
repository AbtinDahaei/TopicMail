import test from 'node:test';
import assert from 'node:assert/strict';
import { googleLogin, SCOPES } from '../scripts/google-login.mjs';

const answers = (scope) => async (url, init) => {
  answers.body = init.body;
  return { ok: true, json: async () => ({ refresh_token: 'refresh', access_token: 'a', scope }) };
};
const visit = (change = (q) => q) => async (url) => {
  const query = new URL(url).searchParams;
  const back = new URL(query.get('redirect_uri'));
  assert.equal(back.hostname, '127.0.0.1');
  back.search = new URLSearchParams(change({ code: 'the-code', state: query.get('state') }));
  await fetch(back);
};

test('logging in returns a lasting login', async () => {
  const token = await googleLogin({ clientId: 'c', clientSecret: 's', open: visit(), fetchToken: answers(SCOPES.join(' ')), say: () => {} });
  assert.equal(token, 'refresh');
  assert.equal(answers.body.get('code'), 'the-code');
  assert.ok(answers.body.get('code_verifier').length >= 43);
});

test('a login without one of the two permissions is refused', async () => {
  await assert.rejects(googleLogin({ clientId: 'c', clientSecret: 's', open: visit(), fetchToken: answers(SCOPES[0]), say: () => {} }), /both permissions/);
});

test('the permissions for marking mail and for contacts can be left out', async () => {
  const token = await googleLogin({ clientId: 'c', clientSecret: 's', open: visit(), fetchToken: answers(SCOPES.slice(0, 2).join(' ')), say: () => {} });
  assert.equal(token, 'refresh');
});

test('an answer from another page is refused', async () => {
  await assert.rejects(googleLogin({ clientId: 'c', clientSecret: 's', open: visit((q) => ({ ...q, state: 'forged' })), fetchToken: answers(SCOPES.join(' ')), say: () => {} }), /did not match/);
});
