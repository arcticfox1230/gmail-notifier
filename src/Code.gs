const FORWARDING_LIMIT_MS_ = 4 * 60 * 1000;
const LISTING_LIMIT_MS_ = 30 * 1000;
const RETRY_UNTIL_PROPERTY_ = 'DISCORD_RETRY_UNTIL_MS';
const RETRY_REASON_PROPERTY_ = 'DISCORD_RETRY_REASON';
const RETRY_FALLBACK_SECONDS_ = 15 * 60;
const WEBHOOK_BLOCK_STATUSES_ = [401, 403, 404];
const EXCLUDED_LABELS_ = ['DRAFT', 'SENT', 'SPAM', 'TRASH'];

class ForwardingFailure_ extends Error {
  constructor(stage, code, httpStatus = null, stop = false, rateLimit = null, relayError = null) {
    super(code);
    this.stage = stage;
    this.code = code;
    this.httpStatus = httpStatus;
    this.stop = stop;
    this.rateLimit = rateLimit;
    this.relayError = relayError;
  }
}

/** GAS エディタと時間主導型トリガーで使う共通の実行入口。 */
function forwardPendingMail() {
  runPendingMail_(false);
}

/** 試験用。転送候補の整形までを確認し、投稿とラベル更新を行わない。 */
function inspectPendingMail() {
  runPendingMail_(true);
}

/** スクリプト プロパティの設定値を公開せず、未設定と形式不正のキーをまとめて確認する。 */
function inspectScriptProperties() {
  let report;
  try {
    const values = PropertiesService.getScriptProperties().getProperties();
    const { issues, route } = parseForwardingConfig_(values);
    if (values.NTFY_TOPIC_URL?.trim() && !validNtfyTopicUrl_(values.NTFY_TOPIC_URL.trim())) {
      issues.push({ key: 'NTFY_TOPIC_URL', status: 'invalid' });
    }
    if (values.NTFY_ENVIRONMENT?.trim() && !['test', 'main', 'general'].includes(values.NTFY_ENVIRONMENT.trim())) {
      issues.push({ key: 'NTFY_ENVIRONMENT', status: 'invalid' });
    }
    if (values.FALLBACK_EMAIL_TO?.trim() && !normalizeAddress_(values.FALLBACK_EMAIL_TO)) {
      issues.push({ key: 'FALLBACK_EMAIL_TO', status: 'invalid' });
    }
    report = {
      event: 'script_properties_inspection',
      status: issues.length ? 'issues_found' : 'ok',
      route,
      missing: issues.filter(issue => issue.status === 'missing').map(issue => issue.key),
      invalid: issues.filter(issue => issue.status === 'invalid').map(issue => issue.key),
    };
  } catch (_) {
    console.error(JSON.stringify({ event: 'script_properties_inspection', status: 'failed' }));
    throw new Error('SCRIPT_PROPERTIES_INSPECTION_FAILED');
  }
  console.info(JSON.stringify(report));
  return report;
}

/** 権限を修正した後、現在の送信経路の停止状態を手動で解除する。 */
function resumeDiscordWebhook() {
  const event = 'discord_webhook_resume';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) {
    console.info(JSON.stringify({ event, status: 'busy' }));
    return;
  }
  try {
    const properties = PropertiesService.getScriptProperties();
    const values = properties.getProperties();
    const key = discordBlockKey_(readConfig_(values).endpoint);
    const httpStatus = Number(values[key]);
    if (!WEBHOOK_BLOCK_STATUSES_.includes(httpStatus)) {
      console.info(JSON.stringify({ event, status: 'not_blocked' }));
      return;
    }
    properties.deleteProperty(key);
    console.info(JSON.stringify({ event, status: 'unblocked', httpStatus }));
  } catch (error) {
    const code = error instanceof ForwardingFailure_ ? error.code : 'WEBHOOK_RESUME_FAILED';
    console.error(JSON.stringify({ event, code }));
    throw new Error(code);
  } finally {
    lock.releaseLock();
  }
}

function runPendingMail_(inspectOnly) {
  const event = inspectOnly ? 'format_inspection' : 'forwarding';
  const started = Date.now();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) {
    console.info(JSON.stringify({ event, status: 'busy', elapsedMs: Date.now() - started }));
    return;
  }

  let properties;
  let values;
  let result;
  try {
    properties = PropertiesService.getScriptProperties();
    values = properties.getProperties();
    result = forwardLocked_(inspectOnly, properties, values);
    if (!inspectOnly) notifyForwardingSafely_(properties, values, result);
  } catch (error) {
    const failure = error instanceof ForwardingFailure_
      ? error
      : new ForwardingFailure_('setup', 'SETUP_FAILED');
    if (!inspectOnly && values) notifyForwardingSafely_(properties, values, { failures: [failure] });
    console.error(JSON.stringify({
      event, stage: failure.stage, code: failure.code, elapsedMs: Date.now() - started,
    }));
    throw new Error(failure.code);
  } finally {
    lock.releaseLock();
  }

  console.info(JSON.stringify({ event, ...result, elapsedMs: Date.now() - started }));
  if (result.rateLimit?.persisted === false) {
    throw new Error('RATE_LIMIT_STATE_FAILED');
  }
  if (result.failed) {
    throw new Error(inspectOnly ? 'FORMAT_INSPECTION_INCOMPLETE' : 'FORWARDING_INCOMPLETE');
  }
}

function forwardLocked_(inspectOnly, properties, values) {
  const started = Date.now();
  const deadline = started + FORWARDING_LIMIT_MS_;
  const config = readConfig_(values);
  const successCount = inspectOnly ? 'prepared' : 'sent';
  if (started < config.startAt) {
    return { status: 'before_start', [successCount]: 0 };
  }
  const discord = inspectOnly ? null : {
    properties, blockKey: discordBlockKey_(config.endpoint), postAttempts: 0, confirmedPosts: 0,
    rateLimit: null,
  };
  if (discord) {
    const httpStatus = Number(values[discord.blockKey]);
    if (WEBHOOK_BLOCK_STATUSES_.includes(httpStatus)) {
      return { status: 'webhook_blocked', sent: 0, postAttempts: 0, confirmedPosts: 0, httpStatus };
    }
    const retryUntilMs = Number(values[RETRY_UNTIL_PROPERTY_]);
    if (retryUntilMs > started && Number.isSafeInteger(retryUntilMs)) {
      const reason = values[RETRY_REASON_PROPERTY_];
      const waitReason = ['http_429', 'bucket_exhausted'].includes(reason) ? reason : 'unrecorded';
      return {
        status: 'rate_limit_wait', sent: 0, postAttempts: 0, confirmedPosts: 0, waitReason,
        retryUntilMs, retryInMs: retryUntilMs - started,
      };
    }
  }

  const labels = resolveLabels_(config);
  const snapshot = collectPendingIds_(labels.pending, config.startAt, Math.min(deadline, Date.now() + LISTING_LIMIT_MS_));
  const result = { [successCount]: 0, skipped: 0, failed: 0, deferred: snapshot.hasMore };
  const failures = new Map();
  for (const id of snapshot.ids) {
    if (Date.now() >= deadline) {
      result.deferred = true;
      result.deferReason = 'execution_deadline';
      break;
    }
    try {
      if (forwardMessage_(id, config, labels, discord)) {
        result[successCount]++;
      } else {
        result.skipped++;
      }
    } catch (error) {
      result.failed++;
      const { stage, code, httpStatus, stop, rateLimit, relayError } = error;
      const key = `${stage}/${code}/${httpStatus}/${JSON.stringify(relayError)}`;
      const failure = failures.get(key) || { stage, code, httpStatus, count: 0 };
      if (rateLimit) {
        failure.rateLimit = rateLimit;
      }
      if (relayError) failure.relayError = relayError;
      failure.count++;
      failures.set(key, failure);
      if (stop) {
        result.deferred = true;
        result.deferReason = code;
        break;
      }
    }
    if (discord?.rateLimit) {
      result.rateLimit = discord.rateLimit;
      result.status = 'discord_bucket_exhausted';
      result.deferred = result.deferred || result.sent + result.skipped + result.failed < snapshot.ids.size;
      break;
    }
  }
  if (discord) {
    result.postAttempts = discord.postAttempts;
    result.confirmedPosts = discord.confirmedPosts;
  }
  return { ...result, failures: Array.from(failures.values()) };
}

function readConfig_(values) {
  const { config, issues } = parseForwardingConfig_(values);
  if (issues.length) {
    throw new ForwardingFailure_('configuration', issues[0].code);
  }
  return config;
}

function parseForwardingConfig_(values) {
  const issues = [];
  const invalidProperty = (key, value, code) => {
    issues.push({ key, status: value ? 'invalid' : 'missing', code });
  };
  const relayUrl = (values.DISCORD_RELAY_URL || '').trim();
  const relayToken = (values.DISCORD_RELAY_TOKEN || '').trim();
  const webhook = (values.DISCORD_WEBHOOK_URL || '').trim();
  const route = relayUrl || relayToken ? 'relay' : webhook ? 'direct' : 'unconfigured';
  if (route === 'relay') {
    if (!/^https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*\.workers\.dev\/?$/.test(relayUrl)) {
      invalidProperty('DISCORD_RELAY_URL', relayUrl, 'INVALID_DISCORD_RELAY_CONFIG');
    }
    if (!/^[a-f0-9]{64}$/.test(relayToken)) {
      invalidProperty('DISCORD_RELAY_TOKEN', relayToken, 'INVALID_DISCORD_RELAY_CONFIG');
    }
  } else if (!/^https:\/\/discord\.com\/api\/(?:v[0-9]+\/)?webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(webhook)) {
    invalidProperty('DISCORD_WEBHOOK_URL', webhook, 'INVALID_DISCORD_WEBHOOK_URL');
  }

  const mentionUserId = (values.DISCORD_MENTION_USER_ID || '').trim();
  if (mentionUserId && (!/^[1-9]\d{0,19}$/.test(mentionUserId) ||
      (mentionUserId.length === 20 && mentionUserId > '18446744073709551615'))) {
    invalidProperty('DISCORD_MENTION_USER_ID', mentionUserId, 'INVALID_DISCORD_MENTION_USER_ID');
  }

  const senders = (values.ALLOWED_SENDERS || '').split(',').map(normalizeAddress_);
  if (senders.some(address => !address)) {
    invalidProperty('ALLOWED_SENDERS', (values.ALLOWED_SENDERS || '').trim(), 'INVALID_ALLOWED_SENDERS');
  }

  const start = (values.START_AT || '').trim();
  const startAt = Date.parse(start);
  const day = start.slice(0, 10);
  const calendarDate = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-]\d{2}:\d{2})$/.test(start) ||
      !Number.isFinite(startAt) || !Number.isFinite(calendarDate.getTime()) ||
      calendarDate.toISOString().slice(0, 10) !== day) {
    invalidProperty('START_AT', start, 'INVALID_START_AT');
  }

  const pendingLabel = (values.PENDING_LABEL || '').trim();
  const sentLabel = (values.SENT_LABEL || '').trim();
  if (!pendingLabel || pendingLabel === sentLabel) {
    invalidProperty('PENDING_LABEL', pendingLabel, 'INVALID_LABEL_NAMES');
  }
  if (!sentLabel || pendingLabel === sentLabel) {
    invalidProperty('SENT_LABEL', sentLabel, 'INVALID_LABEL_NAMES');
  }

  const endpoint = relayUrl ? relayUrl.replace(/\/$/, '') : webhook;
  const config = { endpoint, relayToken, mentionUserId, senders: new Set(senders), startAt, pendingLabel, sentLabel };
  return { config, issues, route };
}

function resolveLabels_(config) {
  let labels;
  try {
    labels = Gmail.Users.Labels.list('me', { fields: 'labels(id,name,type)' }).labels || [];
  } catch (_) {
    throw new ForwardingFailure_('gmail_labels', 'LABEL_LIST_FAILED');
  }
  const find = name => labels.find(label => label.name === name && label.type === 'user');
  const pending = find(config.pendingLabel);
  const sent = find(config.sentLabel);
  if (!pending?.id || !sent?.id) {
    throw new ForwardingFailure_('gmail_labels', 'USER_LABEL_NOT_FOUND');
  }
  return { pending: pending.id, sent: sent.id };
}

function collectPendingIds_(pendingLabel, startAt, deadline) {
  // ラベルを更新する前に ID を集め、ページの途中で検索結果を移動させない。
  const listBy = {
    labelIds: [pendingLabel], maxResults: 500, fields: 'messages(id),nextPageToken,resultSizeEstimate',
  };
  // 秒単位の検索では開始時刻の1秒前を使い、境界は取得後に internalDate で判定する。
  const searchAfter = Math.floor(startAt / 1000) - 1;
  if (searchAfter > 0) listBy.q = `after:${searchAfter}`;
  const ids = new Set();
  let pageToken;
  try {
    do {
      const page = Gmail.Users.Messages.list('me', pageToken ? { ...listBy, pageToken } : listBy);
      for (const message of page?.messages || []) {
        ids.add(message.id);
      }
      pageToken = page?.nextPageToken;
    } while (pageToken && Date.now() < deadline);
  } catch (_) {
    throw new ForwardingFailure_('gmail_list', 'MESSAGE_LIST_FAILED');
  }
  return { ids, hasMore: Boolean(pageToken) };
}

function eligibleSender_(message, config, labels) {
  const labelIds = message.labelIds || [];
  const received = Number(message.internalDate);
  if (!labelIds.includes(labels.pending) || labelIds.includes(labels.sent) ||
      EXCLUDED_LABELS_.some(label => labelIds.includes(label)) ||
      !/^\d+$/.test(message.internalDate || '') || !Number.isSafeInteger(received) ||
      received < config.startAt) {
    return null;
  }
  const headers = message.payload?.headers || [];
  if (headerValues_(headers, 'Subject').some(subject =>
    typeof subject === 'string' && subject.toUpperCase().includes(FALLBACK_EMAIL_SUBJECT_MARKER_))) {
    return null;
  }
  const from = extractFromAddress_(headers);
  return config.senders.has(from) ? from : null;
}

function forwardMessage_(id, config, labels, discord) {
  let stage = 'gmail_metadata';
  try {
    const metadata = Gmail.Users.Messages.get('me', id, {
      format: 'metadata', metadataHeaders: ['From', 'Subject'], fields: 'internalDate,labelIds,payload(headers)',
    });
    if (!eligibleSender_(metadata, config, labels)) {
      return false;
    }

    stage = 'gmail_message';
    const message = Gmail.Users.Messages.get('me', id, {
      format: 'full', fields: 'internalDate,labelIds,payload',
    });
    const sender = eligibleSender_(message, config, labels);
    if (!sender) {
      return false;
    }

    stage = 'message_format';
    if (typeof formatDiscordContent_ !== 'function') {
      throw new ForwardingFailure_(stage, 'FORMATTER_NOT_LOADED');
    }
    const content = formatDiscordContent_(message, sender, id, config.mentionUserId);
    if (!discord) {
      return true;
    }
    stage = 'discord';
    postDiscord_(config, content, discord);

    stage = 'gmail_label_update';
    Gmail.Users.Messages.modify({ addLabelIds: [labels.sent], removeLabelIds: [labels.pending] }, 'me', id);
    return true;
  } catch (error) {
    if (error instanceof ForwardingFailure_) {
      throw error;
    }
    throw new ForwardingFailure_(stage, 'OPERATION_FAILED', null, stage === 'discord');
  }
}

function discordBlockKey_(endpoint) {
  const normalized = endpoint.replace(/\/api\/v[0-9]+\//, '/api/');
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, normalized);
  const key = Array.from(digest, byte => (byte & 0xff).toString(16).padStart(2, '0')).join('');
  return `DISCORD_WEBHOOK_BLOCK_${key}`;
}

function postDiscord_({ endpoint, relayToken, mentionUserId }, content, discord) {
  const allowedMentions = { parse: [] };
  if (mentionUserId) {
    allowedMentions.users = [mentionUserId];
  }
  const request = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ content, allowed_mentions: allowedMentions, flags: 4 }),
    followRedirects: false,
    muteHttpExceptions: true,
  };
  if (relayToken) {
    request.headers = { Authorization: `Bearer ${relayToken}` };
  }
  discord.postAttempts++;
  let response;
  let status;
  try {
    response = UrlFetchApp.fetch(relayToken ? endpoint : `${endpoint}?wait=true`, request);
    status = response.getResponseCode();
  } catch (_) {
    const relayError = relayToken ? { origin: 'GAS→Worker' } : null;
    throw new ForwardingFailure_('discord', 'OPERATION_FAILED', null, true, null, relayError);
  }
  const headers = relayToken && status !== 200 ? discordResponseHeaders_(response) : {};
  const relayError = relayToken && status !== 200 ? relayResponseError_(headers, status) : null;
  if (status === 429) {
    const rateLimit = discordRateLimit_(response, status);
    saveDiscordWait_(discord, rateLimit);
    const code = rateLimit.persisted ? 'RATE_LIMITED' : 'RATE_LIMIT_STATE_FAILED';
    throw new ForwardingFailure_('discord', code, status, true, rateLimit, relayError);
  }
  if (WEBHOOK_BLOCK_STATUSES_.includes(status)) {
    try {
      discord.properties.setProperty(discord.blockKey, String(status));
    } catch (_) {
      throw new ForwardingFailure_('discord', 'WEBHOOK_BLOCK_STATE_FAILED', status, true, null, relayError);
    }
    const relayAuthRejected = relayToken && status === 401 &&
      headers['x-gmail-notifier-relay-error'] === 'auth';
    const code = relayAuthRejected ? 'RELAY_AUTH_REJECTED' : 'WEBHOOK_BLOCKED';
    throw new ForwardingFailure_('discord', code, status, true, null, relayError);
  }
  if (status !== 200) {
    throw new ForwardingFailure_('discord', 'POST_NOT_CONFIRMED', status, status !== 400, null, relayError);
  }
  let receipt;
  try {
    receipt = JSON.parse(response.getContentText());
  } catch (_) {
    throw new ForwardingFailure_('discord', 'INVALID_POST_RECEIPT', status, true);
  }
  if (typeof receipt?.id !== 'string' || !/^\d+$/.test(receipt.id)) {
    throw new ForwardingFailure_('discord', 'INVALID_POST_RECEIPT', status, true);
  }
  discord.confirmedPosts++;
  const rateLimit = discordRateLimit_(response, status);
  if (rateLimit) {
    saveDiscordWait_(discord, rateLimit);
  }
}

function discordResponseHeaders_(response) {
  try {
    return Object.fromEntries(Object.entries(response.getHeaders()).map(([name, value]) =>
      [name.toLowerCase(), value]));
  } catch (_) {
    return {};
  }
}

function discordRateLimit_(response, status) {
  const headers = discordResponseHeaders_(response);
  const remaining = discordNumber_(headers['x-ratelimit-remaining']);
  if (status === 200 && remaining !== 0) {
    return null;
  }

  const now = Date.now();
  let rateLimit;
  let seconds;
  let retrySource;
  if (status === 429) {
    let body;
    let responseFormat = 'unavailable';
    try {
      const text = response.getContentText();
      responseFormat = text.trim().startsWith('<') ? 'html' : text.trim() ? 'text' : 'empty';
      body = JSON.parse(text);
      responseFormat = 'json';
    } catch (_) {
      // 応答本文は診断ログへ渡さない。
    }
    const rawScope = headers['x-ratelimit-scope'];
    let scope = ['user', 'global', 'shared'].includes(rawScope) ? rawScope : 'unknown';
    if (headers['x-ratelimit-global'] === 'true' || body?.global === true) {
      scope = 'global';
    }
    rateLimit = {
      reason: 'http_429', scope, responseFormat, remaining: Number.isSafeInteger(remaining) ? remaining : null,
    };
    seconds = discordNumber_(headers['retry-after']);
    retrySource = 'retry_after_header';
    if (!Number.isSafeInteger(Math.ceil(now + seconds * 1000))) {
      seconds = typeof body?.retry_after === 'number' ? discordNumber_(body.retry_after) : NaN;
      retrySource = 'retry_after_body';
    }
  } else {
    rateLimit = { reason: 'bucket_exhausted', remaining: 0 };
    seconds = discordNumber_(headers['x-ratelimit-reset-after']);
    retrySource = 'reset_after_header';
  }

  const retryUntilMs = Math.ceil(now + seconds * 1000);
  if (Number.isSafeInteger(retryUntilMs)) {
    return { ...rateLimit, retrySource, retryAfterSeconds: seconds, retryUntilMs };
  }
  return {
    ...rateLimit, retrySource: 'fallback', retryAfterSeconds: null,
    retryUntilMs: now + RETRY_FALLBACK_SECONDS_ * 1000,
  };
}

function discordNumber_(value) {
  const text = typeof value === 'string' ? value.trim() : String(value);
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
}

function saveDiscordWait_(discord, rateLimit) {
  discord.rateLimit = rateLimit;
  try {
    discord.properties.setProperties({
      [RETRY_UNTIL_PROPERTY_]: String(rateLimit.retryUntilMs),
      [RETRY_REASON_PROPERTY_]: rateLimit.reason,
    });
    rateLimit.persisted = true;
  } catch (_) {
    rateLimit.persisted = false;
  }
}
