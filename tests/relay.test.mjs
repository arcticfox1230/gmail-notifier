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
const intake = 'https://http-intake.logs.datadoghq.com/api/v2/logs';
const loggingEnv = { ...env, DD_API_KEY: 'TEST_DD_KEY', APP_VERSION: 'abcdef0' };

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
    new Response('<html>RAW_EDGE_RESPONSE</html>', {
      status: 403, headers: { 'cf-error-type': '1010', 'cf-error-origin': 'edge' },
    }),
    Response.json({ code: 40333 }, { status: 403 }),
    new Response(null, { status: 404 }),
  ];
  const upstream = t.mock.method(globalThis, 'fetch', async () => responses.shift());
  for (const [status, reason, discordCode, cloudflareCode] of [
    [401, 'upstream_http', '50027', null], [403, 'upstream_http', '50013', null],
    [404, 'upstream_http', '10015', null], [502, 'upstream_rejection', null, '1010'],
    [502, 'upstream_rejection', '40333', null], [502, 'upstream_rejection', null, null],
  ]) {
    const response = await worker.fetch(request(), env);
    assert.equal(response.status, status);
    assert.equal(await response.text(), '');
    assert.equal(response.headers.get('X-Gmail-Notifier-Relay-Error'), reason);
    assert.equal(response.headers.get('X-Gmail-Notifier-Discord-Code'), discordCode);
    assert.equal(response.headers.get('X-Gmail-Notifier-Cloudflare-Code'), cloudflareCode);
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
    retry_after: 30.25, global: true, code: 20028, message: 'RAW_UPSTREAM_TEXT',
  }, { status: 429, headers: { 'X-RateLimit-Scope': 'global' } }));
  const response = await worker.fetch(request(), env);
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), null);
  assert.equal(response.headers.get('X-RateLimit-Scope'), 'global');
  assert.equal(response.headers.get('X-Gmail-Notifier-Relay-Error'), 'upstream_rate_limit');
  assert.equal(response.headers.get('X-Gmail-Notifier-Discord-Code'), '20028');
  assert.deepEqual(await response.json(), { retry_after: 30.25, global: true });
});

test('send opt-in request metadata to Datadog in the background without forwarding secrets', async t => {
  const outbound = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }));
  const tasks = [];
  const input = new Request(`${url}/PRIVATE_PATH?token=PRIVATE_QUERY`, {
    method: 'PRIVATE_METHOD',
    headers: {
      Authorization: 'Bearer PRIVATE_RELAY_TOKEN', Cookie: 'PRIVATE_COOKIE', 'User-Agent': 'PRIVATE_UA',
      'cf-connecting-ip': '192.0.2.1', 'cf-ray': 'abcdef0123456789-NRT',
    },
  });
  Object.defineProperty(input, 'cf', { value: { colo: 'NRT', country: 'PRIVATE_COUNTRY' } });
  const response = await worker.fetch(input, loggingEnv, {
    waitUntil: task => tasks.push(task),
  });
  assert.equal(response.status, 404);
  assert.equal(tasks.length, 1);
  await Promise.all(tasks);
  assert.equal(outbound.mock.callCount(), 1);
  const [target, options] = outbound.mock.calls[0].arguments;
  assert.equal(target, intake);
  assert.equal(options.redirect, 'manual');
  assert.equal(options.headers['DD-API-KEY'], 'TEST_DD_KEY');
  const [log] = JSON.parse(options.body);
  const { duration, ...details } = log;
  assert.ok(Number.isInteger(duration) && duration >= 0);
  assert.deepEqual(details, {
    ddsource: 'cloudflare-workers', service: 'gmail-notifier-relay',
    ddtags: 'env:test,tenant:home,team:home,version:abcdef0', version: 'abcdef0',
    status: 'warn', message: 'OTHER unmatched 404 route',
    http: { method: 'OTHER', status_code: 404, url_details: { path: 'unmatched' } },
    cloudflare: { ray_id: 'abcdef0123456789-NRT', colo: 'NRT' },
    error: { kind: 'route' }, relay: { outcome: 'route' },
  });
  assert.doesNotMatch(options.body, /PRIVATE|TEST_DD_KEY|TEST_PLACEHOLDER|192\.0\.2\.1|workers\.dev/);
});

test('send one log per request with its final relay and upstream results', async t => {
  const cases = [
    { outcome: 'posted', status: 200, severity: 'info',
      upstream: () => Response.json({ id: '5827184', content: 'PRIVATE_DISCORD_BODY' },
        { headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset-After': '1.5' } }),
      details: { status_code: 200, remaining: 0, reset_after_seconds: 1.5 } },
    { outcome: 'method', status: 405, severity: 'warn', incoming: () => new Request(url) },
    { outcome: 'auth', status: 401, severity: 'warn', incoming: () => request({ token: null }) },
    { outcome: 'payload', status: 400, severity: 'warn', incoming: () => request({ payload: {} }) },
    { outcome: 'config', status: 503, severity: 'error', vars: { DISCORD_WEBHOOK_URL: '' } },
    { outcome: 'upstream_http', status: 404, severity: 'warn',
      upstream: () => Response.json({ code: 10015, message: 'PRIVATE_DISCORD_ERROR' }, { status: 404 }),
      details: { status_code: 404, discord_code: '10015' } },
    { outcome: 'upstream_http', status: 503, severity: 'error',
      upstream: () => new Response('PRIVATE_DISCORD_ERROR', { status: 503 }),
      details: { status_code: 503 } },
    { outcome: 'upstream_rejection', status: 502, severity: 'error',
      upstream: () => new Response('PRIVATE_EDGE_BODY', {
        status: 403, headers: { 'cf-error-origin': 'edge', 'cf-error-type': '1010' },
      }),
      details: { status_code: 403, cloudflare_code: '1010' } },
    { outcome: 'upstream_transport', status: 502, severity: 'error',
      upstream: () => { throw new Error('PRIVATE_UPSTREAM_EXCEPTION'); } },
    { outcome: 'upstream_receipt', status: 502, severity: 'error',
      upstream: () => Response.json({ content: 'PRIVATE_DISCORD_BODY' }),
      details: { status_code: 200 } },
    { outcome: 'upstream_rate_limit', status: 429, severity: 'warn',
      upstream: () => Response.json({ code: 20028, retry_after: 50, global: true }, {
        status: 429, headers: { 'Retry-After': '10.5', 'X-RateLimit-Scope': 'shared', 'X-RateLimit-Remaining': '0' },
      }),
      details: { status_code: 429, discord_code: '20028', retry_after_seconds: 10.5, scope: 'global', remaining: 0 } },
    { outcome: 'upstream_rate_limit', status: 429, severity: 'warn',
      upstream: () => Response.json({ retry_after: 5.25 }, { status: 429, headers: { 'X-RateLimit-Scope': 'shared' } }),
      details: { status_code: 429, retry_after_seconds: 5.25, scope: 'shared' } },
    { outcome: 'internal_error', status: 500, severity: 'error',
      incoming: subtest => {
        const input = request();
        subtest.mock.method(input, 'json', () => { throw new Error('PRIVATE_INTERNAL_EXCEPTION'); });
        return input;
      } },
  ];
  for (const row of cases) {
    await t.test(`${row.outcome} ${row.status} ${row.details?.status_code ?? ''}`, async subtest => {
      const sent = [];
      const tasks = [];
      const outbound = subtest.mock.method(globalThis, 'fetch', async (target, options) => {
        if (target === intake) {
          sent.push(options.body);
          return new Response(null, { status: 202 });
        }
        assert.equal(target, `${env.DISCORD_WEBHOOK_URL}?wait=true`);
        return row.upstream();
      });
      const response = await worker.fetch(row.incoming?.(subtest) ?? request({ payload: { content: 'PRIVATE_MAIL' } }),
        { ...loggingEnv, ...row.vars }, { waitUntil: task => tasks.push(task) });
      assert.equal(response.status, row.status);
      assert.equal(tasks.length, 1);
      await Promise.all(tasks);
      assert.equal(outbound.mock.callCount(), row.upstream ? 2 : 1);
      assert.equal(sent.length, 1);
      const logs = JSON.parse(sent[0]);
      assert.equal(logs.length, 1);
      assert.equal(logs[0].status, row.severity);
      assert.equal(logs[0].http.status_code, row.status);
      assert.equal(logs[0].relay.outcome, row.outcome);
      assert.equal(logs[0].error?.kind, row.outcome === 'posted' ? undefined : row.outcome);
      assert.deepEqual(logs[0].relay.upstream, row.details);
      assert.doesNotMatch(sent[0], /PRIVATE|5827184|TEST_DD_KEY|TEST_PLACEHOLDER|workers\.dev/);
    });
  }
});

test('skip sending logs when the Datadog secret is absent', async t => {
  const outbound = t.mock.method(globalThis, 'fetch');
  const tasks = [];
  const ctx = { waitUntil: task => tasks.push(task) };
  assert.equal((await worker.fetch(new Request(url), env, ctx)).status, 405);
  assert.equal(tasks.length, 0);
  assert.equal(outbound.mock.callCount(), 0);
});

test('return a relay response before the Datadog request completes', async t => {
  const tasks = [];
  let finishLog;
  const pendingLog = new Promise(resolve => { finishLog = resolve; });
  const outbound = t.mock.method(globalThis, 'fetch', async target => {
    assert.equal(target, intake);
    return pendingLog;
  });
  const response = await worker.fetch(new Request(url), loggingEnv, { waitUntil: task => tasks.push(task) });
  assert.equal(response.status, 405);
  assert.equal(tasks.length, 1);
  assert.equal(outbound.mock.callCount(), 1);
  finishLog(new Response(null, { status: 202 }));
  await Promise.all(tasks);
});

test('keep the successful receipt and rate-limit response when Datadog fails', async t => {
  for (const [code, intakeStatus] of [
    ['DATADOG_HTTP_ERROR', 429], ['DATADOG_HTTP_ERROR', 307],
    ['DATADOG_TRANSPORT_ERROR'], ['DATADOG_TIMEOUT'],
  ]) {
    await t.test(intakeStatus ? `${code} ${intakeStatus}` : code, async subtest => {
      const tasks = [];
      const diagnostics = subtest.mock.method(console, 'warn', () => {});
      const outbound = subtest.mock.method(globalThis, 'fetch', async (target, { signal, redirect }) => {
        if (target === intake) {
          assert.equal(redirect, 'manual');
          if (intakeStatus) {
            return new Response('PRIVATE_INTAKE_BODY', {
              status: intakeStatus, headers: { Location: 'https://unexpected.example.test/path' },
            });
          }
          if (code === 'DATADOG_TIMEOUT') assert.equal(signal.aborted, true);
          throw new Error('PRIVATE_INTAKE_EXCEPTION');
        }
        if (code === 'DATADOG_HTTP_ERROR') return Response.json({ id: '42' });
        return Response.json({ retry_after: 7 }, { status: 429, headers: { 'Retry-After': '7' } });
      });
      if (code === 'DATADOG_TIMEOUT') {
        subtest.mock.method(AbortSignal, 'timeout', ms => {
          assert.equal(ms, 5000);
          return AbortSignal.abort();
        });
      }
      const response = await worker.fetch(request(), { ...loggingEnv, DD_ENV: 'prod' }, {
        waitUntil: task => tasks.push(task),
      });
      if (code === 'DATADOG_HTTP_ERROR') {
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { id: '42' });
      } else {
        assert.equal(response.status, 429);
        assert.equal(response.headers.get('Retry-After'), '7');
        assert.deepEqual(await response.json(), { retry_after: 7 });
      }
      assert.equal(tasks.length, 1);
      await Promise.all(tasks);
      assert.equal(outbound.mock.callCount(), 2);
      assert.equal(diagnostics.mock.callCount(), 1);
      assert.deepEqual(diagnostics.mock.calls[0].arguments[0], {
        event: 'datadog_log_delivery', code, ...(intakeStatus ? { http_status_code: intakeStatus } : {}),
      });
      const [, options] = outbound.mock.calls[1].arguments;
      assert.equal(JSON.parse(options.body)[0].ddtags, 'env:prod,tenant:home,team:home,version:abcdef0');
    });
  }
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
