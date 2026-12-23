import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isWalled } from '../../e2e/walls.mjs';

// Each fixture is a browser navigation's answer: what page.title() and the response's cf-mitigated
// header would give the link check. Recorded ones say so in their note.
const fixture = (name) => JSON.parse(readFileSync(new URL(`fixtures/walls/${name}.json`, import.meta.url), 'utf8'));
const answer = (f) => ({
  url: f.url,
  status: f.status,
  title: /<title>([^<]*)<\/title>/.exec(f.body)?.[1] ?? '',
  mitigated: f.headers['cf-mitigated'],
});
const walled = (name) => isWalled(answer(fixture(name)));

test("Medium's recorded Cloudflare block page is walled, on a custom domain and on medium.com", () => {
  assert.equal(walled('medium-block-recorded'), true);
  assert.equal(walled('medium-com-block-recorded'), true);
});

test('a 403 from a Medium host carrying cf-mitigated: challenge is walled', () => {
  assert.equal(walled('medium-challenge-header'), true);
});

test('a "Just a moment..." page from a Medium host is walled', () => {
  assert.equal(walled('medium-just-a-moment'), true);
});

test('the same challenge or block page from a host that is not Medium still fails', () => {
  assert.equal(walled('other-host-challenge'), false);
  assert.equal(walled('other-host-block'), false);
});

test('a plain 403 from Medium with no challenge marker still fails', () => {
  assert.equal(walled('medium-plain-403'), false);
});

test('a 404 from Medium is a dead link, whatever its page', () => {
  assert.equal(walled('medium-404'), false);
});

test("LinkedIn's 999 and 429 stay walled, and only LinkedIn's", () => {
  assert.equal(isWalled({ url: 'https://www.linkedin.com/company/avarok/', status: 999, title: '', mitigated: undefined }), true);
  assert.equal(isWalled({ url: 'https://linkedin.com/in/tpbraun', status: 429, title: '', mitigated: undefined }), true);
  assert.equal(isWalled({ url: 'https://example.org/', status: 999, title: '', mitigated: undefined }), false);
  assert.equal(isWalled({ url: 'https://www.linkedin.com/company/avarok/', status: 403, title: '', mitigated: undefined }), false);
});
