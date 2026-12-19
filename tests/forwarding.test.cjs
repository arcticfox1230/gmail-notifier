const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const scripts = ['Message.gs', 'Notification.gs', 'Code.gs'].map(name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8'));
const allowedSender = 'notice@example.test';
const pending = 'Label_waiting';
const sent = 'Label_done';
const startAt = '2026-12-15T10:00:00+09:00';
const runTime = Date.parse(startAt) + 60_000;
const mockWebhook = ['https://discord.com', 'api', 'webhooks', '0', 'TEST_PLACEHOLDER'].join('/');
const mockRelay = 'https://gmail-notifier-relay-test.example.workers.dev';
const relayToken = 'a'.repeat(64);
const relayProperties = { DISCORD_RELAY_URL: `${mockRelay}/`, DISCORD_RELAY_TOKEN: relayToken };
const mockNtfy = 'https://ntfy.example.test/relay-trial';
const ntfyProperties = { NTFY_TOPIC_URL: mockNtfy };
const fallbackAddress = 'fallback-inbox@example.test';
const fallbackProperties = { ...relayProperties, ...ntfyProperties, FALLBACK_EMAIL_TO: fallbackAddress };

function assertPublicNtfyRequest(request) {
  assert.deepEqual(Object.keys(request.headers), ['Title']);
  const title = request.headers.Title.match(/^=\?UTF-8\?B\?([A-Za-z0-9+/]+={0,2})\?=$/);
  assert.ok(title);
  assert.equal(Buffer.from(title[1], 'base64').toString('utf8'), '通知の確認');
  assert.equal(request.payload, '通知が一部届いていない可能性があります。通常の確認先で状況を確認してください。');
  assert.equal(request.method, 'post');
  assert.equal(request.contentType, 'text/plain; charset=utf-8');
  assert.equal(request.followRedirects, false);
}

function savedNotice(fixture) {
  return JSON.parse(fixture.properties.NTFY_FORWARDING_NOTICE);
}

function textPart(text, mimeType = 'text/plain', extra = {}) {
  return { mimeType, body: { data: Buffer.from(text).toString('base64url') }, ...extra };
}

function mail(text, { labels = [pending], from = allowedSender, when = Date.parse(startAt), subject = '架空の件名' } = {}) {
  return {
    threadId: 'shared-thread', internalDate: String(when), labelIds: labels,
    payload: textPart(text, 'text/plain', {
      headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }],
    }),
  };
}

const replyAttribution = 'On Fri, Dec 18, 2026 at 10:00 AM Sender <sender@example.test> wrote:';
const forwardedHeader = [
  '---------- Forwarded message ---------',
  'From: Sender <sender@example.test>',
  'Date: Fri, Dec 18, 2026 at 10:00 AM',
  'Subject: Original subject',
].join('\n');
const htmlReplyAttribution = replyAttribution.replace('<sender@example.test>', '&lt;sender@example.test&gt;');

function htmlMail(html, plain) {
  const message = mail('');
  message.payload.mimeType = 'multipart/alternative';
  message.payload.parts = plain === undefined ? [] : [textPart(plain)];
  message.payload.parts.push(textPart(html, 'text/html'));
  return message;
}

function htmlGmailQuote(attribution, quote, tail = '') {
  return `<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${attribution}</div>${quote}${tail}</div>`;
}

function formattedBody(format, message) {
  return format(message, allowedSender, 'one').split('\n\n本文:\n')[1];
}

function harness(messages, options = {}) {
  const calls = [];
  const logs = [];
  const properties = {
    DISCORD_WEBHOOK_URL: mockWebhook, ALLOWED_SENDERS: allowedSender,
    PENDING_LABEL: '送信待ち', SENT_LABEL: '送信済み', START_AT: startAt,
    ...options.properties,
  };
  const statuses = [...(options.statuses || [])];
  const responses = [...(options.responses || [])];
  const ntfyStatuses = [...(options.ntfyStatuses || [])];
  const emailOutcomes = [...(options.emailOutcomes || [])];
  let now = runTime;
  const lock = { tryLock: () => !options.busy, releaseLock: () => calls.push({ action: 'release' }) };
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    console: { info: line => logs.push(JSON.parse(line)), error: line => logs.push(JSON.parse(line)) },
    LockService: { getScriptLock: () => lock },
    PropertiesService: { getScriptProperties: () => ({
      getProperties: () => {
        if (options.failPropertyRead) throw new Error('RAW_PROPERTY_READ_FAILURE');
        return { ...properties };
      },
      setProperty: (key, value) => {
        if (options.failBlockSave) throw new Error('RAW_PROPERTY_FAILURE');
        properties[key] = value;
      },
      setProperties: values => {
        if (options.failWaitSave) throw new Error('RAW_PROPERTY_FAILURE');
        Object.assign(properties, values);
      },
      deleteProperty: key => { delete properties[key]; },
    }) },
    Gmail: { Users: {
      Labels: { list: () => ({ labels: [
        { id: pending, name: '送信待ち', type: 'user' }, { id: sent, name: '送信済み', type: 'user' },
      ] }) },
      Messages: {
        list: (_, query) => {
          calls.push({ action: 'list', page: query.pageToken });
          if (options.listMessages) return options.listMessages(query);
          const ids = Object.keys(messages).filter(id => messages[id].labelIds.includes(pending));
          const index = Number(query.pageToken || 0);
          const size = options.pageSize || ids.length || 1;
          return {
            messages: ids.slice(index, index + size).map(id => ({ id })),
            nextPageToken: index + size < ids.length ? String(index + size) : undefined,
          };
        },
        get: (_, id, query) => {
          calls.push({ action: query.format, id, metadataHeaders: query.metadataHeaders });
          return messages[id];
        },
        modify: (request, _, id) => {
          calls.push({ action: 'modify', id });
          if (options.failLabelUpdate) throw new Error('RAW_LABEL_FAILURE');
          const remaining = messages[id].labelIds.filter(label => !request.removeLabelIds.includes(label));
          messages[id].labelIds = [...remaining, ...request.addLabelIds];
        },
        Attachments: { get: (_, id, attachmentId) => {
          calls.push({ action: 'attachment', id, attachmentId });
          return { data: Buffer.from('本文の外部パート').toString('base64url') };
        } },
      },
    } },
    UrlFetchApp: { fetch: (url, request) => {
      if (url === mockNtfy) {
        const reservedUntil = JSON.parse(properties.NTFY_FORWARDING_NOTICE).nextAttemptAt;
        calls.push({ action: 'ntfy', request, reservedUntil });
        const status = ntfyStatuses.shift() ?? 200;
        if (status === 'throw') throw new Error('RAW_NTFY_FAILURE');
        if (status === 'timeout') throw new Error('RAW_NTFY_TIMEOUT');
        return { getResponseCode: () => status };
      }
      calls.push({
        action: 'post', url, request: JSON.parse(request.payload),
        redirects: request.followRedirects, authorization: request.headers?.Authorization,
      });
      const response = responses.shift() || {};
      if (response.throw) throw new Error('RAW_FETCH_FAILURE');
      return {
        getResponseCode: () => response.status ?? statuses.shift() ?? 200,
        getContentText: () => response.body ?? options.receipt ?? '{"id":"123"}',
        getHeaders: () => response.headers ?? options.headers ?? { 'retry-after': '60' },
      };
    } },
    MailApp: { sendEmail: request => {
      const reservedUntil = JSON.parse(properties.NTFY_FORWARDING_NOTICE).fallbackEmail.nextAttemptAt;
      calls.push({ action: 'fallback_email', request, reservedUntil });
      if (emailOutcomes.shift() === 'throw') throw new Error('RAW_MAIL_FAILURE');
    } },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (algorithm, input) => Array.from(createHash(algorithm).update(input).digest()),
      base64Encode: (value, charset) => Buffer.from(value, charset).toString('base64'),
      base64Decode: options.decodeBody || (value => Buffer.from(value, 'base64')),
      newBlob: bytes => ({
        getDataAsString: () => Buffer.from(bytes).toString('utf8'),
        getBytes: () => Array.from(Buffer.from(bytes)),
      }),
      formatDate: (_, timezone) => {
        assert.equal(timezone, 'Asia/Tokyo');
        return '2026-12-15 10:00:00';
      },
    },
  });
  for (const script of scripts) {
    vm.runInContext(script, context);
  }
  return {
    run: context.forwardPendingMail, inspect: context.inspectPendingMail,
    inspectProperties: context.inspectScriptProperties,
    resume: context.resumeDiscordWebhook, advanceTime: ms => { now += ms; },
    format: context.formatDiscordContent_, calls, logs, properties,
  };
}

test('inspect settings for direct and relay delivery without writing or calling services', () => {
  for (const [route, properties] of [
    ['direct', {}],
    ['relay', { ...fallbackProperties, DISCORD_WEBHOOK_URL: '' }],
  ]) {
    const run = harness({}, { properties });
    const before = { ...run.properties };
    run.inspectProperties();
    assert.deepEqual(run.logs, [{
      event: 'script_properties_inspection', status: 'ok', route, missing: [], invalid: [],
    }]);
    assert.deepEqual(run.calls, []);
    assert.deepEqual(run.properties, before);
  }
});

test('report only recognized property keys for missing, malformed, and conflicting values', () => {
  const properties = {
    DISCORD_RELAY_URL: 'RAW_RELAY_URL', DISCORD_RELAY_TOKEN: ' ',
    ALLOWED_SENDERS: '', START_AT: '2026-02-30T10:00:00+09:00',
    PENDING_LABEL: 'RAW_LABEL', SENT_LABEL: ' RAW_LABEL ',
    DISCORD_MENTION_USER_ID: 'RAW_ID', NTFY_TOPIC_URL: 'RAW_NTFY_URL',
    NTFY_ENVIRONMENT: 'RAW_ENV', FALLBACK_EMAIL_TO: 'RAW_EMAIL',
    NTFY_FORWARDING_NOTICE: 'RAW_STATE', DISCORD_RETRY_UNTIL_MS: 'RAW_WAIT',
    UNKNOWN_PRIVATE_KEY: 'RAW_PRIVATE_PROPERTY',
  };
  const run = harness({}, { properties });
  const before = { ...run.properties };
  run.inspectProperties();
  assert.deepEqual(run.logs, [{
    event: 'script_properties_inspection', status: 'issues_found', route: 'relay',
    missing: ['DISCORD_RELAY_TOKEN', 'ALLOWED_SENDERS'],
    invalid: ['DISCORD_RELAY_URL', 'DISCORD_MENTION_USER_ID', 'START_AT', 'PENDING_LABEL',
      'SENT_LABEL', 'NTFY_TOPIC_URL', 'NTFY_ENVIRONMENT', 'FALLBACK_EMAIL_TO'],
  }]);
  assert.deepEqual(run.calls, []);
  assert.deepEqual(run.properties, before);
});

test('identify the missing endpoint for the selected delivery route', () => {
  const withoutWebhook = harness({}, { properties: { DISCORD_WEBHOOK_URL: '' } });
  withoutWebhook.inspectProperties();
  assert.deepEqual(withoutWebhook.logs[0].missing, ['DISCORD_WEBHOOK_URL']);
  assert.equal(withoutWebhook.logs[0].route, 'unconfigured');

  const withoutRelayUrl = harness({}, { properties: { DISCORD_RELAY_TOKEN: relayToken } });
  withoutRelayUrl.inspectProperties();
  assert.deepEqual(withoutRelayUrl.logs[0].missing, ['DISCORD_RELAY_URL']);
  assert.equal(withoutRelayUrl.logs[0].route, 'relay');
});

test('report a script properties access error without propagating its original details', () => {
  const run = harness({}, { failPropertyRead: true });
  assert.throws(run.inspectProperties, /^Error: SCRIPT_PROPERTIES_INSPECTION_FAILED$/);
  assert.deepEqual(run.logs, [{ event: 'script_properties_inspection', status: 'failed' }]);
  assert.deepEqual(run.calls, []);
});

test('snapshot pages before updating labels and retrieve full messages only after eligibility', () => {
  const messages = {
    one: mail('本文', { from: `"表示名, <別の表示>" <${allowedSender}>` }),
    early: mail('開始以前', { when: Date.parse(startAt) - 1 }),
    other: mail('条件外の返信', { from: 'other@example.test' }),
    multiple: mail('複数の差出人', { from: `other@example.test, <${allowedSender}>` }),
    both: mail('送信済み', { labels: [pending, sent] }),
    noLabel: mail('ラベルなし', { labels: [] }),
    two: mail('対象の別メール'),
  };
  const { run, calls } = harness(messages, { pageSize: 2 });
  run();
  assert.deepEqual(calls.slice(0, 3).map(call => call.action), ['list', 'list', 'list']);
  assert.deepEqual(calls.filter(call => call.action === 'full').map(call => call.id), ['one', 'two']);
  assert.deepEqual(messages.one.labelIds, [sent]);
  assert.deepEqual(messages.two.labelIds, [sent]);
  assert.deepEqual(messages.other.labelIds, [pending]);
  assert.deepEqual(messages.both.labelIds, [pending, sent]);
});

test('complete an empty pending list without posting or updating labels', () => {
  for (const response of [{ resultSizeEstimate: 0 }, {}, null, undefined]) {
    const { run, inspect, calls, logs } = harness({}, { listMessages: () => response });
    run();
    inspect();
    assert.equal(logs[0].sent, 0);
    assert.equal(logs[0].skipped, 0);
    assert.equal(logs[0].failed, 0);
    assert.equal(logs[0].deferred, false);
    assert.equal(logs[0].postAttempts, 0);
    assert.equal(logs[0].confirmedPosts, 0);
    assert.equal(logs[1].prepared, 0);
    assert.equal(logs[1].failed, 0);
    assert.deepEqual(calls.map(call => call.action), ['list', 'release', 'list', 'release']);
  }
});

test('prefilter old pending mail on every page and preserve the exact start boundary', () => {
  const startAtMs = Date.parse(startAt);
  const messages = {
    old: mail('開始より前', { when: startAtMs - 60_000 }),
    justBefore: mail('境界の1ミリ秒前', { when: startAtMs - 1 }),
    exact: mail('開始ちょうど', { when: startAtMs }),
    after: mail('開始の1ミリ秒後', { when: startAtMs + 1 }),
  };
  const listQueries = [];
  const listMessages = query => {
    assert.deepEqual(Array.from(query.labelIds), [pending]);
    assert.equal(query.q, `after:${startAtMs / 1000 - 1}`);
    listQueries.push(query.pageToken);
    const cutoffMs = Number(query.q.slice('after:'.length)) * 1000;
    const eligible = Object.keys(messages).filter(id =>
      messages[id].labelIds.includes(pending) && Number(messages[id].internalDate) > cutoffMs);
    const index = Number(query.pageToken || 0);
    return {
      messages: eligible.slice(index, index + 1).map(id => ({ id })),
      nextPageToken: index + 1 < eligible.length ? String(index + 1) : undefined,
    };
  };
  const { inspect, run, calls, logs } = harness(messages, { listMessages });
  inspect();
  assert.equal(logs[0].prepared, 2);
  assert.equal(logs[0].skipped, 1);
  assert.deepEqual(messages.exact.labelIds, [pending]);
  run();
  assert.equal(logs[1].sent, 2);
  assert.equal(logs[1].skipped, 1);
  assert.deepEqual(listQueries, [undefined, '1', '2', undefined, '1', '2']);
  assert.deepEqual(calls.filter(call => call.action === 'metadata').map(call => call.id),
    ['justBefore', 'exact', 'after', 'justBefore', 'exact', 'after']);
  assert.deepEqual(messages.old.labelIds, [pending]);
  assert.deepEqual(messages.justBefore.labelIds, [pending]);
  assert.deepEqual(messages.exact.labelIds, [sent]);
  assert.deepEqual(messages.after.labelIds, [sent]);
});

test('omit the list date filter when its lower bound is at or before the Unix epoch', () => {
  const message = mail('対象本文');
  const { run, logs } = harness({ one: message }, {
    properties: { START_AT: '1970-01-01T00:00:01Z' },
    listMessages: query => {
      assert.equal(query.q, undefined);
      return { messages: [{ id: 'one' }] };
    },
  });
  run();
  assert.equal(logs[0].sent, 1);
});

test('report a Gmail list exception without logging its raw details', () => {
  const { run, calls, logs } = harness({}, { listMessages: () => {
    throw new Error('RAW_GMAIL_LIST_FAILURE');
  } });
  assert.throws(run, { message: 'MESSAGE_LIST_FAILED' });
  assert.equal(logs[0].stage, 'gmail_list');
  assert.equal(logs[0].code, 'MESSAGE_LIST_FAILED');
  assert.doesNotMatch(JSON.stringify(logs), /RAW_GMAIL_LIST_FAILURE/);
  assert.deepEqual(calls.map(call => call.action), ['list', 'release']);
});

test('format text at the Discord limit, leave a cut marker and keep emoji intact', () => {
  const { format } = harness({});
  const header = format(mail('X'), allowedSender, 'one').slice(0, -1);
  const available = 2000 - header.length;
  const exact = format(mail('あ'.repeat(available)), allowedSender, 'one');
  assert.equal(exact.length, 2000);
  assert.equal(exact.includes('Truncated...'), false);
  const tooLong = format(mail('🙂'.repeat(available)), allowedSender, 'one');
  assert.ok(tooLong.length <= 2000);
  assert.match(tooLong, /\nTruncated\.\.\.$/);
  assert.doesNotMatch(tooLong, /[\uD800-\uDFFF]/u);
  const longSubject = mail('本文');
  longSubject.payload.headers[1].value = '件'.repeat(3000);
  assert.ok(format(longSubject, allowedSender, 'one').length <= 2000);
});

test('fall back to HTML and retrieve a body part stored outside payload data', () => {
  const html = mail('');
  html.payload.mimeType = 'multipart/mixed';
  html.payload.parts = [
    textPart('添付の内容', 'text/plain', { filename: 'attachment.txt' }),
    textPart('添付の別の内容', 'text/plain', {
      headers: [{ name: 'Content-Disposition', value: 'inline; filename="document.txt"' }],
    }),
    textPart('<p>本文 &amp; 確認</p><style>非表示</style>', 'text/html'),
  ];
  const external = mail('');
  external.payload.body = { attachmentId: 'part-data', size: 10 };
  const { run, calls } = harness({ html, external });
  run();
  const posts = calls.filter(call => call.action === 'post');
  assert.match(posts[0].request.content, /本文 & 確認/);
  assert.doesNotMatch(posts[0].request.content, /添付|非表示/);
  assert.match(posts[1].request.content, /本文の外部パート/);
  assert.deepEqual(posts[0].request.allowed_mentions, { parse: [] });
  assert.equal(posts[0].request.flags, 4);
  assert.equal(posts[0].redirects, false);
  assert.equal(posts[0].authorization, undefined);
  assert.match(posts[0].url, /\?wait=true$/);
});

test('T5 removes Japanese and folded English reply quotes and a trailing signature', () => {
  const { format } = harness({});
  const folded = replyAttribution.replace(' Sender <', '\r\n Sender <\r\n ');
  assert.equal(formattedBody(format, mail(`新しい返信\r\n\r\n${folded}\r\n\r\n> quoted\r\n> more`)), '新しい返信');
  const japanese = '2026年12月18日(金) 10:00 送信者 <sender@example.test>:';
  assert.equal(formattedBody(format, mail(`新しい返信\n${japanese}\n> 引用\n\n-- \n署名`)), '新しい返信');
  assert.equal(formattedBody(format, mail(`${japanese}\n> 引用\n\n-- \n署名`)), '本文なし（引用のみ）');
  const british = 'On Fri, 18 Sept 2026 at 10:00, Sender <sender@example.test> wrote:';
  assert.equal(formattedBody(format, mail(`新しい返信\n${british}\n> 引用`)), '新しい返信');
});

test('T5 retains ordinary text among or after reply quotes and unconfirmed separators', () => {
  const { format } = harness({});
  for (const tail of ['途中の返信\n> 後半', '末尾の返信', '末尾の返信\n-- \n署名', '--\n通常の本文']) {
    const reply = mail(`${replyAttribution}\n> 引用\n${tail}`);
    const result = formattedBody(format, reply);
    assert.match(result, /引用/);
    assert.ok(result.includes(tail.split('\n')[0]));
  }
  const ordinary = '通常本文\n---------- Forwarded message ---------\nFrom: 表の列\n続き';
  assert.equal(formattedBody(format, mail(ordinary)), ordinary);
  const prose = 'On budget 12, 2026 our notes say the author wrote:';
  assert.match(formattedBody(format, mail(`${prose}\n> 引用`)), /^On budget.*\n\\> 引用$/);
  assert.equal(formattedBody(format, mail('2026年12月18日(金) 10:00 開始\n議題:\n> 資料の確認')),
    '2026年12月18日(金) 10:00 開始\n議題:\n\\> 資料の確認');
  const japaneseAttribution = '2026年12月18日(金) 10:00 送信者 <sender@example.test>:';
  for (const [prefix, attribution] of [
    ['2026年12月20日(日) 10:00 に変更します', japaneseAttribution],
    ['On Dec 20, 2026 we meet.', replyAttribution],
  ]) {
    assert.equal(formattedBody(format, mail(`${prefix}\n${attribution}\n> 引用`)), prefix);
  }
});

test('T5 detects a quoted Japanese reply header with a slash-separated date', () => {
  const { format } = harness({});
  const prefix = '今回の返信\n\n--------------------\n連絡事項\n--------------------';
  const quote = '> 2026/1/2 09:08、送信者 sender@example.testのメール:\n>\n> 過去の本文';
  assert.equal(formattedBody(format, mail(`${prefix}\n\n${quote}`)), prefix);
  assert.equal(formattedBody(format, mail(quote)), '本文なし（引用のみ）');
  const namedAddress = quote.replace(' sender@example.test', ' <sender@example.test> ');
  assert.equal(formattedBody(format, mail(`返信\n${namedAddress}\n\n-- \n署名`)), '返信');
  assert.match(formattedBody(format, mail(`${prefix}\n${quote}\n引用後の追記`)), /過去の本文\n引用後の追記$/);
  assert.match(formattedBody(format, mail(`${prefix}\n${quote.replace('sender@example.test', '')}`)), /過去の本文$/);
  assert.match(formattedBody(format, mail(`${prefix}\n> 手順の引用\n\n${quote}`)), /手順の引用[\s\S]*過去の本文$/);
});

test('T5 removes forwarded quotes only when there is an authored prefix', () => {
  const { format } = harness({});
  const all = `${forwardedHeader}\n\n転送元の本文`;
  const japanese = all.replace('Forwarded message', '転送メッセージ').replace('From:', '差出人:')
    .replace('Date:', '日付:').replace('Subject:', '件名:');
  assert.equal(formattedBody(format, mail(`追記\n\n${japanese}`)), '追記');
  for (const prefix of ['', '-- \n署名\n\n']) {
    const body = formattedBody(format, mail(prefix + all));
    assert.ok(body.includes('Subject: Original subject'));
    assert.ok(body.endsWith('転送元の本文'));
    assert.equal(body.includes('本文なし（引用のみ）'), false);
  }

  const htmlHeader = forwardedHeader.replace('<sender@example.test>', '&lt;sender@example.test&gt;')
    .replace(/\n/g, '<br>');
  const htmlForward = htmlGmailQuote(htmlHeader, '<br><div>転送元の本文</div>');
  assert.equal(formattedBody(format, htmlMail(`<div>追記</div>${htmlForward}`)), '追記');
  const trailingSignature = '<div>--&nbsp;<br>送信者の署名</div>';
  assert.equal(formattedBody(format, htmlMail(`<div>追記</div>${htmlForward}${trailingSignature}`)), '追記');
  assert.match(formattedBody(format, htmlMail(`${htmlForward}${trailingSignature}`)), /転送元の本文/);
  assert.match(formattedBody(format, htmlMail(`<div>追記</div>${htmlForward}<div>末尾の追記</div>${trailingSignature}`)),
    /転送元の本文[\s\S]*末尾の追記/);
  for (const prefix of ['', '<div>--&nbsp;<br>署名</div>']) {
    const body = formattedBody(format, htmlMail(prefix + htmlForward));
    assert.ok(body.includes('Subject: Original subject'));
    assert.ok(body.endsWith('転送元の本文'));
    assert.equal(body.includes('本文なし（引用のみ）'), false);
  }
});

test('T5 preserves quoted-only reply detection when HTML is also present', () => {
  const { format } = harness({});
  const reply = htmlGmailQuote(htmlReplyAttribution, '<blockquote><div>HTML の引用</div></blockquote>');
  assert.equal(formattedBody(format, htmlMail(reply, `${replyAttribution}\n> 引用`)), '本文なし（引用のみ）');
  assert.equal(formattedBody(format, htmlMail('<div>HTML 側だけの本文</div>', `${replyAttribution}\n> 引用`)), '本文なし（引用のみ）');
  assert.equal(formattedBody(format, htmlMail(reply, ' \n')), '本文なし（引用のみ）');
  assert.equal(formattedBody(format, htmlMail('<div><br></div>', '')), '（本文なし）');
});

test('T5 uses Gmail HTML structure and preserves ambiguous or trailing text', () => {
  const { format } = harness({});
  const quoted = '<blockquote><div>引用</div><blockquote>入れ子</blockquote></blockquote>';
  const valid = htmlGmailQuote(htmlReplyAttribution, quoted);
  assert.equal(formattedBody(format, htmlMail(`<div>追記</div>${valid}`)), '追記');
  assert.equal(formattedBody(format, htmlMail(`${valid}<div>--&nbsp;<br>署名</div>`)), '本文なし（引用のみ）');
  for (const html of [
    htmlGmailQuote(htmlReplyAttribution, quoted, '<div>途中の追記</div>'),
    `${valid}<div>末尾の追記</div>`,
    `<div class="gmail_quote"><div class="gmail_attr">${htmlReplyAttribution}</div><blockquote>引用</div>`,
    htmlGmailQuote(htmlReplyAttribution, '<blockquote><div>引用</blockquote><div>曖昧な構造</div>'),
    '<div class="gmail_quote"><blockquote>引用</blockquote></div>',
    '<div>通常本文</div><blockquote>引用</blockquote>',
    `<p title='<div class="gmail_quote">'>通常本文</p>${valid}<p>末尾の追記</p>`,
  ]) {
    const body = formattedBody(format, htmlMail(html));
    assert.ok(body.includes('引用'), body);
    assert.notEqual(body, '本文なし（引用のみ）');
  }
});

test('T6 measures the selected body and updates Gmail only after a confirmed post', () => {
  const quote = `${replyAttribution}\n> ${'り'.repeat(2200)}`;
  const messages = {
    reply: mail(`短い追記\n${quote}`),
    longReply: mail(`${'🙂'.repeat(1100)}\n${quote}`),
    forward: mail(`${forwardedHeader}\n\n${'ふ'.repeat(2200)}`),
  };
  const mention = '123456789012345678';
  const { run, calls, logs } = harness(messages, { properties: { DISCORD_MENTION_USER_ID: mention } });
  run();
  const posts = calls.filter(call => call.action === 'post').map(call => call.request.content);
  assert.equal(posts.length, 3);
  assert.equal(posts[0].split('\n\n本文:\n')[1], '短い追記');
  assert.ok(posts[0].startsWith(`<@${mention}>\n`));
  assert.match(posts[2], /Subject: Original subject/);
  for (const post of posts.slice(1)) {
    assert.ok(post.length <= 2000);
    assert.match(post, /\nTruncated\.\.\.$/);
    assert.doesNotMatch(post, /[\uD800-\uDFFF]/u);
  }
  assert.deepEqual(calls.filter(call => ['post', 'modify'].includes(call.action)).map(call => call.action),
    ['post', 'modify', 'post', 'modify', 'post', 'modify']);
  assert.equal(logs[0].confirmedPosts, 3);
  assert.equal(logs[0].sent, 3);
  assert.equal(logs[0].failed, 0);
  for (const message of Object.values(messages)) assert.deepEqual(message.labelIds, [sent]);
});

test('mention only the configured user and treat mention syntax in mail as text', () => {
  const userId = '123456789012345678';
  const mention = '<@' + userId + '>';
  const otherMention = '<@!987654321098765432>';
  const roleMention = '<@&987654321098765432>';
  const incoming = mail(mention + ' ' + otherMention + ' ' + roleMention + ' @everyone @here');
  incoming.payload.headers[1].value = mention;
  const fixture = harness({ one: incoming }, {
    properties: { DISCORD_MENTION_USER_ID: ' ' + userId + ' ' },
  });

  fixture.inspect();
  assert.equal(fixture.logs[0].prepared, 1);
  assert.equal(fixture.calls.some(call => call.action === 'post'), false);
  fixture.run();
  const { request } = fixture.calls.find(call => call.action === 'post');
  assert.deepEqual(request.allowed_mentions, { parse: [], users: [userId] });
  assert.equal(request.flags, 4);
  assert.equal(request.content.split('\n')[0], mention);
  assert.deepEqual(request.content.match(/<@[!&]?\d+>/g), [mention]);
  assert.ok(request.content.includes('<@\u200B' + userId + '\\>'));
  assert.ok(request.content.includes('@everyone @here'));
  assert.deepEqual(incoming.labelIds, [sent]);
  assert.equal(JSON.stringify(fixture.logs).includes(userId), false);
});

test('account for the mention when measuring the Discord content limit', () => {
  const { format } = harness({});
  const userId = '123456789012345678';
  const available = 2001 - format(mail('X'), allowedSender, 'one', userId).length;
  const exact = format(mail('あ'.repeat(available - 1) + '終'), allowedSender, 'one', userId);
  const tooLong = format(mail('あ'.repeat(available) + '終'), allowedSender, 'one', userId);
  assert.equal(exact.length, 2000);
  assert.ok(exact.endsWith('終'));
  assert.equal(tooLong.length, 2000);
  assert.ok(tooLong.startsWith('<@' + userId + '>\n'));
  assert.ok(tooLong.endsWith('\nTruncated...'));
});

test('reject invalid mention settings before Gmail access without logging the supplied value', () => {
  for (const invalid of ['123,456', '<@123456789012345678>', '18446744073709551616', '0']) {
    const fixture = harness({ one: mail('本文') }, { properties: { DISCORD_MENTION_USER_ID: invalid } });
    assert.throws(fixture.run, /INVALID_DISCORD_MENTION_USER_ID/);
    assert.deepEqual(fixture.calls, [{ action: 'release' }]);
    assert.deepEqual(fixture.logs, [{
      event: 'forwarding', stage: 'configuration', code: 'INVALID_DISCORD_MENTION_USER_ID', elapsedMs: 0,
    }]);
  }
});

test('leave a failed post pending, recover on rerun and honor deliberate resend', () => {
  const messages = { one: mail('回収する本文') };
  const { run, calls, logs } = harness(messages, { statuses: [500] });
  assert.throws(run, /FORWARDING_INCOMPLETE/);
  assert.deepEqual(messages.one.labelIds, [pending]);
  assert.equal(logs[0].failures[0].httpStatus, 500);
  assert.doesNotMatch(JSON.stringify(logs), /TEST_PLACEHOLDER|回収する本文|example\.test/);
  run();
  assert.deepEqual(messages.one.labelIds, [sent]);
  run();
  assert.equal(calls.filter(call => call.action === 'post').length, 2);
  messages.one.labelIds = [pending];
  run();
  assert.equal(calls.filter(call => call.action === 'post').length, 3);
  assert.deepEqual(messages.one.labelIds, [sent]);
});

test('leave an unconfirmed receipt pending and respect Discord retry timing', () => {
  const unconfirmed = { one: mail('受信確認が取得できない') };
  const invalid = harness(unconfirmed, { receipt: '{"unknown":"response"}' });
  assert.throws(invalid.run, /FORWARDING_INCOMPLETE/);
  assert.deepEqual(unconfirmed.one.labelIds, [pending]);

  const limited = harness({ one: mail('再実行する'), two: mail('次回に回す') }, { statuses: [429] });
  assert.throws(limited.run, /FORWARDING_INCOMPLETE/);
  limited.run();
  assert.ok(Number(limited.properties.DISCORD_RETRY_UNTIL_MS) > runTime);
  assert.equal(limited.calls.filter(call => call.action === 'post').length, 1);
  assert.deepEqual(limited.logs[1], {
    event: 'forwarding', status: 'rate_limit_wait', sent: 0, postAttempts: 0, confirmedPosts: 0,
    waitReason: 'http_429', retryUntilMs: runTime + 60000, retryInMs: 60000, elapsedMs: 0,
  });
});

test('record the Discord rate limit scope and timing without logging unrelated headers', () => {
  const waiting = harness({ one: mail('転送対象') }, { responses: [{
    status: 429,
    headers: { 'X-RateLimit-Scope': 'shared', 'Retry-After': '2.5', 'Set-Cookie': 'RAW_HEADER_VALUE' },
    body: '{"retry_after":90,"message":"RAW_RESPONSE_VALUE"}',
  }] });
  assert.throws(waiting.run, /FORWARDING_INCOMPLETE/);
  assert.deepEqual(waiting.logs[0].failures, [{
    stage: 'discord', code: 'RATE_LIMITED', httpStatus: 429, count: 1,
    rateLimit: {
      reason: 'http_429', scope: 'shared', responseFormat: 'json', remaining: null,
      retrySource: 'retry_after_header', retryAfterSeconds: 2.5, retryUntilMs: runTime + 2500,
      persisted: true,
    },
  }]);
  assert.equal(waiting.properties.DISCORD_RETRY_UNTIL_MS, String(runTime + 2500));
  assert.doesNotMatch(JSON.stringify(waiting.logs), /RAW_HEADER_VALUE|RAW_RESPONSE_VALUE|Set-Cookie|TEST_PLACEHOLDER/);
});

test('forward through the relay using its token and update Gmail only after a receipt', () => {
  const messages = { one: mail('架空の本文') };
  const { run, calls, logs } = harness(messages, {
    properties: { ...relayProperties, DISCORD_WEBHOOK_URL: '' },
  });
  run();
  const [post] = calls.filter(call => call.action === 'post');
  assert.equal(post.url, mockRelay);
  assert.equal(post.authorization, `Bearer ${relayToken}`);
  assert.equal(post.redirects, false);
  assert.deepEqual(calls.filter(call => ['post', 'modify'].includes(call.action)).map(call => call.action),
    ['post', 'modify']);
  assert.deepEqual(messages.one.labelIds, [sent]);
  assert.equal(logs[0].postAttempts, 1);
  assert.equal(logs[0].confirmedPosts, 1);
  assert.equal(logs[0].sent, 1);
  assert.doesNotMatch(JSON.stringify(logs), /a{64}|架空の本文|workers\.dev/);
});

test('reject a partial or invalid relay configuration before accessing Gmail or posting', () => {
  for (const properties of [
    { DISCORD_RELAY_URL: mockRelay },
    { DISCORD_RELAY_TOKEN: relayToken },
    { ...relayProperties, DISCORD_RELAY_URL: `${mockRelay}/other` },
    { ...relayProperties, DISCORD_RELAY_URL: 'https://example.test' },
    { ...relayProperties, DISCORD_RELAY_TOKEN: 'short' },
  ]) {
    const { run, calls } = harness({ one: mail('架空の本文') }, { properties });
    assert.throws(run, /INVALID_DISCORD_RELAY_CONFIG/);
    assert.deepEqual(calls.map(call => call.action), ['release']);
  }
});

test('retain pending labels on relay authentication failure and resume only after manual recovery', () => {
  const messages = { one: mail('架空の本文') };
  const fixture = harness(messages, { properties: { ...relayProperties, ...ntfyProperties }, responses: [
    { status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' }, body: '' },
    { status: 200 },
  ] });
  const notices = () => fixture.calls.filter(call => call.action === 'ntfy');
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  const failure = fixture.logs.find(entry => entry.event === 'forwarding');
  assert.equal(failure.failures[0].code, 'RELAY_AUTH_REJECTED');
  assert.equal(failure.confirmedPosts, 0);
  assertPublicNtfyRequest(notices()[0].request);
  assert.match(savedNotice(fixture).message, /GAS RELAY_AUTH_REJECTED\nエラーコード Worker auth\nHTTP ステータス 401/);
  assert.match(savedNotice(fixture).message, /再開予定 .*resumeDiscordWebhook.*手動解除/);
  assert.deepEqual(messages.one.labelIds, [pending]);
  fixture.run();
  assert.equal(fixture.logs.at(-1).status, 'webhook_blocked');
  assert.equal(notices().length, 1);
  assert.deepEqual(fixture.calls.filter(call => call.action === 'post').map(call => call.url), [mockRelay]);
  fixture.properties.DISCORD_RELAY_TOKEN = 'b'.repeat(64);
  fixture.resume();
  assert.equal(fixture.logs.at(-1).status, 'unblocked');
  fixture.run();
  assert.deepEqual(messages.one.labelIds, [sent]);
  assert.equal(notices().length, 1);
  assert.equal(fixture.properties.NTFY_FORWARDING_NOTICE, undefined);
});

test('save a relayed 429 deadline, avoid all posts before it, then retry the same route', () => {
  const messages = { one: mail('架空の本文') };
  const fixture = harness(messages, { properties: relayProperties, responses: [
    { status: 429, headers: { 'Retry-After': '3492' }, body: 'Rate limited' },
    { status: 200 },
  ] });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(fixture.logs[0].failures[0].code, 'RATE_LIMITED');
  assert.equal(fixture.logs[0].confirmedPosts, 0);
  assert.equal(fixture.properties.DISCORD_RETRY_UNTIL_MS, String(runTime + 3_492_000));
  assert.deepEqual(messages.one.labelIds, [pending]);
  fixture.advanceTime(3_491_999);
  fixture.run();
  assert.equal(fixture.logs.at(-1).status, 'rate_limit_wait');
  assert.equal(fixture.logs.at(-1).postAttempts, 0);
  assert.deepEqual(fixture.calls.filter(call => call.action === 'post').map(call => call.url), [mockRelay]);
  fixture.advanceTime(1);
  fixture.run();
  assert.equal(fixture.logs.at(-1).confirmedPosts, 1);
  assert.deepEqual(messages.one.labelIds, [sent]);
  assert.deepEqual(fixture.calls.filter(call => call.action === 'post').map(call => call.url), [mockRelay, mockRelay]);
});

test('post one fixed public notice with URL-only ntfy settings and no fallback email on acceptance', () => {
  const individualMail = () => mail('PRIVATE_EMAIL_BODY', { subject: 'PRIVATE_EMAIL_SUBJECT' });
  const messages = { one: individualMail(), two: individualMail() };
  const fixture = harness(messages, { properties: fallbackProperties, ntfyStatuses: [202], responses: [
    { status: 400, headers: { 'X-Gmail-Notifier-Relay-Error': 'payload' }, body: 'RAW_RESPONSE' },
    { status: 400, headers: { 'X-Gmail-Notifier-Relay-Error': 'upstream_http', 'X-Gmail-Notifier-Discord-Code': '50035' } },
  ] });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  const notices = fixture.calls.filter(call => call.action === 'ntfy');
  assert.equal(notices.length, 1);
  assertPublicNtfyRequest(notices[0].request);
  assert.deepEqual(fixture.logs.find(log => log.event === 'ntfy_notice'), {
    event: 'ntfy_notice', code: 'NTFY_SENT', httpStatus: 202,
  });
  assert.equal(fixture.calls.filter(call => call.action === 'fallback_email').length, 0);
  const { message } = savedNotice(fixture);
  assert.match(message, /エラーコード GAS POST_NOT_CONFIRMED/);
  assert.match(message, /エラーコード Worker payload/);
  assert.match(message, /エラーコード Discord 50035/);
  assert.match(message, /HTTP ステータス 400/);
  assert.match(message, /試験.*JST/);
  assert.doesNotMatch(message, /PRIVATE_EMAIL_BODY|PRIVATE_EMAIL_SUBJECT|RAW_RESPONSE|example\.test|a{64}/);
  assert.deepEqual(messages.one.labelIds, [pending]);
  assert.deepEqual(messages.two.labelIds, [pending]);
});

test('report configuration and Gmail listing failures with unknown counts', () => {
  const invalid = harness({}, { properties: { ...ntfyProperties, DISCORD_RELAY_URL: mockRelay } });
  assert.throws(invalid.run, /INVALID_DISCORD_RELAY_CONFIG/);
  assertPublicNtfyRequest(invalid.calls.find(call => call.action === 'ntfy').request);
  assert.match(savedNotice(invalid).message, /対象件数不明\nエラーコード GAS INVALID_DISCORD_RELAY_CONFIG/);
  assert.equal(invalid.calls.some(call => call.action === 'post'), false);

  const gmail = harness({}, { properties: { ...relayProperties, ...ntfyProperties }, listMessages: () => {
    throw new Error('RAW_GMAIL_FAILURE');
  } });
  assert.throws(gmail.run, /MESSAGE_LIST_FAILED/);
  assertPublicNtfyRequest(gmail.calls.find(call => call.action === 'ntfy').request);
  const { message } = savedNotice(gmail);
  assert.match(message, /対象件数不明\nエラーコード GAS MESSAGE_LIST_FAILED/);
  assert.doesNotMatch(message, /RAW_GMAIL_FAILURE/);
});

test('preserve Cloudflare diagnostic codes and distinguish a fetch exception without an HTTP response', () => {
  const properties = { ...relayProperties, ...ntfyProperties };
  const network = harness({ one: mail('対象') }, { properties, responses: [{ throw: true }] });
  assert.throws(network.run, /FORWARDING_INCOMPLETE/);
  const { message: notice } = savedNotice(network);
  assert.match(notice, /投稿結果未確認.*GAS→Worker/);
  assert.match(notice, /GAS OPERATION_FAILED/);
  assert.doesNotMatch(notice, /HTTP ステータス|RAW_FETCH_FAILURE/);

  const cloudflare = harness({ one: mail('対象') }, { properties, responses: [{
    status: 500, headers: { 'CF-Error-Type': '1101', 'CF-Error-Origin': 'worker' },
    body: 'RAW_CLOUDFLARE_BODY',
  }] });
  assert.throws(cloudflare.run, /FORWARDING_INCOMPLETE/);
  assert.match(savedNotice(cloudflare).message, /エラーコード Cloudflare 1101\nHTTP ステータス 500/);
});

test('report a Worker internal error without assuming the Discord post failed', () => {
  const fixture = harness({ one: mail('対象') }, { properties: { ...relayProperties, ...ntfyProperties }, responses: [
    { status: 500, headers: { 'X-Gmail-Notifier-Relay-Error': 'internal_error' } },
  ] });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  const { message } = savedNotice(fixture);
  assert.match(message, /投稿結果未確認.*発生箇所 Worker/);
  assert.match(message, /エラーコード Worker internal_error/);
  assert.match(message, /投稿済みの可能性/);
});

test('report an upstream rejection as a failed transfer even when the relay changed its HTTP status', () => {
  for (const [httpStatus, workerCode] of [[502, 'upstream_rejection'], [413, 'upstream_http']]) {
    const fixture = harness({ one: mail('対象') }, { properties: { ...relayProperties, ...ntfyProperties }, responses: [
      { status: httpStatus, headers: { 'X-Gmail-Notifier-Relay-Error': workerCode } },
    ] });
    assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
    const { message } = savedNotice(fixture);
    assert.match(message, /転送失敗.*Discord 側/);
    assert.doesNotMatch(message, /投稿結果未確認|投稿済みの可能性/);
  }
});

test('notify a new authentication failure during a previous failure’s cooldown', () => {
  const fixture = harness({ one: mail('対象') }, { properties: { ...relayProperties, ...ntfyProperties }, responses: [
    { status: 400, headers: { 'X-Gmail-Notifier-Relay-Error': 'payload' } },
    { status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } },
  ] });
  const notices = () => fixture.calls.filter(call => call.action === 'ntfy');
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assertPublicNtfyRequest(notices()[0].request);
  assert.match(savedNotice(fixture).message, /Worker payload/);
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(notices().length, 2);
  assertPublicNtfyRequest(notices()[1].request);
  assert.match(savedNotice(fixture).message, /Worker auth/);
  fixture.run();
  assert.equal(notices().length, 2);
});

test('bound the fallback email diagnostics without removing failure codes from the GAS log', () => {
  const responses = Array.from({ length: 70 }, (_, index) => ({
    status: 400, headers: { 'X-Gmail-Notifier-Relay-Error': 'upstream_http', 'X-Gmail-Notifier-Discord-Code': String(50000 + index) },
  }));
  responses.push({ status: 429, headers: { 'Retry-After': '120', 'X-Gmail-Notifier-Relay-Error': 'upstream_rate_limit' } });
  const messages = Object.fromEntries(responses.map((_, index) => [String(index), mail('架空の本文')]));
  const fixture = harness(messages, { properties: { ...relayProperties, ...ntfyProperties }, responses });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  const notices = fixture.calls.filter(call => call.action === 'ntfy');
  assert.equal(notices.length, 1);
  assertPublicNtfyRequest(notices[0].request);
  const { message } = savedNotice(fixture);
  assert.ok(Buffer.byteLength(message, 'utf8') <= 4096);
  assert.match(message, /GAS の実行ログ/);
  assert.match(message, /Discord 50000/);
  assert.match(message, /転送保留/);
  assert.match(message, /再開可能時刻/);
  assert.equal(fixture.logs.find(log => log.event === 'forwarding').failures.length, responses.length);
});

test('repeat a saved 429 notice after an hour without posting again or clearing a wait', () => {
  const messages = { one: mail('対象') };
  const fixture = harness(messages, { properties: { ...relayProperties, ...ntfyProperties }, responses: [
    { status: 429, headers: {
      'Retry-After': '7200', 'X-Gmail-Notifier-Relay-Error': 'upstream_rate_limit', 'X-Gmail-Notifier-Discord-Code': '20028',
    }, body: '{}' },
    { status: 200 },
  ] });
  const notices = () => fixture.calls.filter(call => call.action === 'ntfy');
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assertPublicNtfyRequest(notices()[0].request);
  const state = savedNotice(fixture);
  assert.match(state.message, /転送保留/);
  assert.match(state.message, /Discord 20028/);
  assert.match(state.message, /再開可能時刻/);
  fixture.properties.NTFY_ACCESS_TOKEN = 'LEGACY_NOTICE_TOKEN';
  fixture.properties.NTFY_FORWARDING_NOTICE = JSON.stringify({
    ...state, message: `${state.message}\nSAVED_DIAGNOSTIC_DETAIL`,
  });
  fixture.advanceTime(3_599_999);
  fixture.run();
  assert.equal(notices().length, 1);
  fixture.advanceTime(1);
  fixture.run();
  assert.equal(notices().length, 2);
  assertPublicNtfyRequest(notices()[1].request);
  assert.equal(fixture.calls.filter(call => call.action === 'post').length, 1);
  assert.deepEqual(messages.one.labelIds, [pending]);
  fixture.advanceTime(3_600_000);
  fixture.run();
  assert.deepEqual(messages.one.labelIds, [sent]);
  assert.equal(fixture.properties.NTFY_FORWARDING_NOTICE, undefined);
});

test('do not repeat a 429 notice during a later wait caused by a confirmed post', () => {
  const fixture = harness({ one: mail('対象1'), two: mail('対象2') }, {
    properties: { ...relayProperties, ...ntfyProperties },
    responses: [
      { status: 429, headers: { 'Retry-After': '1' } },
      { status: 200, headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset-After': '7200' } },
    ],
  });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  fixture.advanceTime(1000);
  fixture.run();
  assert.equal(fixture.logs.at(-1).status, 'discord_bucket_exhausted');
  fixture.advanceTime(3_600_000);
  fixture.run();
  assert.equal(fixture.logs.at(-1).waitReason, 'bucket_exhausted');
  assert.equal(fixture.calls.filter(call => call.action === 'ntfy').length, 1);
});

test('retain an unresolved notice when another mail succeeds and retry ntfy after 15 minutes', () => {
  const messages = { one: mail('対象1'), two: mail('対象2') };
  const fixture = harness(messages, { properties: { ...relayProperties, ...ntfyProperties },
    responses: [{ status: 400 }, { status: 200 }, ...Array.from({ length: 3 }, () => ({ status: 400 }))],
    ntfyStatuses: ['throw', 200],
  });
  const notices = () => fixture.calls.filter(call => call.action === 'ntfy');
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.deepEqual(messages.one.labelIds, [pending]);
  assert.deepEqual(messages.two.labelIds, [sent]);
  assert.equal(notices().length, 1);
  assert.equal(notices()[0].reservedUntil, runTime + 900_000);
  assert.equal(notices()[0].request.timeoutSeconds, 5);
  assert.equal(fixture.logs[0].code, 'NTFY_POST_FAILED');
  assert.doesNotMatch(JSON.stringify(fixture.logs), /RAW_NTFY_FAILURE/);
  fixture.advanceTime(899_999);
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(notices().length, 1);
  fixture.advanceTime(1);
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(notices().length, 2);
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(notices().length, 2);
});

test('respect the ntfy retry interval even when the forwarding error changes', () => {
  const fixture = harness({ one: mail('対象') }, {
    properties: { ...relayProperties, ...ntfyProperties },
    responses: [
      { status: 400, headers: { 'X-Gmail-Notifier-Relay-Error': 'payload' } },
      { status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } },
    ],
    ntfyStatuses: ['throw', 200],
  });
  const notices = () => fixture.calls.filter(call => call.action === 'ntfy');
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(notices().length, 1);
  fixture.advanceTime(900_000);
  fixture.run();
  assert.equal(notices().length, 2);
  assertPublicNtfyRequest(notices()[1].request);
  assert.match(savedNotice(fixture).message, /Worker auth/);
});

test('recover from an invalid saved notification state and report the current failure', () => {
  for (const invalidState of ['{broken', 'null', '{"activeKinds":{"invalid":true}}', '{"deliveryPending":"false"}']) {
    const fixture = harness({ one: mail('対象') }, {
      properties: { ...relayProperties, ...ntfyProperties, NTFY_FORWARDING_NOTICE: invalidState },
      responses: [{ status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } }],
    });
    assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
    assert.equal(fixture.logs[0].code, 'NTFY_NOTICE_STATE_INVALID');
    const notices = fixture.calls.filter(call => call.action === 'ntfy');
    assert.equal(notices.length, 1);
    assertPublicNtfyRequest(notices[0].request);
    const state = savedNotice(fixture);
    assert.match(state.message, /Worker auth/);
    assert.equal(state.waitStatus, 'webhook_blocked');
  }
});

test('leave inspection, direct sends and confirmed posts with only a label failure outside ntfy', () => {
  const inspect = harness({ one: mail('対象') }, { properties: { ...relayProperties, ...ntfyProperties } });
  inspect.inspect();
  inspect.run();
  const direct = harness({ one: mail('対象') }, { properties: ntfyProperties, responses: [{ status: 502 }] });
  assert.throws(direct.run, /FORWARDING_INCOMPLETE/);
  const labels = harness({ one: mail('対象') }, {
    properties: { ...relayProperties, ...ntfyProperties }, failLabelUpdate: true,
  });
  assert.throws(labels.run, /FORWARDING_INCOMPLETE/);
  for (const fixture of [inspect, direct, labels]) assert.equal(fixture.calls.some(call => call.action === 'ntfy'), false);
});

test('send one fallback email when ntfy returns an HTTP failure and wait an hour before repeating it', () => {
  const fixture = harness({ one: mail('PRIVATE_MAIL_BODY', { subject: 'PRIVATE_SUBJECT' }) }, {
    properties: fallbackProperties,
    responses: [{ status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } }],
    ntfyStatuses: [503, 503, 503, 503, 503],
  });
  const email = () => fixture.calls.filter(call => call.action === 'fallback_email');
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  const notices = fixture.calls.filter(call => call.action === 'ntfy');
  assert.equal(notices.length, 1);
  assertPublicNtfyRequest(notices[0].request);
  assert.equal(email().length, 1);
  const [{ request, reservedUntil }] = email();
  assert.equal(reservedUntil, runTime + 900_000);
  assert.equal(request.to, fallbackAddress);
  assert.match(request.subject, /^\[GMAILNOTIFIERALERT\]/);
  assert.match(request.body, /NTFY_POST_FAILED.*HTTP 503/);
  assert.match(request.body, /試験.*JST/);
  assert.match(request.body, /発生箇所 Worker/);
  assert.match(request.body, /GAS RELAY_AUTH_REJECTED\nエラーコード Worker auth\nHTTP ステータス 401/);
  assert.doesNotMatch(request.body, /PRIVATE_|a{64}|example\.test/);
  assert.doesNotMatch(fixture.properties.NTFY_FORWARDING_NOTICE, /fallback-inbox|PRIVATE_/);
  assert.equal(fixture.logs.filter(log => log.code === 'FALLBACK_EMAIL_SENT').length, 1);
  fixture.run();
  for (let attempt = 0; attempt < 3; attempt++) {
    fixture.advanceTime(900_000);
    fixture.run();
  }
  assert.equal(email().length, 1);
  fixture.advanceTime(900_000);
  fixture.run();
  assert.equal(email().length, 2);
  assert.equal(fixture.calls.filter(call => call.action === 'ntfy').length, 5);
  assert.equal(fixture.calls.filter(call => call.action === 'post').length, 1);
  assert.equal(fixture.calls.some(call => call.action === 'modify'), false);
});

test('send one diagnostic fallback email when the public ntfy request times out', () => {
  const fixture = harness({ one: mail('対象') }, {
    properties: fallbackProperties,
    responses: [{ status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } }],
    ntfyStatuses: ['timeout'],
  });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.deepEqual(fixture.logs.find(log => log.event === 'ntfy_notice'), {
    event: 'ntfy_notice', code: 'NTFY_POST_FAILED', httpStatus: null,
  });
  const messages = fixture.calls.filter(call => call.action === 'fallback_email');
  assert.equal(messages.length, 1);
  assert.match(messages[0].request.body, /^ntfy エラーコード NTFY_POST_FAILED\n/);
  assert.match(messages[0].request.body, /発生箇所 Worker[\s\S]*エラーコード Worker auth/);
  assert.doesNotMatch(messages[0].request.body, /RAW_NTFY_TIMEOUT/);
});

test('retry a failed fallback email on the next ntfy failure after 15 minutes', () => {
  const fixture = harness({ one: mail('対象') }, {
    properties: fallbackProperties,
    responses: [{ status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } }],
    ntfyStatuses: ['throw', 'throw'],
    emailOutcomes: ['throw', 'ok'],
  });
  const email = () => fixture.calls.filter(call => call.action === 'fallback_email');
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(email().length, 1);
  assert.match(email()[0].request.body, /^ntfy エラーコード NTFY_POST_FAILED\n/);
  assert.doesNotMatch(JSON.stringify(fixture.logs), /RAW_NTFY_FAILURE|RAW_MAIL_FAILURE|fallback-inbox/);
  assert.equal(fixture.logs.find(log => log.event === 'fallback_email').code, 'FALLBACK_EMAIL_FAILED');
  fixture.advanceTime(899_999);
  fixture.run();
  assert.equal(email().length, 1);
  fixture.advanceTime(1);
  fixture.run();
  assert.equal(email().length, 2);
  assert.equal(fixture.logs.filter(log => log.code === 'FALLBACK_EMAIL_SENT').length, 1);
});

test('use fallback email for invalid ntfy settings while an intentionally disabled ntfy sends nothing', () => {
  const response = { status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } };
  const invalid = harness({ one: mail('対象') }, {
    properties: { ...fallbackProperties, NTFY_TOPIC_URL: `${mockNtfy}?title=outside-spec` }, responses: [response],
  });
  assert.throws(invalid.run, /FORWARDING_INCOMPLETE/);
  assert.equal(invalid.calls.some(call => call.action === 'ntfy'), false);
  const { request } = invalid.calls.find(call => call.action === 'fallback_email');
  assert.match(request.body, /^ntfy エラーコード NTFY_INVALID_CONFIG\n/);
  assert.match(request.body, /GAS RELAY_AUTH_REJECTED/);
  assert.equal(invalid.logs.find(log => log.event === 'ntfy_notice').code, 'NTFY_INVALID_CONFIG');

  const disabled = harness({ one: mail('対象') }, {
    properties: { ...fallbackProperties, NTFY_TOPIC_URL: '', NTFY_ACCESS_TOKEN: 'LEGACY_NOTICE_TOKEN' }, responses: [response],
  });
  assert.throws(disabled.run, /FORWARDING_INCOMPLETE/);
  assert.equal(disabled.calls.some(call => ['ntfy', 'fallback_email'].includes(call.action)), false);
});

test('stop fallback email when ntfy recovers and when a confirmed post only fails to update its label', () => {
  const firstSuccess = harness({ one: mail('対象') }, {
    properties: fallbackProperties, responses: [{ status: 400 }], ntfyStatuses: [202],
  });
  assert.throws(firstSuccess.run, /FORWARDING_INCOMPLETE/);
  assert.equal(firstSuccess.logs.find(log => log.event === 'ntfy_notice').code, 'NTFY_SENT');
  assert.equal(firstSuccess.calls.some(call => call.action === 'fallback_email'), false);

  const recovered = harness({ one: mail('対象') }, {
    properties: fallbackProperties,
    responses: [{ status: 401, headers: { 'X-Gmail-Notifier-Relay-Error': 'auth' } }],
    ntfyStatuses: [502, 202],
  });
  assert.throws(recovered.run, /FORWARDING_INCOMPLETE/);
  recovered.advanceTime(900_000);
  recovered.run();
  assert.equal(recovered.calls.filter(call => call.action === 'fallback_email').length, 1);
  assert.equal(recovered.logs.filter(log => log.code === 'NTFY_SENT').length, 1);
  assert.equal(JSON.parse(recovered.properties.NTFY_FORWARDING_NOTICE).fallbackEmail, undefined);

  const labels = harness({ one: mail('対象') }, { properties: fallbackProperties, failLabelUpdate: true });
  assert.throws(labels.run, /FORWARDING_INCOMPLETE/);
  assert.equal(labels.calls.some(call => ['ntfy', 'fallback_email'].includes(call.action)), false);
});

test('leave an unconfigured fallback off and reject multiple email recipients without logging them', () => {
  for (const address of ['', 'first@example.test,second@example.test']) {
    const fixture = harness({ one: mail('対象') }, {
      properties: { ...fallbackProperties, FALLBACK_EMAIL_TO: address },
      responses: [{ status: 400 }], ntfyStatuses: [403],
    });
    assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
    assert.equal(fixture.calls.some(call => call.action === 'fallback_email'), false);
    assert.equal(fixture.logs.some(log => log.code === 'FALLBACK_EMAIL_INVALID_CONFIG'), Boolean(address));
    assert.doesNotMatch(JSON.stringify(fixture.logs), /first@example\.test|second@example\.test/);
  }
});

test('skip a fallback email before reading its body even when its sender and label match', () => {
  const fixture = harness({
    alert: mail('通知メール', { subject: 'Re: [GMAILNOTIFIERALERT] Discord 転送障害' }),
    ordinary: mail('件名なしの通常メール', { subject: null }),
  }, { properties: fallbackProperties });
  fixture.run();
  const metadata = fixture.calls.find(call => call.action === 'metadata' && call.id === 'alert');
  assert.deepEqual(Array.from(metadata.metadataHeaders), ['From', 'Subject']);
  assert.equal(fixture.calls.some(call => call.action === 'full' && call.id === 'alert'), false);
  assert.equal(fixture.logs.find(log => log.event === 'forwarding').skipped, 1);
  assert.equal(fixture.calls.filter(call => call.action === 'post').length, 1);
});

test('use an unknown rate limit scope and the normal fallback for unusable headers', () => {
  const waiting = harness({ one: mail('転送対象') }, { responses: [{
    status: 429,
    headers: { 'x-ratelimit-scope': 'UNRECOGNIZED_RAW_VALUE', 'retry-after': '-1' },
    body: '<html>RAW_RESPONSE_VALUE</html>',
  }] });
  assert.throws(waiting.run, /FORWARDING_INCOMPLETE/);
  assert.deepEqual(waiting.logs[0].failures[0].rateLimit, {
    reason: 'http_429', scope: 'unknown', responseFormat: 'html', remaining: null,
    retrySource: 'fallback', retryAfterSeconds: null, retryUntilMs: runTime + 15 * 60 * 1000,
    persisted: true,
  });
  assert.doesNotMatch(JSON.stringify(waiting.logs), /UNRECOGNIZED_RAW_VALUE|RAW_RESPONSE_VALUE/);
});

test('use JSON retry_after without a usable header and resume at the saved time', () => {
  const messages = { one: mail('転送対象') };
  const fixture = harness(messages, { responses: [
    { status: 429, headers: {}, body: '{"retry_after":30.25,"global":true}' },
    { status: 200 },
  ] });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(fixture.logs[0].postAttempts, 1);
  assert.equal(fixture.logs[0].confirmedPosts, 0);
  assert.deepEqual(fixture.logs[0].failures[0].rateLimit, {
    reason: 'http_429', scope: 'global', responseFormat: 'json', remaining: null,
    retrySource: 'retry_after_body', retryAfterSeconds: 30.25, retryUntilMs: runTime + 30250,
    persisted: true,
  });
  assert.deepEqual(messages.one.labelIds, [pending]);
  fixture.advanceTime(30249);
  fixture.run();
  assert.equal(fixture.logs.at(-1).retryInMs, 1);
  assert.equal(fixture.logs.at(-1).postAttempts, 0);
  fixture.advanceTime(1);
  fixture.run();
  assert.deepEqual(messages.one.labelIds, [sent]);
});

test('honor an existing 429 deadline across a URL change and a manual resume', () => {
  const fixture = harness({ one: mail('転送対象') }, {
    properties: { DISCORD_RETRY_UNTIL_MS: String(runTime + 1000) },
  });
  fixture.properties.DISCORD_WEBHOOK_URL = mockWebhook.replace('TEST_PLACEHOLDER', 'TEST_OTHER');
  fixture.resume();
  assert.equal(fixture.logs.at(-1).status, 'not_blocked');
  fixture.run();
  assert.equal(fixture.logs.at(-1).waitReason, 'unrecorded');
  assert.equal(fixture.logs.at(-1).retryUntilMs, runTime + 1000);
  assert.equal(fixture.calls.some(call => call.action === 'post'), false);
});

test('mark the final allowed post as sent and defer other messages until the bucket resets', () => {
  const messages = { one: mail('転送対象1'), two: mail('転送対象2') };
  const fixture = harness(messages, { responses: [
    { status: 200, headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset-After': '1.25' } },
    { status: 200, headers: { 'X-RateLimit-Remaining': '1' } },
  ] });
  fixture.run();
  assert.deepEqual(messages.one.labelIds, [sent]);
  assert.deepEqual(messages.two.labelIds, [pending]);
  assert.equal(fixture.logs[0].status, 'discord_bucket_exhausted');
  assert.equal(fixture.logs[0].sent, 1);
  assert.equal(fixture.logs[0].deferred, true);
  assert.deepEqual(fixture.logs[0].rateLimit, {
    reason: 'bucket_exhausted', remaining: 0, retrySource: 'reset_after_header',
    retryAfterSeconds: 1.25, retryUntilMs: runTime + 1250, persisted: true,
  });
  fixture.run();
  assert.equal(fixture.logs.at(-1).waitReason, 'bucket_exhausted');
  assert.equal(fixture.calls.filter(call => call.action === 'post').length, 1);
  fixture.advanceTime(1250);
  fixture.run();
  assert.deepEqual(messages.two.labelIds, [sent]);
});

test('retain delivery acknowledgement even if the bucket deadline cannot be saved', () => {
  const messages = { one: mail('転送対象1'), two: mail('転送対象2') };
  const fixture = harness(messages, { failWaitSave: true, responses: [
    { status: 200, headers: { 'X-RateLimit-Remaining': '0' } },
  ] });
  assert.throws(fixture.run, /RATE_LIMIT_STATE_FAILED/);
  assert.deepEqual(messages.one.labelIds, [sent]);
  assert.deepEqual(messages.two.labelIds, [pending]);
  assert.equal(fixture.logs[0].confirmedPosts, 1);
  assert.equal(fixture.logs[0].sent, 1);
  assert.equal(fixture.logs[0].rateLimit.persisted, false);
  assert.equal(fixture.logs[0].rateLimit.retrySource, 'fallback');
  assert.equal(fixture.calls.filter(call => call.action === 'post').length, 1);
  assert.doesNotMatch(JSON.stringify(fixture.logs), /RAW_PROPERTY_FAILURE/);
});

test('distinguish a confirmed Discord post from a failed Gmail label update', () => {
  const messages = { one: mail('転送対象') };
  const fixture = harness(messages, { failLabelUpdate: true });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(fixture.logs[0].postAttempts, 1);
  assert.equal(fixture.logs[0].confirmedPosts, 1);
  assert.equal(fixture.logs[0].sent, 0);
  assert.equal(fixture.logs[0].failures[0].stage, 'gmail_label_update');
  assert.deepEqual(messages.one.labelIds, [pending]);
  assert.doesNotMatch(JSON.stringify(fixture.logs), /RAW_LABEL_FAILURE|転送対象/);
});

test('block permanent webhook rejections across runs and resume after explicit repair', () => {
  for (const status of [401, 403, 404]) {
    const messages = { one: mail('転送対象') };
    const fixture = harness(messages, { statuses: [status, 200] });
    assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
    assert.deepEqual(messages.one.labelIds, [pending]);
    assert.equal(fixture.logs[0].failures[0].code, 'WEBHOOK_BLOCKED');
    fixture.advanceTime(15 * 60 * 1000);
    fixture.properties.DISCORD_WEBHOOK_URL = mockWebhook.replace('/api/', '/api/v10/');
    fixture.run();
    assert.equal(fixture.logs.at(-1).status, 'webhook_blocked');
    assert.equal(fixture.logs.at(-1).httpStatus, status);
    assert.equal(fixture.logs.at(-1).postAttempts, 0);
    fixture.inspect();
    assert.equal(fixture.logs.at(-1).prepared, 1);
    fixture.resume();
    assert.equal(fixture.logs.at(-1).status, 'unblocked');
    assert.equal(fixture.calls.filter(call => call.action === 'post').length, 1);
    fixture.run();
    assert.deepEqual(messages.one.labelIds, [sent]);
    assert.doesNotMatch(JSON.stringify(fixture.logs), /DISCORD_WEBHOOK_BLOCK_|TEST_PLACEHOLDER/);
  }
});

test('keep the rejection block tied to the webhook that returned the error', () => {
  const messages = { one: mail('転送対象') };
  const fixture = harness(messages, { statuses: [404, 200] });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  fixture.properties.DISCORD_WEBHOOK_URL = mockWebhook.replace('TEST_PLACEHOLDER', 'TEST_OTHER');
  fixture.run();
  assert.deepEqual(messages.one.labelIds, [sent]);
  fixture.properties.DISCORD_WEBHOOK_URL = mockWebhook;
  fixture.run();
  assert.equal(fixture.logs.at(-1).status, 'webhook_blocked');
});

test('report a block storage failure without proceeding to the next email', () => {
  const fixture = harness({ one: mail('転送対象1'), two: mail('転送対象2') }, {
    statuses: [404], failBlockSave: true,
  });
  assert.throws(fixture.run, /FORWARDING_INCOMPLETE/);
  assert.equal(fixture.logs[0].failures[0].code, 'WEBHOOK_BLOCK_STATE_FAILED');
  assert.equal(fixture.logs[0].postAttempts, 1);
  assert.doesNotMatch(JSON.stringify(fixture.logs), /RAW_PROPERTY_FAILURE/);
});

test('skip if the lock is held and reject invalid configuration before reading Gmail', () => {
  const messages = { one: mail('転送対象') };
  const busy = harness(messages, { busy: true });
  busy.run();
  assert.deepEqual(busy.calls, []);
  const invalid = harness(messages, { properties: { START_AT: '2026-02-30T00:00:00Z' } });
  assert.throws(invalid.run, /INVALID_START_AT/);
  assert.deepEqual(invalid.calls, [{ action: 'release' }]);
});

test('inspect eligible pending messages without posting or updating labels', () => {
  const messages = { one: mail('診断対象'), other: mail('対象外', { from: 'other@example.test' }) };
  const { inspect, calls, logs } = harness(messages);
  inspect();
  assert.deepEqual(logs, [{
    event: 'format_inspection', prepared: 1, skipped: 1, failed: 0, deferred: false, failures: [],
    elapsedMs: 0,
  }]);
  assert.deepEqual(messages.one.labelIds, [pending]);
  assert.deepEqual(calls.filter(call => ['post', 'modify'].includes(call.action)), []);
});

test('inspect a body decode failure with a fixed code and no raw exception', () => {
  const { inspect, calls, logs } = harness({ one: mail('診断対象') }, {
    decodeBody: () => { throw new Error('RAW_SERVICE_MESSAGE'); },
  });
  assert.throws(inspect, /FORMAT_INSPECTION_INCOMPLETE/);
  assert.deepEqual(logs[0].failures, [{
    stage: 'message_format', code: 'BODY_BASE64_DECODE_FAILED', httpStatus: null, count: 1,
  }]);
  assert.doesNotMatch(JSON.stringify(logs), /RAW_SERVICE_MESSAGE|診断対象/);
  assert.deepEqual(calls.filter(call => ['post', 'modify'].includes(call.action)), []);
});

test('normalize Base64URL and standard Base64 for a body with line breaks and punctuation', () => {
  const body = '短いテスト🙂\n標準の本文\n///xyz/;@#$%^&*()_';
  const sample = Buffer.from(body);
  const standard = sample.toString('base64');
  const urlSafe = sample.toString('base64url');
  const wrapped = standard.slice(0, 20) + '\r\n' + standard.slice(20);
  const { format } = harness({}, { decodeBody: value => {
    assert.equal(value, standard);
    return Buffer.from(value, 'base64');
  } });
  for (const data of [urlSafe, standard, wrapped, Array.from(sample), Int8Array.from(sample)]) {
    const message = mail('');
    message.payload.body = { data, size: sample.length };
    const result = format(message, allowedSender, 'one');
    assert.match(result, /短いテスト🙂\n標準の本文\n\/\/\/xyz\//);
    assert.doesNotMatch(result, /Truncated\.\.\./);
  }
});

test('inspect malformed body input without posting or decoding it', () => {
  const one = mail('');
  one.payload.body = { data: 'YQ=!', size: 1 };
  let decodeAttempts = 0;
  const damaged = harness({ one }, { decodeBody: () => { decodeAttempts++; } });
  assert.throws(damaged.inspect, /FORMAT_INSPECTION_INCOMPLETE/);
  assert.deepEqual(damaged.logs[0].failures, [{
    stage: 'message_format', code: 'BODY_BASE64_INVALID', httpStatus: null, count: 1,
  }]);
  assert.equal(decodeAttempts, 0);
  assert.deepEqual(damaged.calls.filter(call => ['post', 'modify'].includes(call.action)), []);
});
