import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { after, test } from 'node:test';
import worker from '../relay/worker.mjs';

// Node's Web Crypto does not provide the Workers timingSafeEqual extension.
Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual });
after(() => { delete crypto.subtle.timingSafeEqual; });

const env = {
  DISCORD_RELAY_TOKEN: 'a'.repeat(64),
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/0/TEST_PLACEHOLDER',
};
const url = 'https://gmail-notifier-relay-test.example.workers.dev';

function request({ token = env.DISCORD_RELAY_TOKEN, path = '/', payload = { content: '架空の本文' } } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request(url + path, { method: 'POST', headers, body: JSON.stringify(payload) });
}

test('post only to the configured webhook and return the Discord receipt and rate headers', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json(
    { id: '42', content: 'RAW_DISCORD_CONTENT' },
    { headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset-After': '1.5', 'Set-Cookie': 'RAW_COOKIE' } },
  ));
  const response = await worker.fetch(request({ payload: {
    content: '架空の本文', allowed_mentions: { parse: ['everyone', 'roles'], users: ['123'] },
    webhook: 'https://example.test/', flags: 0,
  } }), env);
  assert.equal(upstream.mock.callCount(), 1);
  const [target, options] = upstream.mock.calls[0].arguments;
  assert.equal(target, `${env.DISCORD_WEBHOOK_URL}?wait=true`);
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'manual');
  assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(options.body), {
    content: '架空の本文', allowed_mentions: { parse: [], users: ['123'] }, flags: 4,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: '42' });
  assert.equal(response.headers.get('X-RateLimit-Remaining'), '0');
  assert.equal(response.headers.get('X-RateLimit-Reset-After'), '1.5');
  assert.equal(response.headers.get('Set-Cookie'), null);
});

test('reject missing or incorrect bearer tokens before reading the payload or posting', async t => {
  const upstream = t.mock.method(globalThis, 'fetch');
  for (const token of [null, 'b'.repeat(64)]) {
    const incoming = request({ token });
    const read = t.mock.method(incoming, 'json');
    const response = await worker.fetch(incoming, env);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('X-Gmail-Notifier-Relay-Error'), 'auth');
    assert.equal(read.mock.callCount(), 0);
    assert.equal(await response.text(), '');
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('reject alternate paths, invalid payloads and unexpected webhook destinations before posting', async t => {
  const upstream = t.mock.method(globalThis, 'fetch');
  assert.equal((await worker.fetch(request({ path: '/?webhook=other' }), env)).status, 404);
  assert.equal((await worker.fetch(new Request(url), env)).status, 405);
  assert.equal((await worker.fetch(request({ payload: { content: 'あ'.repeat(2001) } }), env)).status, 400);
  assert.equal((await worker.fetch(request(), { ...env, DISCORD_WEBHOOK_URL: 'https://example.test' })).status, 503);
  assert.equal(upstream.mock.callCount(), 0);
});

test('reject invalid explicit mention settings without posting or dropping the mention silently', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected Discord request'));
  for (const allowedMentions of [null, [], { users: '123' }, { users: null }, { users: [123] },
    { users: [' 123'] }, { users: ['18446744073709551616'] }, { users: ['123', '456'] }]) {
    const response = await worker.fetch(request({ payload: {
      content: '<@123> 架空の本文', allowed_mentions: allowedMentions,
    } }), env);
    assert.equal(response.status, 400);
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('preserve webhook block statuses only for Discord errors about the destination', async t => {
  const responses = [
    Response.json({ code: 50027, message: 'RAW_DISCORD_MESSAGE' }, { status: 401 }),
    Response.json({ code: 50013 }, { status: 403 }),
    Response.json({ code: 10015 }, { status: 404 }),
    new Response('<html>RAW_EDGE_RESPONSE</html>', { status: 403 }),
    Response.json({ code: 40333 }, { status: 403 }),
    new Response(null, { status: 404 }),
  ];
  const upstream = t.mock.method(globalThis, 'fetch', async () => responses.shift());
  for (const status of [401, 403, 404, 502, 502, 502]) {
    const response = await worker.fetch(request(), env);
    assert.equal(response.status, status);
    assert.equal(await response.text(), '');
    assert.equal(response.headers.get('X-Gmail-Notifier-Relay-Error'), null);
  }
  assert.equal(upstream.mock.callCount(), 6);
});

test('preserve a text 429 and Retry-After without forwarding its raw body or extra headers', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('RAW_UPSTREAM_TEXT', {
    status: 429,
    headers: { 'Retry-After': '3492', 'X-RateLimit-Scope': 'UNKNOWN_RAW', 'Set-Cookie': 'RAW_COOKIE' },
  }));
  const response = await worker.fetch(request(), env);
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '3492');
  assert.equal(response.headers.get('X-RateLimit-Scope'), null);
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.equal(await response.text(), 'Rate limited');
});

test('preserve JSON retry_after without a Retry-After header', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    retry_after: 30.25, global: true, message: 'RAW_UPSTREAM_TEXT',
  }, { status: 429, headers: { 'X-RateLimit-Scope': 'global' } }));
  const response = await worker.fetch(request(), env);
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), null);
  assert.equal(response.headers.get('X-RateLimit-Scope'), 'global');
  assert.deepEqual(await response.json(), { retry_after: 30.25, global: true });
});

test('do not confirm a missing receipt or retry when a network error makes delivery uncertain', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'RAW_CONTENT' }));
  const missing = await worker.fetch(request(), env);
  assert.equal(missing.status, 502);
  assert.equal(await missing.text(), '');
  assert.equal(upstream.mock.callCount(), 1);

  upstream.mock.mockImplementation(async () => { throw new Error('RAW_NETWORK_ERROR'); });
  const uncertain = await worker.fetch(request(), env);
  assert.equal(uncertain.status, 502);
  assert.equal(await uncertain.text(), '');
  assert.equal(upstream.mock.callCount(), 2);
});
