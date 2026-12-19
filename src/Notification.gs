const FORWARDING_NOTICE_PROPERTY_ = 'NTFY_FORWARDING_NOTICE';
const NOTICE_REPEAT_MS_ = 60 * 60 * 1000;
const NOTICE_RETRY_MS_ = 15 * 60 * 1000;
const NOTICE_TIMEOUT_SECONDS_ = 5;
const NTFY_PUBLIC_TITLE_ = '通知の確認';
const NTFY_PUBLIC_MESSAGE_ = '通知が一部届いていない可能性があります。通常の確認先で状況を確認してください。';
const FALLBACK_DIAGNOSTICS_LIMIT_BYTES_ = 4096;
const FALLBACK_EMAIL_SUBJECT_MARKER_ = '[GMAILNOTIFIERALERT]';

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
  if (!url || (!values.DISCORD_RELAY_URL?.trim() && !values.DISCORD_RELAY_TOKEN?.trim())) return;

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

    const now = Date.now();
    if (failures.length) {
      const environmentKey = (values.NTFY_ENVIRONMENT || 'test').trim();
      const environments = { test: '試験', main: 'メイン', general: '汎用' };
      const environment = Object.prototype.hasOwnProperty.call(environments, environmentKey)
        ? environments[environmentKey] : '環境設定不明';
      state.message = fallbackEmailDiagnostics_(failures, environment, now);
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
    const activeKinds = state.activeKinds || [];
    if (noticeIsCoolingDown_(state, activeKinds, now)) {
      if (failures.length) properties.setProperty(FORWARDING_NOTICE_PROPERTY_, JSON.stringify(state));
      return;
    }

    // Reserve the retry interval until delivery has been confirmed.
    state.nextAttemptAt = now + NOTICE_RETRY_MS_;
    state.deliveryPending = true;
    properties.setProperty(FORWARDING_NOTICE_PROPERTY_, JSON.stringify(state));
    const ntfy = validNtfyTopicUrl_(url) ? postPublicNtfyNotice_(url) : {
      code: 'NTFY_INVALID_CONFIG', httpStatus: null,
    };
    const sent = ntfy.code === 'NTFY_SENT';
    completeNoticeAttempt_(state, activeKinds, sent);
    logNotice_(ntfy.code, ntfy.httpStatus);
    if (sent) {
      delete state.fallbackEmail;
    } else {
      sendFallbackEmail_(properties, values.FALLBACK_EMAIL_TO, state, activeKinds, ntfy);
    }
    properties.setProperty(FORWARDING_NOTICE_PROPERTY_, JSON.stringify(state));
  } catch (_) {
    logNotice_('NTFY_NOTICE_STATE_FAILED');
  }
}

function validNtfyTopicUrl_(url) {
  return /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?\/[a-z0-9_-]{1,64}$/i.test(url);
}

function postPublicNtfyNotice_(url) {
  try {
    // ntfy decodes RFC 2047-encoded titles, keeping the request header ASCII.
    const title = Utilities.base64Encode(NTFY_PUBLIC_TITLE_, Utilities.Charset.UTF_8);
    const httpStatus = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'text/plain; charset=utf-8', payload: NTFY_PUBLIC_MESSAGE_,
      headers: { Title: `=?UTF-8?B?${title}?=` },
      followRedirects: false, muteHttpExceptions: true, timeoutSeconds: NOTICE_TIMEOUT_SECONDS_,
    }).getResponseCode();
    return { code: httpStatus >= 200 && httpStatus < 300 ? 'NTFY_SENT' : 'NTFY_POST_FAILED', httpStatus };
  } catch (_) {
    return { code: 'NTFY_POST_FAILED', httpStatus: null };
  }
}

function sendFallbackEmail_(properties, configuredAddress, state, activeKinds, ntfy) {
  if (!configuredAddress?.trim()) return;
  const to = normalizeAddress_(configuredAddress);
  if (!to) {
    console.info(JSON.stringify({ event: 'fallback_email', code: 'FALLBACK_EMAIL_INVALID_CONFIG' }));
    return;
  }
  const now = Date.now();
  const delivery = state.fallbackEmail || {};
  if (noticeIsCoolingDown_(delivery, activeKinds, now)) return;

  delivery.nextAttemptAt = now + NOTICE_RETRY_MS_;
  delivery.deliveryPending = true;
  state.fallbackEmail = delivery;
  properties.setProperty(FORWARDING_NOTICE_PROPERTY_, JSON.stringify(state));
  const ntfyStatus = ntfy.httpStatus === null ? '' : ` | HTTP ${ntfy.httpStatus}`;
  let sent = false;
  try {
    MailApp.sendEmail({
      to,
      subject: `${FALLBACK_EMAIL_SUBJECT_MARKER_} Discord 転送障害`,
      body: `ntfy エラーコード ${ntfy.code}${ntfyStatus}\n\n${state.message}`,
    });
    sent = true;
  } catch (_) {
    // Preserve the original forwarding result and omit raw errors from logs.
  }
  completeNoticeAttempt_(delivery, activeKinds, sent);
  console.info(JSON.stringify({
    event: 'fallback_email', code: sent ? 'FALLBACK_EMAIL_SENT' : 'FALLBACK_EMAIL_FAILED',
  }));
}

function noticeIsCoolingDown_(delivery, activeKinds, now) {
  return delivery.nextAttemptAt > now && (delivery.deliveryPending ||
    activeKinds.every(kind => delivery.notifiedKinds?.includes(kind)));
}

function completeNoticeAttempt_(delivery, activeKinds, sent) {
  delivery.nextAttemptAt = Date.now() + (sent ? NOTICE_REPEAT_MS_ : NOTICE_RETRY_MS_);
  delivery.deliveryPending = !sent;
  if (sent) delivery.notifiedKinds = Array.from(new Set([...(delivery.notifiedKinds || []), ...activeKinds]));
}

function readNoticeState_(properties, value) {
  if (!value) return {};
  try {
    const state = JSON.parse(value);
    if (validNoticeDelivery_(state) &&
        (state.fallbackEmail === undefined || validNoticeDelivery_(state.fallbackEmail)) &&
        (state.activeKinds === undefined || (Array.isArray(state.activeKinds) &&
          state.activeKinds.every(kind => typeof kind === 'string'))) &&
        (state.message === undefined || typeof state.message === 'string') &&
        (state.waitStatus === undefined || ['webhook_blocked', 'rate_limit_wait'].includes(state.waitStatus))) {
      return state;
    }
  } catch (_) {
    // A malformed saved value should not prevent a new alert.
  }
  logNotice_('NTFY_NOTICE_STATE_INVALID');
  properties.deleteProperty(FORWARDING_NOTICE_PROPERTY_);
  return {};
}

function validNoticeDelivery_(delivery) {
  return delivery && typeof delivery === 'object' && !Array.isArray(delivery) &&
    (delivery.notifiedKinds === undefined || (Array.isArray(delivery.notifiedKinds) &&
      delivery.notifiedKinds.every(kind => typeof kind === 'string'))) &&
    (delivery.deliveryPending === undefined || typeof delivery.deliveryPending === 'boolean') &&
    (delivery.nextAttemptAt === undefined || Number.isSafeInteger(delivery.nextAttemptAt));
}

function logNotice_(code, httpStatus = null) {
  console.info(JSON.stringify({ event: 'ntfy_notice', code, httpStatus }));
}

function fallbackEmailDiagnostics_(failures, environment, now) {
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
    if (bytes > FALLBACK_DIAGNOSTICS_LIMIT_BYTES_) {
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
