const tokenPattern = /^[a-f0-9]{64}$/;
const webhookPattern = /^https:\/\/discord\.com\/api\/(?:v[0-9]+\/)?webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/;
const webhookBlockStatuses = new Set([401, 403, 404]);
// Discord codes for an unknown channel/webhook, missing access/permissions, or an invalid webhook token.
const webhookBlockCodes = new Set([10003, 10015, 50001, 50013, 50027]);
const tokenEncoder = new TextEncoder();
const relayErrorHeader = 'X-Gmail-Notifier-Relay-Error';
const discordCodeHeader = 'X-Gmail-Notifier-Discord-Code';
const cloudflareCodeHeader = 'X-Gmail-Notifier-Cloudflare-Code';
const loggedMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE']);

/** @typedef {{status_code?: number, retry_after_seconds?: number, scope?: string, discord_code?: string, cloudflare_code?: string}} UpstreamResult */
/** @typedef {{reason?: string, upstream: UpstreamResult}} RelayResult */

/** @typedef {SubtleCrypto & { timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean }} WorkersSubtleCrypto */
const workerCrypto = /** @type {WorkersSubtleCrypto} */ (crypto.subtle);

export default {
  async fetch(request, env, ctx) {
    const started = performance.now();
    const url = new URL(request.url);
    const matchesRoute = url.pathname === '/' && !url.search;
    /** @type {RelayResult} */
    const result = { upstream: {} };
    let response;
    try {
      response = await relayRequest(request, env, matchesRoute, result);
    } catch (_) {
      response = relayError(result, 500, 'internal_error');
    }
    if (result.reason) response.headers.set(relayErrorHeader, result.reason);
    if (result.upstream.discord_code) response.headers.set(discordCodeHeader, result.upstream.discord_code);
    if (result.upstream.cloudflare_code) response.headers.set(cloudflareCodeHeader, result.upstream.cloudflare_code);
    if (env.DD_API_KEY) {
      const duration = Math.round((performance.now() - started) * 1e6);
      ctx.waitUntil(sendDatadogLog(request, response, matchesRoute, result, duration, env));
    }
    return response;
  },
};

/** @param {RelayResult} result */
async function relayRequest(request, env, matchesRoute, result) {
  const { upstream } = result;
  if (!matchesRoute) return relayError(result, 404, 'route');
  if (request.method !== 'POST') return relayError(result, 405, 'method', new Headers({ Allow: 'POST' }));

  const token = env.DISCORD_RELAY_TOKEN;
  const webhook = env.DISCORD_WEBHOOK_URL;
  if (!tokenPattern.test(token) || !webhookPattern.test(webhook)) return relayError(result, 503, 'config');

  const authorization = request.headers.get('Authorization') || '';
  const supplied = authorization.slice('Bearer '.length);
  if (!authorization.startsWith('Bearer ') || !tokenPattern.test(supplied) ||
      !workerCrypto.timingSafeEqual(tokenEncoder.encode(supplied), tokenEncoder.encode(token))) {
    return relayError(result, 401, 'auth', new Headers({ [relayErrorHeader]: 'auth' }));
  }

  const input = await request.json().catch(() => null);
  if (typeof input?.content !== 'string' || !input.content.trim() || input.content.length > 2000) {
    return relayError(result, 400, 'payload');
  }
  const requestedMentions = input.allowed_mentions;
  if (requestedMentions !== undefined &&
      (!requestedMentions || typeof requestedMentions !== 'object' || Array.isArray(requestedMentions))) {
    return relayError(result, 400, 'payload');
  }
  const users = requestedMentions?.users;
  if (users !== undefined && (!Array.isArray(users) || users.length > 1)) {
    return relayError(result, 400, 'payload');
  }
  /** @type {{parse: string[], users?: string[]}} */
  const mentions = { parse: [] };
  if (users?.length) {
    const [userId] = users;
    if (typeof userId !== 'string' || !/^[1-9]\d{0,19}$/.test(userId) ||
        (userId.length === 20 && userId > '18446744073709551615')) {
      return relayError(result, 400, 'payload');
    }
    mentions.users = users;
  }

  let discord;
  try {
    discord = await fetch(`${webhook}?wait=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: input.content, allowed_mentions: mentions, flags: 4 }),
      redirect: 'manual',
    });
  } catch (_) {
    return relayError(result, 502, 'upstream_transport');
  }

  upstream.status_code = discord.status;
  const headers = rateLimitHeaders(discord.headers);
  if (discord.status === 429) return rateLimitedResponse(discord, headers, result);
  if (discord.status !== 200) {
    const failure = await discord.json().catch(() => null);
    captureUpstreamCodes(upstream, discord.headers, failure);
    let status = discord.status;
    if (webhookBlockStatuses.has(status)) {
      // GAS persists these failures, so require a Discord code specific to the destination.
      if (!webhookBlockCodes.has(failure?.code)) status = 502;
    }
    return relayError(result, status, status === discord.status ? 'upstream_http' : 'upstream_rejection', headers);
  }

  const receipt = await discord.json().catch(() => null);
  if (typeof receipt?.id !== 'string' || !/^\d+$/.test(receipt.id)) {
    captureUpstreamCodes(upstream, discord.headers, receipt);
    return relayError(result, 502, 'upstream_receipt', headers);
  }
  return Response.json({ id: receipt.id }, { headers });
}

async function sendDatadogLog(request, response, matchesRoute, result, duration, env) {
  let signal;
  let rayId;
  let code;
  let httpStatus;
  try {
    const header = request.headers.get('cf-ray');
    rayId = /^[a-f0-9]{16}(?:-[A-Z]{3})?$/i.test(header) ? header : undefined;
    const log = datadogLog(request, response, matchesRoute, result, duration, env, rayId);
    signal = AbortSignal.timeout(5000);
    const intake = await fetch('https://http-intake.logs.datadoghq.com/api/v2/logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'DD-API-KEY': env.DD_API_KEY },
      body: JSON.stringify([log]),
      redirect: 'manual',
      signal,
    });
    if (intake.ok) return;
    code = 'DATADOG_HTTP_ERROR';
    httpStatus = intake.status;
  } catch (_) {
    code = signal?.aborted ? 'DATADOG_TIMEOUT' : signal ? 'DATADOG_TRANSPORT_ERROR' : 'DATADOG_LOG_ERROR';
  }
  console.warn({
    event: 'datadog_log_delivery',
    code,
    ...(httpStatus !== undefined && { http_status_code: httpStatus }),
    ...(rayId && { ray_id: rayId }),
  });
}

function datadogLog(request, response, matchesRoute, result, duration, env, rayId) {
  const environment = env.DD_ENV === 'prod' ? 'prod' : 'test';
  const version = /^[a-f0-9]{7,40}$/.test(env.APP_VERSION) ? env.APP_VERSION : undefined;
  const tags = [`env:${environment}`, 'tenant:home', 'team:home'];
  if (version) tags.push(`version:${version}`);

  const method = loggedMethods.has(request.method) ? request.method : 'OTHER';
  const path = matchesRoute ? '/' : 'unmatched';
  const { status } = response;
  const { reason, upstream } = result;
  const outcome = reason || 'posted';
  const severity = !reason ? 'info' : status >= 400 && status < 500 ? 'warn' : 'error';
  const rawColo = request.cf?.colo;
  const colo = /^[A-Z]{3}$/.test(rawColo) ? rawColo : undefined;

  return {
    ddsource: 'cloudflare-workers',
    service: 'gmail-notifier-relay',
    ddtags: tags.join(','),
    version,
    status: severity,
    message: `${method} ${path} ${status} ${outcome}`,
    duration,
    http: { method, status_code: status, url_details: { path } },
    cloudflare: rayId || colo ? { ray_id: rayId, colo } : undefined,
    error: reason ? { kind: reason } : undefined,
    relay: { outcome, upstream: upstreamLog(response, upstream) },
  };
}

/** @param {UpstreamResult} upstream */
function upstreamLog(response, upstream) {
  if (upstream.status_code === undefined) return undefined;
  const { headers, status } = response;
  const remaining = numericHeader(headers, 'x-ratelimit-remaining');
  const retryAfter = status === 429 ? numericHeader(headers, 'retry-after') ?? upstream.retry_after_seconds : undefined;
  const resetAfter = status === 200 && remaining === 0 ? numericHeader(headers, 'x-ratelimit-reset-after') : undefined;
  const isGlobal = headers.get('x-ratelimit-global') === 'true' || upstream.scope === 'global';
  return {
    status_code: upstream.status_code,
    discord_code: upstream.discord_code,
    cloudflare_code: upstream.cloudflare_code,
    remaining,
    retry_after_seconds: retryAfter,
    reset_after_seconds: resetAfter,
    scope: status === 429 ? (isGlobal ? 'global' : headers.get('x-ratelimit-scope') ?? undefined) : undefined,
  };
}

function numericHeader(headers, name) {
  const value = headers.get(name);
  const number = Number(value);
  return value !== null && Number.isFinite(number) ? number : undefined;
}

/** @param {RelayResult} result */
function relayError(result, status, reason, headers = new Headers()) {
  result.reason = reason;
  return new Response(null, { status, headers });
}

/** @param {UpstreamResult} upstream */
function captureUpstreamCodes(upstream, upstreamHeaders, body) {
  const cloudflareCode = upstreamHeaders.get('cf-error-type');
  if (upstreamHeaders.has('cf-error-origin') && /^(?:1\d{3}|[45]\d{2})$/.test(cloudflareCode)) {
    upstream.cloudflare_code = cloudflareCode;
  } else if (Number.isSafeInteger(body?.code) && body.code >= 0 && body.code <= 999999) {
    upstream.discord_code = String(body.code);
  }
}

function rateLimitHeaders(upstream) {
  const headers = new Headers();
  for (const name of ['retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset-after']) {
    const value = upstream.get(name);
    if (/^\d+(?:\.\d+)?$/.test(value)) headers.set(name, value);
  }
  const scope = upstream.get('x-ratelimit-scope');
  if (['user', 'shared', 'global'].includes(scope)) headers.set('x-ratelimit-scope', scope);
  if (upstream.get('x-ratelimit-global') === 'true') headers.set('x-ratelimit-global', 'true');
  return headers;
}

/** @param {RelayResult} result */
async function rateLimitedResponse(discord, headers, result) {
  result.reason = 'upstream_rate_limit';
  const { upstream } = result;
  const response = await discord.text().catch(() => '');
  try {
    const body = JSON.parse(response);
    captureUpstreamCodes(upstream, discord.headers, body);
    const retry = {};
    if (Number.isFinite(body?.retry_after) && body.retry_after >= 0) {
      retry.retry_after = body.retry_after;
      upstream.retry_after_seconds = body.retry_after;
    }
    if (body?.global === true) {
      retry.global = true;
      upstream.scope = 'global';
    }
    return Response.json(retry, { status: 429, headers });
  } catch (_) {
    // Preserve the response format for GAS diagnostics without copying the body.
    captureUpstreamCodes(upstream, discord.headers, null);
    const trimmed = response.trim();
    const body = trimmed.startsWith('<') ? '<p>Rate limited</p>' : trimmed ? 'Rate limited' : null;
    return new Response(body, { status: 429, headers });
  }
}
