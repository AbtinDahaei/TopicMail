import test from 'node:test';
import assert from 'node:assert/strict';
import { home, page, privacy } from '../src/cloudflare/pages.js';

test('the home page shows both avatars, explains TopicMail and links to the privacy policy', () => {
  const { status, html } = home();
  assert.equal(status, 200);
  assert.equal(html.match(/<svg[^>]+role="img"/g)?.length, 2);
  assert.match(html, /<title>TopicMail<\/title>/);
  assert.match(html, /href="\/privacy"/);
  assert.match(html, /topic for every sender/);
});

test('the pages do not point to the source code, which is not public', () => {
  for (const { html } of [home(), privacy()]) assert.doesNotMatch(html, /source|github|run your own/i);
});

test('the home page does not call the bot invite only', () => {
  assert.doesNotMatch(home().html, /invite/i);
});

test('the home page proves to Google that the site is ours', () => {
  assert.match(home().html, /<head>.*<meta name="google-site-verification" content="Vdg9LssjUMRvaCi1gOn7pYVZhVZA7zhAQ-k3LArn-wE">.*<\/head>/s);
});

test('both pages say where to write', () => {
  for (const { html } of [home(), privacy()]) assert.match(html, /href="mailto:abtin\.dahaei@gmail\.com"/);
});

test('the pages load nothing from elsewhere', () => {
  for (const { html } of [home(), privacy(), page(404, 'Not found', '')]) {
    assert.doesNotMatch(html, /<(img|script|link[^>]+stylesheet)|src=|url\(http|@import/);
    assert.match(html, /<meta name="viewport"/);
  }
});

test('the home page names HandyLabs, with a link to their channel', () => {
  assert.match(home().html, /<a class="maker" href="https:\/\/t\.me\/handylabs_official"><svg[^]+<\/svg>Made by HandyLabs<\/a>/);
});
