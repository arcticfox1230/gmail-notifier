const DISCORD_CONTENT_LIMIT_ = 2000;
const TRUNCATION_SUFFIX_ = '\nTruncated...';
const QUOTED_REPLY_BODY_ = '本文なし（引用のみ）';
const FORWARDED_MESSAGE_LINE_ = /^-{5,}\s*(?:Forwarded message|転送メッセージ)\s*-{5,}$/i;
const REPLY_ATTRIBUTION_START_ = /^(?:On\s|\d{4}年)/i;
const ENGLISH_REPLY_DATE_ = /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b/i;
const HTML_VOID_TAGS_ = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr']);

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
      return plainBodyWithoutQuote_(plain);
    }
  }
  const htmlPart = findBodyPart_(payload, 'text/html');
  return htmlPart ? htmlBodyWithoutQuote_(readBodyPart_(htmlPart, id)) : '';
}

function hasForwardedHeaders_(lines) {
  const first = lines.findIndex(line => line.trim());
  if (first < 0 || !/^(?:From|差出人|送信者)\s*[:：]\s*\S/i.test(lines[first].trim())) {
    return false;
  }
  for (const line of lines.slice(first + 1, first + 5)) {
    if (!line.trim()) break;
    if (/^(?:Date|日付|日時|送信日時)\s*[:：]\s*\S/i.test(line.trim())) return true;
  }
  return false;
}

function isReplyAttribution_(text) {
  const sender = text.match(/<\s*([^<>\s]+)\s*>\s*(wrote:|[:：])$/i);
  if (!sender || !normalizeAddress_(sender[1])) return false;
  const prefix = text.slice(0, sender.index).trimEnd();
  if (sender[2].toLowerCase() === 'wrote:') {
    const date = prefix.match(/^On\s+(?:\w{3},?\s+)?((?:[A-Za-z]{3,9}\s+\d{1,2})|(?:\d{1,2}\s+[A-Za-z]{3,9})),?\s+\d{4}\b/i);
    return ENGLISH_REPLY_DATE_.test(date?.[1] || '');
  }
  return /^\d{4}年\d{1,2}月\d{1,2}日\s*(?:[（(][^）)]{1,3}[）)])?\s+\d{1,2}:\d{2}(?:\s+.+)?$/.test(prefix);
}

function startsWithSignature_(text) {
  return /^[\s\u00a0]*--[ \u00a0][ \t\u00a0]*(?:\n|$)/.test(text);
}

function startsWithQuote_(line) {
  return /^[ \t]*>/.test(line);
}

function isQuotedJapaneseReplyAttribution_(line) {
  const header = line.match(/^>[ \t]*\d{4}\/(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])[ \t]+(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?[ \t]*[、,][ \t]*(.+?)[ \t]*のメール[:：]$/);
  if (!header) return false;
  const sender = header[1].match(/(?:<[ \t]*([^<>\s]+)[ \t]*>|(?:^|[ \t])([^<>\s]+))$/);
  return Boolean(sender && normalizeAddress_(sender[1] || sender[2]));
}

function plainBodyWithoutQuote_(plain) {
  const lines = plain.replace(/\r\n?/g, '\n').split('\n');
  let previousNonEmpty = '';
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    const followsQuote = startsWithQuote_(previousNonEmpty);
    if (line) previousNonEmpty = line;
    if (FORWARDED_MESSAGE_LINE_.test(line) && hasForwardedHeaders_(lines.slice(index + 1))) {
      const prefix = lines.slice(0, index).join('\n');
      return prefix.trim() && !startsWithSignature_(prefix) ? prefix : plain;
    }

    let end = index;
    if (REPLY_ATTRIBUTION_START_.test(line)) {
      let attribution = line;
      // 折り返しは、空行・引用行・別の返信元表示の先頭までに限る。
      while (!isReplyAttribution_(attribution) && end < index + 2) {
        const continuation = lines[end + 1]?.trim();
        if (!continuation || startsWithQuote_(continuation) || REPLY_ATTRIBUTION_START_.test(continuation)) break;
        attribution += ` ${continuation}`;
        end++;
      }
      if (!isReplyAttribution_(attribution)) continue;
    } else if (followsQuote || !isQuotedJapaneseReplyAttribution_(line)) {
      continue;
    }

    const following = lines.slice(end + 1);
    const firstQuote = following.findIndex(text => text.trim());
    if (firstQuote < 0 || !startsWithQuote_(following[firstQuote])) continue;
    const afterQuote = following.findIndex(text => text.trim() && !startsWithQuote_(text));
    if (afterQuote !== -1) {
      const tail = following.slice(afterQuote);
      if (!startsWithSignature_(tail[0]) || tail.some(startsWithQuote_)) return plain;
    }
    return lines.slice(0, index).join('\n').trim() || QUOTED_REPLY_BODY_;
  }
  return plain;
}

function hasGmailHtmlClass_(tag, name) {
  if (!tag || tag[1] || tag[2].toLowerCase() !== 'div') return false;
  const attribute = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const match of tag[3].matchAll(attribute)) {
    if (match[1].toLowerCase() === 'class') {
      return (match[2] ?? match[3] ?? match[4] ?? '').split(/\s+/).includes(name);
    }
  }
  return false;
}

function closingHtmlTag_(tags, openingIndex) {
  const opened = [];
  for (let index = openingIndex; index < tags.length; index++) {
    const tag = tags[index];
    const name = tag[2].toLowerCase();
    if (HTML_VOID_TAGS_.has(name)) continue;
    if (tag[0].endsWith('/>')) return -1;
    if (tag[1]) {
      if (opened.pop() !== name) return -1;
      if (opened.length === 0) return index;
    } else {
      opened.push(name);
    }
  }
  return -1;
}

function htmlPrefixBeforeQuote_(html) {
  const tags = Array.from(html.matchAll(/<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi));
  const wrapperIndex = tags.findIndex(tag => hasGmailHtmlClass_(tag, 'gmail_quote'));
  if (wrapperIndex === -1) return null;
  const wrapper = tags[wrapperIndex];
  const headerIndex = wrapperIndex + 1;
  const header = tags[headerIndex];
  if (!hasGmailHtmlClass_(header, 'gmail_attr') ||
      html.slice(wrapper.index + wrapper[0].length, header.index).trim()) return null;

  const wrapperEnd = closingHtmlTag_(tags, wrapperIndex);
  const headerEnd = closingHtmlTag_(tags, headerIndex);
  if (headerEnd === -1 || wrapperEnd <= headerEnd) return null;

  const headerText = htmlToText_(html.slice(header.index, tags[headerEnd].index)).trim();
  const headerLines = headerText.split(/\r\n?|\n/);
  const prefix = htmlToText_(html.slice(0, wrapper.index));
  const afterWrapper = htmlToText_(html.slice(tags[wrapperEnd].index + tags[wrapperEnd][0].length));
  if (FORWARDED_MESSAGE_LINE_.test(headerLines[0].trim()) && hasForwardedHeaders_(headerLines.slice(1))) {
    const hasAuthoredPrefix = prefix.trim() && !startsWithSignature_(prefix);
    const hasTrailingBody = afterWrapper.trim() && !startsWithSignature_(afterWrapper);
    return hasAuthoredPrefix && !hasTrailingBody ? prefix : null;
  }
  if (!isReplyAttribution_(headerText.replace(/\s+/g, ' '))) return null;

  const quoteIndex = tags.findIndex((tag, index) => index > headerEnd && tag[2].toLowerCase() !== 'br');
  if (quoteIndex === -1 || quoteIndex >= wrapperEnd) return null;
  const quote = tags[quoteIndex];
  const beforeQuote = htmlToText_(html.slice(tags[headerEnd].index + tags[headerEnd][0].length, quote.index));
  if (quote[1] || quote[2].toLowerCase() !== 'blockquote' || beforeQuote.trim()) return null;

  const quoteEnd = closingHtmlTag_(tags, quoteIndex);
  if (quoteEnd === -1 || quoteEnd >= wrapperEnd) return null;
  const insideTail = htmlToText_(html.slice(tags[quoteEnd].index + tags[quoteEnd][0].length, tags[wrapperEnd].index));
  const tail = `${insideTail}\n${afterWrapper}`;
  return !tail.trim() || startsWithSignature_(tail) ? prefix.trim() || QUOTED_REPLY_BODY_ : null;
}

function htmlBodyWithoutQuote_(html) {
  const visible = visibleHtml_(html);
  return htmlPrefixBeforeQuote_(visible) ?? htmlToText_(visible);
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

function visibleHtml_(html) {
  return html.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(head|script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
}

function htmlToText_(html) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    hellip: '…', ndash: '–', mdash: '—', bull: '•' };
  return html.replace(/<\s*br\b[^>]*>|<\/(?:p|div|li|tr|h[1-6])\s*>/gi, '\n')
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
