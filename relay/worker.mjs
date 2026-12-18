import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';

const tokenPattern = /^[a-f0-9]{64}$/;
const webhookPattern = /^https:\/\/discord\.com\/api\/(?:v[0-9]+\/)?webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/;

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
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
      return new Response(null, { status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } });
    }

    const input = await request.json().catch(() => null);
    if (typeof input?.content !== 'string' || !input.content.trim() || input.content.length > 2000) {
      return new Response(null, { status: 400 });
    }
    const mentions = { parse: [] };
    const users = input.allowed_mentions?.users;
    if (Array.isArray(users) && users.length === 1 && typeof users[0] === 'string' &&
        /^[1-9]\d{0,19}$/.test(users[0]) && (users[0].length < 20 || users[0] <= '18446744073709551615')) {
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
    if (discord.status !== 200) return new Response(null, { status: discord.status, headers });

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
