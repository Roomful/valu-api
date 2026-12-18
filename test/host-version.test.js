import { test } from 'node:test';
import assert from 'node:assert/strict';

import { explainRefusal, isOlderVersion, plainVersion } from '../src/hostVersion.js';
import { ServiceClient } from '../src/services/ServiceClient.js';
import { Transport } from '../src/transport/Transport.js';
import { VERSION } from '../src/version.js';

const SENTENCE = 'This site runs valu-api 2.10.0 and the app 2.13.0: the site probably does not know this call or these params yet.';
const KEY = 'CMS.file-search';
const FN = { key: KEY, channel: 'roomful' };
const refusal = (error) => ({ error: { status: true, ...error } });

test('plainVersion keeps a plain version, with or without a pre-release tag', () => {
  assert.equal(plainVersion('2.10.0'), '2.10.0');
  assert.equal(plainVersion('2.14.0-beta.1'), '2.14.0-beta.1');
});

test('plainVersion says null for anything that is not a plain version', () => {
  for (const value of ['v2.10.0', 2, 'test', '', null, undefined, '2.10', {}]) {
    assert.equal(plainVersion(value), null, String(value));
  }
});

test('isOlderVersion compares major.minor.patch as numbers', () => {
  assert.equal(isOlderVersion('2.10.0', '2.13.0'), true);
  assert.equal(isOlderVersion('2.9.9', '2.10.0'), true);
  assert.equal(isOlderVersion('1.99.99', '2.0.0'), true);
  assert.equal(isOlderVersion('2.13.0', '2.13.0'), false);
  assert.equal(isOlderVersion('3.0.0', '2.13.0'), false);
  assert.equal(isOlderVersion('2.13.1', '2.13.0'), false);
});

test('isOlderVersion ignores a pre-release tag', () => {
  assert.equal(isOlderVersion('2.14.0-beta.1', '2.14.0'), false);
  assert.equal(isOlderVersion('2.14.0', '2.14.0-beta.1'), false);
});

test('an unknown function from an older site is explained; code and message stay', () => {
  const ack = refusal({ code: 404, message: 'unknown_function' });
  const explained = explainRefusal(ack, FN, '2.10.0', '2.13.0');
  assert.deepEqual(explained, refusal({
    code: 404, message: 'unknown_function', description: SENTENCE, hostVersion: '2.10.0', clientVersion: '2.13.0',
  }));
});

test('not_available from an older site is explained', () => {
  const explained = explainRefusal(refusal({ code: 501, message: 'not_available' }), FN, '2.10.0', '2.13.0');
  assert.equal(explained.error.description, SENTENCE);
  assert.equal(explained.error.code, 501);
  assert.equal(explained.error.message, 'not_available');
});

test('the site\'s own param check is explained, and its description is kept after the sentence', () => {
  const ack = refusal({ code: 400, message: `${KEY}: query is required`, description: 'query is required' });
  const explained = explainRefusal(ack, FN, '2.10.0', '2.13.0');
  assert.equal(explained.error.description, `${SENTENCE} query is required`);
  assert.equal(explained.error.message, `${KEY}: query is required`);
});

test('nothing is explained when the site is not older, or a version is unknown', () => {
  const ack = refusal({ code: 404, message: 'unknown_function' });
  assert.equal(explainRefusal(ack, FN, '2.13.0', '2.13.0'), null);
  assert.equal(explainRefusal(ack, FN, '2.14.0', '2.13.0'), null);
  assert.equal(explainRefusal(ack, FN, null, '2.13.0'), null);
  assert.equal(explainRefusal(ack, FN, '2.10.0', null), null);
  assert.equal(explainRefusal(ack, FN, 'v2.10.0', '2.13.0'), null);
  assert.equal(explainRefusal(ack, FN, '2.10.0', 'test'), null);
});

test('nothing is explained for an answer a version gap does not cause', () => {
  for (const ack of [
    refusal({ code: 404, message: 'Not found' }),
    refusal({ code: 400, message: 'bad input' }),
    refusal({ code: 400, message: 'Users.search-users: query is required' }),
    refusal({ code: 403, message: 'forbidden' }),
    { data: {} },
    { error: { status: true } },
    { error: 'x' },
    { error: { status: false, message: 'unknown_function' } },
    null,
  ]) {
    assert.equal(explainRefusal(ack, FN, '2.10.0', '2.13.0'), null, JSON.stringify(ack));
  }
});

test('only a function on the roomful channel is explained: intents, app state and local ones are refused by design', () => {
  for (const channel of ['intent', 'app-state', 'local']) {
    for (const message of ['unknown_function', 'not_available']) {
      assert.equal(explainRefusal(refusal({ code: 501, message }), { key: 'Chats.send-message', channel }, '2.10.0', '2.13.0'), null, `${channel} ${message}`);
    }
    assert.equal(explainRefusal(refusal({ code: 400, message: 'Chats.send-message: text is required' }), { key: 'Chats.send-message', channel }, '2.10.0', '2.13.0'), null, channel);
  }
  assert.equal(explainRefusal(refusal({ code: 404, message: 'unknown_function' }), null, '2.10.0', '2.13.0'), null, 'no descriptor');
});

test('the answer it was given is not changed', () => {
  const ack = refusal({ code: 404, message: 'unknown_function' });
  const before = structuredClone(ack);
  explainRefusal(ack, FN, '2.10.0', '2.13.0');
  assert.deepEqual(ack, before);
});

// ---------------------------------------------------------------------------
// ServiceClient: every answer from the transport passes the rule
// ---------------------------------------------------------------------------

const UNKNOWN = refusal({ code: 404, message: 'unknown_function' });

/** A transport whose site names `hostVersion` and answers each call from `answers` (the last one repeats). */
class FakeSite extends Transport {
  constructor(hostVersion, answers) {
    super();
    this.site = hostVersion;
    this.answers = answers;
    this.calls = 0;
  }

  get servesServiceFunctions() { return true; }
  get hostVersion() { return this.site; }

  async callService() {
    const ack = this.answers[Math.min(this.calls, this.answers.length - 1)];
    this.calls += 1;
    return ack;
  }
}

function client(hostVersion, answers) {
  const transport = new FakeSite(hostVersion, answers);
  const warnings = [];
  const services = new ServiceClient({ transport, hooks: { sleep: async () => {}, random: () => 0, warn: (text) => warnings.push(text) } });
  return { transport, warnings, services };
}

test('a refusal from an older site is explained, every time, and warned about once per function', async () => {
  const { transport, warnings, services } = client('1.0.0', [UNKNOWN]);
  const first = await services.call('Users.current', {});
  const second = await services.call('Users.current', {});
  assert.equal(transport.calls, 2, 'an explained refusal is not cached: the second call reaches the site');
  for (const ack of [first, second]) {
    assert.equal(ack.error.code, 404);
    assert.equal(ack.error.message, 'unknown_function');
    assert.equal(ack.error.hostVersion, '1.0.0');
    assert.equal(ack.error.clientVersion, VERSION);
    assert.match(ack.error.description, /^This site runs valu-api 1\.0\.0 and the app /);
  }
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0], first.error.description);

  await services.call('Users.search-users', { filter: 'ada' });
  assert.equal(warnings.length, 2, 'another function warns once more');
});

test('a retried read that ends in a refusal is explained once, on the final answer', async () => {
  const { transport, warnings, services } = client('1.0.0', [refusal({ code: 408, message: 'timeout' }), UNKNOWN]);
  const ack = await services.call('Users.current', {});
  assert.equal(transport.calls, 2);
  assert.equal(ack.error.hostVersion, '1.0.0');
  assert.equal(warnings.length, 1);
});

test('a site that names no version, or a newer one, gets its refusal as it was, with no warning', async () => {
  for (const hostVersion of [null, '99.0.0', VERSION]) {
    const { warnings, services } = client(hostVersion, [UNKNOWN]);
    assert.deepEqual(await services.call('Users.current', {}), UNKNOWN, String(hostVersion));
    assert.deepEqual(warnings, []);
  }
});

test('a transport says null for hostVersion unless it knows the site', () => {
  assert.equal(new Transport().hostVersion, null);
});
