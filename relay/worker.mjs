const tokenPattern = /^[a-f0-9]{64}$/;
const webhookPattern = /^https:\/\/discord\.com\/api\/(?:v[0-9]+\/)?webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/;
const webhookBlockStatuses = new Set([401, 403, 404]);
// Discord codes for an unknown channel/webhook, missing access/permissions, or an invalid webhook token.
const webhookBlockCodes = new Set([10003, 10015, 50001, 50013, 50027]);
const tokenEncoder = new TextEncoder();

/** @typedef {SubtleCrypto & { timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean }} WorkersSubtleCrypto */
const workerCrypto = /** @type {WorkersSubtleCrypto} */ (crypto.subtle);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/' || url.search) return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });

    const token = env.DISCORD_RELAY_TOKEN;
    const webhook = env.DISCORD_WEBHOOK_URL;
    if (!tokenPattern.test(token) || !webhookPattern.test(webhook)) return new Response(null, { status: 503 });

    const authorization = request.headers.get('Authorization') || '';
    const supplied = authorization.slice('Bearer '.length);
    if (!authorization.startsWith('Bearer ') || !tokenPattern.test(supplied) ||
        !workerCrypto.timingSafeEqual(tokenEncoder.encode(supplied), tokenEncoder.encode(token))) {
      return new Response(null, { status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } });
    }

    const input = await request.json().catch(() => null);
    if (typeof input?.content !== 'string' || !input.content.trim() || input.content.length > 2000) {
      return new Response(null, { status: 400 });
    }
    const requestedMentions = input.allowed_mentions;
    if (requestedMentions !== undefined &&
        (!requestedMentions || typeof requestedMentions !== 'object' || Array.isArray(requestedMentions))) {
      return new Response(null, { status: 400 });
    }
    const users = requestedMentions?.users;
    if (users !== undefined && (!Array.isArray(users) || users.length > 1)) {
      return new Response(null, { status: 400 });
    }
    const mentions = { parse: [] };
    if (users?.length) {
      const [userId] = users;
      if (typeof userId !== 'string' || !/^[1-9]\d{0,19}$/.test(userId) ||
          (userId.length === 20 && userId > '18446744073709551615')) {
        return new Response(null, { status: 400 });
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
      return new Response(null, { status: 502 });
    }

    const headers = rateLimitHeaders(discord.headers);
    if (discord.status === 429) return rateLimitedResponse(discord, headers);
    if (discord.status !== 200) {
      let status = discord.status;
      if (webhookBlockStatuses.has(status)) {
        const failure = await discord.json().catch(() => null);
        // GAS persists these failures, so require a Discord code specific to the destination.
        if (!webhookBlockCodes.has(failure?.code)) status = 502;
      }
      return new Response(null, { status, headers });
    }

    const receipt = await discord.json().catch(() => null);
    if (typeof receipt?.id !== 'string' || !/^\d+$/.test(receipt.id)) return new Response(null, { status: 502 });
    return Response.json({ id: receipt.id }, { headers });
  },
};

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

async function rateLimitedResponse(discord, headers) {
  const response = await discord.text().catch(() => '');
  try {
    const body = JSON.parse(response);
    const retry = {};
    if (Number.isFinite(body?.retry_after) && body.retry_after >= 0) retry.retry_after = body.retry_after;
    if (body?.global === true) retry.global = true;
    return Response.json(retry, { status: 429, headers });
  } catch (_) {
    // Preserve the response format for GAS diagnostics without copying the body.
    const trimmed = response.trim();
    const body = trimmed.startsWith('<') ? '<p>Rate limited</p>' : trimmed ? 'Rate limited' : null;
    return new Response(body, { status: 429, headers });
  }
}
