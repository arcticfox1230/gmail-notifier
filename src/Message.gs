const DISCORD_CONTENT_LIMIT_ = 2000;
const TRUNCATION_SUFFIX_ = '\nTruncated...';

function headerValues_(headers, name) {
  return (headers || []).filter(header => header.name.toLowerCase() === name.toLowerCase())
    .map(header => header.value);
}

function firstHeader_(part, name) {
  return headerValues_(part.headers, name)[0] || '';
}

function normalizeAddress_(input) {
  const address = input.trim();
  const match = address.match(/^([a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/i);
  return match && address.length <= 254 ? `${match[1]}@${match[2].toLowerCase()}` : null;
}

function extractFromAddress_(headers) {
  const values = headerValues_(headers, 'From');
  if (values.length !== 1) {
    return null;
  }
  const from = values[0].replace(/\r?\n[ \t]+/g, ' ').trim();
  // 単独のアドレス、または表示名と山括弧で囲まれた単独のアドレスを受け付ける。
  const named = from.match(/^(?:"(?:[^"\\\r\n]|\\[^\r\n])*"|\([^()\r\n]*\)|[^"(),:;<>\\\r\n])*<([^<>]+)>$/);
  return normalizeAddress_(named ? named[1] : from);
}

function findBodyPart_(part, requestedMime) {
  const disposition = firstHeader_(part, 'Content-Disposition');
  if (part.filename || /^\s*attachment\b|;\s*filename\*?\s*=/i.test(disposition)) {
    return null;
  }
  const mime = (part.mimeType || '').toLowerCase();
  if (mime === requestedMime) {
    return part;
  }
  if (!mime.startsWith('multipart/')) {
    return null;
  }

  const parts = part.parts || [];
  if (mime === 'multipart/related') {
    const start = firstHeader_(part, 'Content-Type').match(/;\s*start\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
    const root = start
      ? parts.find(child => firstHeader_(child, 'Content-ID').trim() === (start[1] || start[2]))
      : parts[0];
    return root ? findBodyPart_(root, requestedMime) : null;
  }
  for (const child of parts) {
    const found = findBodyPart_(child, requestedMime);
    if (found) {
      return found;
    }
  }
  return null;
}

function messageBody_(payload, id) {
  const plainPart = findBodyPart_(payload, 'text/plain');
  if (plainPart) {
    const plain = readBodyPart_(plainPart, id);
    if (plain.trim()) {
      return plain;
    }
  }
  const htmlPart = findBodyPart_(payload, 'text/html');
  return htmlPart ? htmlToText_(readBodyPart_(htmlPart, id)) : '';
}

function readBodyPart_(part, id) {
  // Gmail API は、添付ファイル名のない本文パートにも別取得用の ID を返す場合がある。
  const body = part.body || {};
  let data = body.data;
  if ((!data || data.length === 0) && body.attachmentId) {
    data = formatStep_('BODY_PART_FETCH_FAILED', () =>
      Gmail.Users.Messages.Attachments.get('me', id, body.attachmentId).data);
  }
  if (!data || data.length === 0) {
    if (body.attachmentId || body.size > 0) {
      throw new ForwardingFailure_('gmail_body', 'BODY_DATA_UNAVAILABLE');
    }
    return '';
  }
  const charset = firstHeader_(part, 'Content-Type').match(/;\s*charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
  const bytes = gmailBodyBytes_(data);
  return formatStep_('BODY_CHARSET_UNREADABLE', () =>
    Utilities.newBlob(bytes).getDataAsString(charset?.[1] || charset?.[2] || 'UTF-8'));
}

function gmailBodyBytes_(data) {
  const isByteView = typeof ArrayBuffer !== 'undefined' &&
    ArrayBuffer.isView(data) && Number.isInteger(data.length);
  if (Array.isArray(data) || isByteView) {
    const bytes = Array.from(data);
    if (bytes.some(byte => !Number.isInteger(byte) || byte < -128 || byte > 255)) {
      throw new ForwardingFailure_('message_format', 'BODY_BYTES_INVALID');
    }
    return bytes.map(byte => byte > 127 ? byte - 256 : byte);
  }
  if (typeof data !== 'string' && !(data instanceof String)) {
    throw new ForwardingFailure_('message_format', 'BODY_DATA_TYPE_UNSUPPORTED');
  }

  // Gmail の Base64URL を標準 Base64 にそろえてから Utilities でデコードする。
  const encoded = String(data).replace(/[ \t\r\n]/g, '');
  const match = encoded.match(/^([A-Za-z0-9+/_-]+)(={0,2})$/);
  const padding = match ? (4 - match[1].length % 4) % 4 : 0;
  if (!match || padding === 3 || (match[2].length && match[2].length !== padding)) {
    throw new ForwardingFailure_('message_format', 'BODY_BASE64_INVALID');
  }
  const standard = match[1].replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padding);
  return formatStep_('BODY_BASE64_DECODE_FAILED', () => Utilities.base64Decode(standard));
}

function htmlToText_(html) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    hellip: '…', ndash: '–', mdash: '—', bull: '•' };
  return html.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(head|script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<\s*br\b[^>]*>|<\/(?:p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<(?:[^"'<>]|"[^"]*"|'[^']*')*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, key) => {
      if (!key.startsWith('#')) {
        return Object.prototype.hasOwnProperty.call(entities, key) ? entities[key] : entity;
      }
      const code = /^#x/i.test(key) ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      return code > 0 && code <= 0x10FFFF && (code < 0xD800 || code > 0xDFFF)
        ? String.fromCodePoint(code) : '\uFFFD';
    });
}

function decodeSubject_(value) {
  return value.replace(/(\?=)[ \t\r\n]+(?==\?)/g, '$1')
    .replace(/=\?([^?\s]+)\?([BQ])\?([^?]*)\?=/gi, (word, charset, mode, encoded) => {
      try {
        const bytes = mode.toUpperCase() === 'B'
          ? Utilities.base64Decode(encoded)
          : (encoded.replace(/_/g, ' ').match(/=[\da-f]{2}|./gi) || []).map(unit => {
            const byte = unit.length === 3 ? parseInt(unit.slice(1), 16) : unit.charCodeAt(0);
            return byte > 127 ? byte - 256 : byte;
          });
        return Utilities.newBlob(bytes).getDataAsString(charset);
      } catch (_) {
        return word;
      }
    });
}

function escapeDiscordText_(text) {
  return text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '')
    .replace(/<@(?=[!&]?\d+>)/g, '<@\u200B')
    .replace(/[\\`*_~|>\[\]#]/g, '\\$&');
}

function textPrefix_(text, limit) {
  if (text.length <= limit) {
    return text;
  }
  let prefix = text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
  const escapes = prefix.match(/\\+$/)?.[0].length || 0;
  if (escapes % 2) {
    prefix = prefix.slice(0, -1);
  }
  return prefix;
}

function formatStep_(code, action) {
  try {
    return action();
  } catch (error) {
    if (error instanceof ForwardingFailure_) {
      throw error;
    }
    throw new ForwardingFailure_('message_format', code);
  }
}

function formatDiscordContent_(message, sender, id, mentionUserId) {
  const body = formatStep_('BODY_FORMAT_FAILED', () =>
    escapeDiscordText_(messageBody_(message.payload, id)).trim()) || '（本文なし）';
  const subject = formatStep_('SUBJECT_FORMAT_FAILED', () =>
    escapeDiscordText_(decodeSubject_(firstHeader_(message.payload, 'Subject')).replace(/\s+/g, ' ').trim())) || '（件名なし）';
  const received = formatStep_('RECEIVED_DATE_FORMAT_FAILED', () =>
    Utilities.formatDate(new Date(Number(message.internalDate)), 'Asia/Tokyo', "yyyy-MM-dd HH:mm:ss 'JST'"));
  const mentionLine = mentionUserId ? `<@${mentionUserId}>\n` : '';
  const beforeSubject = `${mentionLine}件名: `;
  const afterSubject = `\n差出人: ${escapeDiscordText_(sender)}\n受信日時: ${received}\n\n本文:\n`;
  const minimumBody = Math.min(body.length, TRUNCATION_SUFFIX_.length + 2);
  const subjectLimit = DISCORD_CONTENT_LIMIT_ - beforeSubject.length - afterSubject.length - minimumBody;
  const displaySubject = subject.length > subjectLimit ? `${textPrefix_(subject, subjectLimit - 1)}…` : subject;
  const header = beforeSubject + displaySubject + afterSubject;
  const bodyLimit = DISCORD_CONTENT_LIMIT_ - header.length;
  return body.length <= bodyLimit
    ? header + body
    : header + textPrefix_(body, bodyLimit - TRUNCATION_SUFFIX_.length) + TRUNCATION_SUFFIX_;
}
