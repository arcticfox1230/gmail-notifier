const FORWARDING_NOTICE_PROPERTY_ = 'NTFY_FORWARDING_NOTICE';
const NOTICE_REPEAT_MS_ = 60 * 60 * 1000;
const NOTICE_RETRY_MS_ = 15 * 60 * 1000;
const NOTICE_TIMEOUT_SECONDS_ = 5;
const NOTICE_LIMIT_BYTES_ = 4096;

function relayResponseError_(headers, status) {
  const code = headers['x-gmail-notifier-relay-error'];
  const localStatuses = { route: 404, method: 405, config: 503, auth: 401, payload: 400, internal_error: 500 };
  if (Object.prototype.hasOwnProperty.call(localStatuses, code) && localStatuses[code] === status) {
    return { origin: 'Worker', workerCode: code };
  }
  const upstream = (code === 'upstream_http' && status >= 200 && status !== 200 && status !== 429) ||
    (code === 'upstream_rate_limit' && status === 429) ||
    (['upstream_transport', 'upstream_rejection', 'upstream_receipt'].includes(code) && status === 502);
  if (upstream) {
    const discordCode = headers['x-gmail-notifier-discord-code'];
    const cloudflareCode = headers['x-gmail-notifier-cloudflare-code'];
    const details = { origin: code === 'upstream_transport' ? 'Worker→Discord' : 'Discord 側', workerCode: code };
    if (typeof discordCode === 'string' && /^\d{1,6}$/.test(discordCode)) details.discordCode = discordCode;
    if (typeof cloudflareCode === 'string' && /^(?:1\d{3}|[45]\d{2})$/.test(cloudflareCode)) {
      details.cloudflareCode = cloudflareCode;
    }
    return details;
  }
  const cloudflareCode = headers['cf-error-type'];
  if (headers['cf-error-origin'] && typeof cloudflareCode === 'string' && /^(?:1\d{3}|[45]\d{2})$/.test(cloudflareCode)) {
    return { origin: 'Cloudflare', cloudflareCode };
  }
  return { origin: '応答元未特定' };
}

function notifyForwardingSafely_(properties, values, result) {
  const url = (values.NTFY_TOPIC_URL || '').trim();
  const token = (values.NTFY_ACCESS_TOKEN || '').trim();
  if ((!url && !token) || (!values.DISCORD_RELAY_URL?.trim() && !values.DISCORD_RELAY_TOKEN?.trim())) return;

  try {
    const failures = (result.failures || []).filter(failure => failure.stage !== 'gmail_label_update');
    const waiting = ['webhook_blocked', 'rate_limit_wait'].includes(result.status);
    if (!failures.length && !waiting && result.deferred === false) {
      if (values[FORWARDING_NOTICE_PROPERTY_]) properties.deleteProperty(FORWARDING_NOTICE_PROPERTY_);
      return;
    }
    const state = readNoticeState_(properties, values[FORWARDING_NOTICE_PROPERTY_]);
    const sameWait = waiting && state.waitStatus === result.status &&
      (result.status !== 'rate_limit_wait' || result.waitReason === 'http_429');
    if (!failures.length && (!sameWait || !state.message)) return;

    const environment = (values.NTFY_ENVIRONMENT || 'test').trim();
    const environments = { test: '試験', main: 'メイン', general: '汎用' };
    if (!/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?\/[a-z0-9_-]{1,64}$/i.test(url) ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(token) || !Object.prototype.hasOwnProperty.call(environments, environment)) {
      logNotice_('NTFY_INVALID_CONFIG');
      return;
    }

    const now = Date.now();
    if (failures.length) {
      state.message = forwardingNoticeMessage_(failures, environments[environment], now);
      state.activeKinds = Array.from(new Set(failures.map(failure =>
        [failure.stage, failure.code, failure.httpStatus, failure.relayError?.workerCode, failure.relayError?.origin].join('/'))));
      if (failures.some(failure => failure.httpStatus === 429 && failure.rateLimit?.persisted)) {
        state.waitStatus = 'rate_limit_wait';
      } else if (failures.some(failure => requiresWebhookResume_(failure.code))) {
        state.waitStatus = 'webhook_blocked';
      } else {
        delete state.waitStatus;
      }
    }
    const notifiedKinds = new Set(state.notifiedKinds || []);
    const newKind = (state.activeKinds || []).some(kind => !notifiedKinds.has(kind));
    if (state.nextAttemptAt > now && (state.deliveryPending || !newKind)) {
      if (failures.length) properties.setProperty(FORWARDING_NOTICE_PROPERTY_, JSON.stringify(state));
      return;
    }

    // Reserve the retry interval until delivery has been confirmed.
    state.nextAttemptAt = now + NOTICE_RETRY_MS_;
    state.deliveryPending = true;
    properties.setProperty(FORWARDING_NOTICE_PROPERTY_, JSON.stringify(state));
    let status = null;
    try {
      status = UrlFetchApp.fetch(url, {
        method: 'post', contentType: 'text/plain; charset=utf-8', payload: state.message,
        headers: { Authorization: `Bearer ${token}`, Title: 'gmail-notifier' },
        followRedirects: false, muteHttpExceptions: true, timeoutSeconds: NOTICE_TIMEOUT_SECONDS_,
      }).getResponseCode();
    } catch (_) {
      // The original forwarding result is reported by the caller.
    }
    const sent = status >= 200 && status < 300;
    state.nextAttemptAt = Date.now() + (sent ? NOTICE_REPEAT_MS_ : NOTICE_RETRY_MS_);
    state.deliveryPending = !sent;
    if (sent) state.notifiedKinds = Array.from(new Set([...notifiedKinds, ...(state.activeKinds || [])]));
    logNotice_(sent ? 'NTFY_SENT' : 'NTFY_POST_FAILED', status);
    properties.setProperty(FORWARDING_NOTICE_PROPERTY_, JSON.stringify(state));
  } catch (_) {
    logNotice_('NTFY_NOTICE_STATE_FAILED');
  }
}

function readNoticeState_(properties, value) {
  if (!value) return {};
  try {
    const state = JSON.parse(value);
    if (state && typeof state === 'object' && !Array.isArray(state) &&
        [state.activeKinds, state.notifiedKinds].every(kinds =>
          kinds === undefined || (Array.isArray(kinds) && kinds.every(kind => typeof kind === 'string'))) &&
        (state.message === undefined || typeof state.message === 'string') &&
        (state.deliveryPending === undefined || typeof state.deliveryPending === 'boolean') &&
        (state.waitStatus === undefined || ['webhook_blocked', 'rate_limit_wait'].includes(state.waitStatus)) &&
        (state.nextAttemptAt === undefined || Number.isSafeInteger(state.nextAttemptAt))) {
      return state;
    }
  } catch (_) {
    // A malformed saved value should not prevent a new alert.
  }
  logNotice_('NTFY_NOTICE_STATE_INVALID');
  properties.deleteProperty(FORWARDING_NOTICE_PROPERTY_);
  return {};
}

function logNotice_(code, httpStatus = null) {
  console.info(JSON.stringify({ event: 'ntfy_notice', code, httpStatus }));
}

function forwardingNoticeMessage_(failures, environment, now) {
  const lines = [
    'Discord でメール受信が通知されていない可能性があります。',
    'Gmail の受信メールと Discord の投稿を確認してください。',
    `${environment} | ${Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss')} JST`,
  ];
  const overflow = 'ほかのエラーコードは GAS の実行ログを確認してください。';
  const noticeBytes = value => Utilities.newBlob(value).getBytes().length;
  let bytes = noticeBytes(lines.join('\n')) + noticeBytes(`\n${overflow}`);
  const ordered = [...failures].sort((left, right) =>
    Number(noticeStopsForwarding_(right)) - Number(noticeStopsForwarding_(left)));
  for (const failure of ordered) {
    const { stage, code, httpStatus, count, relayError, rateLimit } = failure;
    const workerCode = relayError?.workerCode;
    const origin = relayError?.origin || (stage === 'discord' ? '応答元未特定' : 'GAS');
    const upstreamRejected = workerCode === 'upstream_rejection' ||
      (workerCode === 'upstream_http' && httpStatus >= 400 && httpStatus < 500);
    const failed = stage !== 'discord' || (origin === 'Worker' && workerCode !== 'internal_error') || upstreamRejected;
    const outcome = httpStatus === 429 ? '転送保留' : failed ? '転送失敗' : '投稿結果未確認';
    const details = [
      `${outcome} | 発生箇所 ${origin} | ${count === undefined ? '対象件数不明' : `${count}件`}`,
      `エラーコード GAS ${code}`,
    ];
    if (relayError?.workerCode) details.push(`エラーコード Worker ${relayError.workerCode}`);
    if (relayError?.discordCode) details.push(`エラーコード Discord ${relayError.discordCode}`);
    if (relayError?.cloudflareCode) details.push(`エラーコード Cloudflare ${relayError.cloudflareCode}`);
    if (httpStatus !== null) details.push(`HTTP ステータス ${httpStatus}`);
    if (outcome === '投稿結果未確認') details.push('Discord に投稿済みの可能性もあります。');
    if (rateLimit?.persisted) {
      const retry = Utilities.formatDate(new Date(rateLimit.retryUntilMs), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
      details.push(`再開可能時刻 ${retry} JST`);
    } else if (requiresWebhookResume_(code)) {
      details.push('再開予定 設定を直し、GAS の resumeDiscordWebhook で手動解除するまで停止');
    }
    const detail = details.join('\n');
    bytes += noticeBytes(`\n${detail}`);
    if (bytes > NOTICE_LIMIT_BYTES_) {
      lines.push(overflow);
      break;
    }
    lines.push(detail);
  }
  return lines.join('\n');
}

function noticeStopsForwarding_(failure) {
  return failure.httpStatus === 429 || requiresWebhookResume_(failure.code);
}

function requiresWebhookResume_(code) {
  return code === 'WEBHOOK_BLOCKED' || code === 'RELAY_AUTH_REJECTED';
}
