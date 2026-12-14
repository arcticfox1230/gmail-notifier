const FORWARDING_LIMIT_MS_ = 4 * 60 * 1000;
const LISTING_LIMIT_MS_ = 30 * 1000;
const RETRY_UNTIL_PROPERTY_ = 'DISCORD_RETRY_UNTIL_MS';
const EXCLUDED_LABELS_ = ['DRAFT', 'SENT', 'SPAM', 'TRASH'];

class ForwardingFailure_ extends Error {
  constructor(stage, code, httpStatus = null, stop = false, rateLimit = null) {
    super(code);
    this.stage = stage;
    this.code = code;
    this.httpStatus = httpStatus;
    this.stop = stop;
    this.rateLimit = rateLimit;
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

function runPendingMail_(inspectOnly) {
  const event = inspectOnly ? 'format_inspection' : 'forwarding';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) {
    console.info(JSON.stringify({ event, status: 'busy' }));
    return;
  }

  let result;
  try {
    result = forwardLocked_(inspectOnly);
  } catch (error) {
    const failure = error instanceof ForwardingFailure_
      ? error
      : new ForwardingFailure_('setup', 'SETUP_FAILED');
    console.error(JSON.stringify({
      event, stage: failure.stage, code: failure.code,
    }));
    throw new Error(failure.code);
  } finally {
    lock.releaseLock();
  }

  console.info(JSON.stringify({ event, ...result }));
  if (result.failed) {
    throw new Error(inspectOnly ? 'FORMAT_INSPECTION_INCOMPLETE' : 'FORWARDING_INCOMPLETE');
  }
}

function forwardLocked_(inspectOnly) {
  const started = Date.now();
  const deadline = started + FORWARDING_LIMIT_MS_;
  const properties = PropertiesService.getScriptProperties();
  const values = properties.getProperties();
  const config = readConfig_(values);
  const successCount = inspectOnly ? 'prepared' : 'sent';
  if (started < config.startAt) {
    return { status: 'before_start', [successCount]: 0 };
  }
  const retryUntilMs = Number(values[RETRY_UNTIL_PROPERTY_]);
  if (!inspectOnly && retryUntilMs > started) {
    return { status: 'rate_limit_wait', [successCount]: 0, retryUntilMs };
  }

  const labels = resolveLabels_(config);
  const snapshot = collectPendingIds_(labels.pending, Math.min(deadline, Date.now() + LISTING_LIMIT_MS_));
  const result = { [successCount]: 0, skipped: 0, failed: 0, deferred: snapshot.hasMore };
  const failures = new Map();
  for (const id of snapshot.ids) {
    if (Date.now() >= deadline) {
      result.deferred = true;
      break;
    }
    try {
      if (forwardMessage_(id, config, labels, properties, inspectOnly)) {
        result[successCount]++;
      } else {
        result.skipped++;
      }
    } catch (error) {
      result.failed++;
      const { stage, code, httpStatus, stop, rateLimit } = error;
      const key = `${stage}/${code}/${httpStatus}`;
      const failure = failures.get(key) || { stage, code, httpStatus, count: 0 };
      if (rateLimit) {
        failure.rateLimit = rateLimit;
      }
      failure.count++;
      failures.set(key, failure);
      if (stop) {
        result.deferred = true;
        break;
      }
    }
  }
  return { ...result, failures: Array.from(failures.values()) };
}

function readConfig_(values) {
  const webhook = (values.DISCORD_WEBHOOK_URL || '').trim();
  if (!/^https:\/\/discord\.com\/api\/(?:v[0-9]+\/)?webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(webhook)) {
    throw new ForwardingFailure_('configuration', 'INVALID_DISCORD_WEBHOOK_URL');
  }

  const senders = (values.ALLOWED_SENDERS || '').split(',').map(normalizeAddress_);
  if (senders.some(address => !address)) {
    throw new ForwardingFailure_('configuration', 'INVALID_ALLOWED_SENDERS');
  }

  const start = (values.START_AT || '').trim();
  const startAt = Date.parse(start);
  const day = start.slice(0, 10);
  const calendarDate = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-]\d{2}:\d{2})$/.test(start) ||
      !Number.isFinite(startAt) || !Number.isFinite(calendarDate.getTime()) ||
      calendarDate.toISOString().slice(0, 10) !== day) {
    throw new ForwardingFailure_('configuration', 'INVALID_START_AT');
  }

  const pendingLabel = (values.PENDING_LABEL || '').trim();
  const sentLabel = (values.SENT_LABEL || '').trim();
  if (!pendingLabel || !sentLabel || pendingLabel === sentLabel) {
    throw new ForwardingFailure_('configuration', 'INVALID_LABEL_NAMES');
  }
  return { webhook, senders: new Set(senders), startAt, pendingLabel, sentLabel };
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

function collectPendingIds_(pendingLabel, deadline) {
  // ラベルを更新する前に ID を集め、ページの途中で検索結果を移動させない。
  const listBy = { labelIds: [pendingLabel], maxResults: 500, fields: 'messages(id),nextPageToken' };
  const ids = new Set();
  let pageToken;
  try {
    do {
      const page = Gmail.Users.Messages.list('me', pageToken ? { ...listBy, pageToken } : listBy);
      for (const message of page.messages || []) {
        ids.add(message.id);
      }
      pageToken = page.nextPageToken;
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
  const from = extractFromAddress_(message.payload?.headers || []);
  return config.senders.has(from) ? from : null;
}

function forwardMessage_(id, config, labels, properties, inspectOnly) {
  let stage = 'gmail_metadata';
  try {
    const metadata = Gmail.Users.Messages.get('me', id, {
      format: 'metadata', metadataHeaders: ['From'], fields: 'internalDate,labelIds,payload(headers)',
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
    const content = formatDiscordContent_(message, sender, id);
    if (inspectOnly) {
      return true;
    }
    stage = 'discord';
    postDiscord_(config.webhook, content, properties);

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

function postDiscord_(webhook, content, properties) {
  const response = UrlFetchApp.fetch(`${webhook}?wait=true`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ content, allowed_mentions: { parse: [] }, flags: 4 }),
    followRedirects: false,
    muteHttpExceptions: true,
  });
  const status = response.getResponseCode();
  if (status === 429) {
    let rateLimit = null;
    try {
      const headers = response.getHeaders();
      const names = Object.keys(headers);
      const scopeName = names.find(header => header.toLowerCase() === 'x-ratelimit-scope');
      const rawScope = scopeName ? headers[scopeName] : null;
      const scope = ['user', 'global', 'shared'].includes(rawScope) ? rawScope : 'unknown';
      const retryName = names.find(header => header.toLowerCase() === 'retry-after');
      const seconds = Number(retryName ? headers[retryName] : NaN);
      const now = Date.now();
      const deadline = Math.ceil(now + seconds * 1000);
      const retryAfterSeconds = seconds > 0 && Number.isSafeInteger(deadline) ? seconds : null;
      const retryUntilMs = retryAfterSeconds === null ? now + 15 * 60 * 1000 : deadline;
      rateLimit = { scope, retryAfterSeconds, retryUntilMs };
      properties.setProperty(RETRY_UNTIL_PROPERTY_, String(retryUntilMs));
    } catch (_) {
      throw new ForwardingFailure_('discord', 'RATE_LIMIT_STATE_FAILED', status, true, rateLimit);
    }
    throw new ForwardingFailure_('discord', 'RATE_LIMITED', status, true, rateLimit);
  }
  if (status !== 200) {
    throw new ForwardingFailure_('discord', 'POST_NOT_CONFIRMED', status, status !== 400);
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
}
