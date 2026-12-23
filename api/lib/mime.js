// 메일 원문(RFC 5322/MIME) 읽기·만들기. 한글 메일(UTF-8·EUC-KR·ks_c_5601-1987)을 고려한다.
const enc = new TextEncoder();
const latin1 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s; };
const fromLatin1 = (s) => { const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i) & 255; return out; };

const CHARSET_ALIAS = {
  'ks_c_5601-1987': 'euc-kr', ks_c_5601: 'euc-kr', cp949: 'euc-kr', 'x-windows-949': 'euc-kr', 'windows-949': 'euc-kr', uhc: 'euc-kr', 'ks_c_5601-1989': 'euc-kr',
  'us-ascii': 'utf-8', ascii: 'utf-8', utf8: 'utf-8', 'x-unknown': 'utf-8', unknown: 'utf-8',
};
const decoders = new Map();
function decoderFor(charset) {
  const label = CHARSET_ALIAS[String(charset || 'utf-8').toLowerCase().trim()] || String(charset || 'utf-8').toLowerCase().trim();
  if (!decoders.has(label)) {
    let d;
    try { d = new TextDecoder(label); } catch { d = null; }
    decoders.set(label, d);
  }
  return decoders.get(label);
}

// 바이트 → 글자. 모르는 문자셋이면 UTF-8 로 시도하고, 깨지면 EUC-KR 로 한 번 더.
export function decodeBytes(bytes, charset) {
  const d = decoderFor(charset);
  if (d) {
    try { return d.decode(bytes); } catch { /* 아래로 */ }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* 아래로 */ }
  const kr = decoderFor('euc-kr');
  return kr ? kr.decode(bytes) : new TextDecoder('utf-8').decode(bytes);
}

// 8비트 헤더(인코딩 없이 UTF-8/EUC-KR 바이트가 그대로 온 경우)
function decodeRawHeader(s) {
  if (!/[\x80-\xff]/.test(s)) return s;
  return decodeBytes(fromLatin1(s), 'utf-8');
}

export function base64ToBytes(b64) {
  let clean = String(b64).replace(/[^A-Za-z0-9+/]/g, '');
  if (clean.length % 4 === 1) clean = clean.slice(0, -1);
  const bin = atob(clean + '='.repeat((4 - (clean.length % 4)) % 4));
  return fromLatin1(bin);
}
export function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function qpToBytes(s, header = false) {
  const src = header ? s.replace(/_/g, ' ') : s.replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(src.slice(i + 1, i + 3))) { out.push(parseInt(src.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(src.charCodeAt(i) & 255);
  }
  return new Uint8Array(out);
}

// RFC 2047 =?charset?B|Q?...?= (붙어 있는 인코딩 단어 사이 공백은 지운다)
export function decodeWords(value) {
  const s = decodeRawHeader(String(value ?? ''));
  return s
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?[^?]+\?[BbQq]\?[^?]*\?=)/g, '$1')
    .replace(/=\?([^?*]+)(?:\*[^?]*)?\?([BbQq])\?([^?]*)\?=/g, (_, charset, kind, text) => {
      try {
        const bytes = kind.toUpperCase() === 'B' ? base64ToBytes(text) : qpToBytes(text, true);
        return decodeBytes(bytes, charset);
      } catch { return text; }
    });
}

// "이름" <a@b>, c@d → [{name, address}]
export function parseAddressList(value) {
  const s = decodeWords(value || '');
  const out = [];
  let cur = ''; let inQuote = false; let depth = 0;
  for (const ch of s) {
    if (ch === '"') inQuote = !inQuote;
    if (!inQuote && ch === '<') depth += 1;
    if (!inQuote && ch === '>') depth -= 1;
    if (ch === ',' && !inQuote && depth <= 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((part) => {
    const p = part.trim();
    if (!p) return null;
    const m = /^(.*?)<([^>]+)>\s*$/.exec(p);
    if (m) return { name: m[1].trim().replace(/^"|"$/g, '').replace(/\\"/g, '"').trim(), address: m[2].trim() };
    return { name: '', address: p.replace(/^"|"$/g, '') };
  }).filter((a) => a && a.address && a.address.includes('@'));
}

// 헤더 블록 → { 소문자이름: [값…] }
export function parseHeaders(text) {
  const out = {};
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  let last = null;
  for (const line of lines) {
    if (/^[ \t]/.test(line) && last) { out[last][out[last].length - 1] += ` ${line.trim()}`; continue; }
    const i = line.indexOf(':');
    if (i <= 0) continue;
    last = line.slice(0, i).trim().toLowerCase();
    (out[last] ||= []).push(line.slice(i + 1).trim());
  }
  return out;
}
const h1 = (headers, name) => (headers[name] ? headers[name][0] : '');

// Content-Type: text/html; charset="utf-8"; name*=UTF-8''%ED… → { value, params }
export function parseParams(value) {
  const parts = [];
  let cur = ''; let q = false;
  for (const ch of String(value || '')) {
    if (ch === '"') q = !q;
    if (ch === ';' && !q) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  const params = {};
  const star = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    const key = p.slice(0, i).trim().toLowerCase();
    const val = p.slice(i + 1).trim().replace(/^"|"$/g, '');
    const m = /^([^*]+)\*(\d+)?(\*)?$/.exec(key);
    if (m) (star[m[1]] ||= []).push({ n: Number(m[2] || 0), val, encoded: !!m[3] || (!m[2] && key.endsWith('*')) });
    else params[key] = val;
  }
  // RFC 2231: name*0*=UTF-8''%ED%95%9C; name*1*=%EA%B8%80
  for (const [key, list] of Object.entries(star)) {
    list.sort((a, b) => a.n - b.n);
    let charset = 'utf-8'; let bytes = [];
    list.forEach((item, idx) => {
      let v = item.val;
      if (item.encoded) {
        if (idx === 0) { const m = /^([^']*)'[^']*'(.*)$/.exec(v); if (m) { charset = m[1] || 'utf-8'; v = m[2]; } }
        bytes.push(...qpToBytes(v.replace(/%([0-9A-Fa-f]{2})/g, '=$1')));
      } else bytes.push(...enc.encode(v));
    });
    params[key] = decodeBytes(new Uint8Array(bytes), charset);
  }
  return { value: parts[0].trim().toLowerCase(), params };
}

function splitHeaderBody(bytes) {
  for (let i = 0; i < bytes.length - 1; i += 1) {
    if (bytes[i] === 10 && bytes[i + 1] === 10) return [bytes.subarray(0, i), bytes.subarray(i + 2)];
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) return [bytes.subarray(0, i), bytes.subarray(i + 4)];
  }
  return [bytes, new Uint8Array(0)];
}

export function decodeTransfer(body, encoding) {
  const e = String(encoding || '').toLowerCase().trim();
  if (e === 'base64') return base64ToBytes(latin1(body));
  if (e === 'quoted-printable') return qpToBytes(latin1(body));
  return body;
}

// IMAP BODYSTRUCTURE(토큰화된 배열) → 본문 파트 목록 + 첨부 메타 목록.
// 전체 원문(BODY[])을 내려받지 않고 필요한 본문 파트만 선택해 가져오기 위해 사용한다.
function pairParams(list) {
  const params = {};
  const star = {};
  if (!Array.isArray(list)) return params;
  const str = (v) => (v == null ? '' : typeof v === 'string' ? v : v.lit ? decodeBytes(v.lit, 'utf-8') : String(v));
  for (let i = 0; i + 1 < list.length; i += 2) {
    const key = str(list[i]).trim().toLowerCase();
    const val = str(list[i + 1]);
    const m = /^([^*]+)\*(\d+)?(\*)?$/.exec(key);
    if (m) (star[m[1]] ||= []).push({ n: Number(m[2] || 0), val, encoded: !!m[3] || (!m[2] && key.endsWith('*')) });
    else params[key] = val;
  }
  for (const [key, items] of Object.entries(star)) {
    items.sort((a, b) => a.n - b.n);
    let charset = 'utf-8'; const bytes = [];
    items.forEach((item, idx) => {
      let v = item.val;
      if (item.encoded) {
        if (idx === 0) { const m = /^([^']*)'[^']*'(.*)$/.exec(v); if (m) { charset = m[1] || 'utf-8'; v = m[2]; } }
        bytes.push(...qpToBytes(v.replace(/%([0-9A-Fa-f]{2})/g, '=$1')));
      } else bytes.push(...enc.encode(v));
    });
    params[key] = decodeBytes(new Uint8Array(bytes), charset);
  }
  return params;
}

export function parseBodystructure(bs) {
  const textParts = [];
  const attachments = [];
  if (!Array.isArray(bs) || !bs.length) return { textParts, attachments };
  const str = (v) => (v == null ? '' : typeof v === 'string' ? v : v.lit ? decodeBytes(v.lit, 'utf-8') : String(v));
  const walk = (node, path, depth) => {
    if (!Array.isArray(node) || !node.length || depth > 12) return;
    if (Array.isArray(node[0])) {
      let idx = 0;
      for (const child of node) {
        if (!Array.isArray(child)) break;
        idx += 1;
        walk(child, path ? `${path}.${idx}` : String(idx), depth + 1);
      }
      return;
    }
    const type = str(node[0]).toLowerCase();
    const subtype = str(node[1]).toLowerCase();
    const mimeType = type && subtype ? `${type}/${subtype}` : 'application/octet-stream';
    const params = pairParams(node[2]);
    const cid = str(node[3]).replace(/^<|>$/g, '');
    const encoding = str(node[5]).toLowerCase();
    const encodedSize = Number(node[6]) || 0;
    const estSize = encoding === 'base64' ? Math.floor((encodedSize * 3) / 4) : encodedSize;
    const dispIdx = type === 'text' ? 9 : (mimeType === 'message/rfc822' ? 11 : 8);
    const dispNode = Array.isArray(node[dispIdx]) ? node[dispIdx] : null;
    const dispType = dispNode ? str(dispNode[0]).toLowerCase() : '';
    const dispParams = dispNode ? pairParams(dispNode[1]) : {};
    const name = decodeWords(dispParams.filename || params.name || '');
    const id = path || '1';
    const isText = (mimeType === 'text/plain' || mimeType === 'text/html') && dispType !== 'attachment' && !name;
    if (isText) {
      textParts.push({ id, type: mimeType, charset: params.charset || 'utf-8', encoding, size: encodedSize });
      return;
    }
    attachments.push({
      id,
      name: name || (mimeType === 'message/rfc822' ? '전달된 메일.eml' : `첨부-${attachments.length + 1}`),
      type: mimeType,
      size: estSize,
      encodedSize,
      encoding,
      cid,
      inline: !!cid && dispType !== 'attachment' && mimeType.startsWith('image/'),
    });
  };
  walk(bs, '', 0);
  return { textParts, attachments };
}

function splitMultipart(body, boundary) {
  const s = latin1(body);
  const marker = `--${boundary}`;
  const parts = [];
  let idx = s.indexOf(marker);
  while (idx >= 0) {
    let start = idx + marker.length;
    if (s.startsWith('--', start)) break;
    start = s.indexOf('\n', start);
    if (start < 0) break;
    start += 1;
    const next = s.indexOf(`\n${marker}`, start);
    const end = next < 0 ? s.length : next;
    let chunk = s.slice(start, end);
    if (chunk.endsWith('\r')) chunk = chunk.slice(0, -1);
    parts.push(fromLatin1(chunk));
    if (next < 0) break;
    idx = next + 1;
  }
  return parts;
}

// 메일 전체 해석. 결과: { headers, subject, from, to, cc, replyTo, date, messageId, inReplyTo, references, text, html, attachments:[{id, name, type, size, cid, inline, bytes}] }
export function parseMessage(raw, { skipAttachmentBytes = false } = {}) {
  const attachments = [];
  let text = ''; let html = '';
  const walk = (bytes, path, depth) => {
    const [hb, body] = splitHeaderBody(bytes);
    const headers = parseHeaders(latin1(hb));
    const ct = parseParams(h1(headers, 'content-type') || 'text/plain; charset=us-ascii');
    const cd = parseParams(h1(headers, 'content-disposition'));
    const encoding = h1(headers, 'content-transfer-encoding');
    if (ct.value.startsWith('multipart/') && ct.params.boundary && depth < 12) {
      splitMultipart(body, ct.params.boundary).forEach((p, i) => walk(p, path ? `${path}.${i + 1}` : String(i + 1), depth + 1));
      return headers;
    }
    if (ct.value === 'message/rfc822' && cd.value !== 'attachment') {
      // 전달된 메일은 첨부로 둔다(.eml)
    }
    const name = decodeWords(cd.params.filename || ct.params.name || '');
    const isText = (ct.value === 'text/plain' || ct.value === 'text/html') && cd.value !== 'attachment' && !name;
    if (isText) {
      const data = decodeTransfer(body, encoding);
      const str = decodeBytes(data, ct.params.charset);
      if (ct.value === 'text/html') html += (html ? '<hr>' : '') + str;
      else text += (text ? '\n\n' : '') + str;
      return headers;
    }
    const cid = (h1(headers, 'content-id') || '').replace(/^<|>$/g, '');
    const inline = !!cid && cd.value !== 'attachment' && ct.value.startsWith('image/');
    const encLow = String(encoding || '').toLowerCase().trim();
    const needBytes = !skipAttachmentBytes || (inline && body.length < 2 * 1024 * 1024);
    const data = needBytes ? decodeTransfer(body, encoding) : null;
    const size = data ? data.length : (encLow === 'base64' ? Math.floor((body.length * 3) / 4) : body.length);
    attachments.push({
      id: path || '1',
      name: name || (ct.value === 'message/rfc822' ? '전달된 메일.eml' : `첨부-${attachments.length + 1}`),
      type: ct.value || 'application/octet-stream',
      size,
      cid,
      inline,
      bytes: data || new Uint8Array(0),
    });
    return headers;
  };
  const headers = walk(raw, '', 0);
  return {
    headers,
    subject: decodeWords(h1(headers, 'subject')),
    from: parseAddressList(h1(headers, 'from'))[0] || null,
    to: parseAddressList((headers.to || []).join(', ')),
    cc: parseAddressList((headers.cc || []).join(', ')),
    replyTo: parseAddressList(h1(headers, 'reply-to')),
    date: h1(headers, 'date'),
    messageId: h1(headers, 'message-id'),
    inReplyTo: h1(headers, 'in-reply-to'),
    references: h1(headers, 'references'),
    priority: /^[12]/.test(h1(headers, 'x-priority')) || /high|urgent/i.test(h1(headers, 'importance')),
    text, html, attachments,
  };
}

// ---- 보내는 메일 만들기 ----
const CRLF = '\r\n';
const wrap76 = (b64) => b64.replace(/.{1,76}/g, (line) => `${line}${CRLF}`);
const isAscii = (s) => /^[\x20-\x7e]*$/.test(s);

export function encodeWord(s) {
  const str = String(s ?? '');
  if (isAscii(str)) return str;
  // UTF-8 45바이트 이하로 끊어 여러 인코딩 단어로(한 줄 75자 제한)
  const words = []; let cur = '';
  for (const ch of str) {
    if (enc.encode(cur + ch).length > 45) { words.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${bytesToBase64(enc.encode(w))}?=`).join(`${CRLF} `);
}
export function formatAddress(a) {
  if (!a?.name) return `<${a.address}>`;
  const name = isAscii(a.name) ? `"${a.name.replace(/["\\]/g, '')}"` : encodeWord(a.name);
  return `${name} <${a.address}>`;
}
function rfc2822Date(d = new Date()) {
  const k = new Date(d.getTime() + 9 * 3600_000);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n) => String(n).padStart(2, '0');
  return `${days[k.getUTCDay()]}, ${k.getUTCDate()} ${months[k.getUTCMonth()]} ${k.getUTCFullYear()} ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}:${p(k.getUTCSeconds())} +0900`;
}
const boundary = () => `=_jk_${crypto.randomUUID().replace(/-/g, '')}`;
function attachmentName(name) {
  const safe = String(name || 'file').replace(/[\r\n"]/g, '');
  const pct = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return { type: `name="${isAscii(safe) ? safe : encodeWord(safe).replace(/\r\n /g, '')}"`, disp: isAscii(safe) ? `filename="${safe}"` : `filename*=UTF-8''${pct}` };
}

// 본문 html 의 data:image 를 cid 첨부로 바꾼다(받는 쪽 메일 프로그램이 data: 그림을 막는 경우가 많다).
export function extractInlineImages(html, domain = 'jeakyung.com') {
  const inline = [];
  const out = String(html || '').replace(/(<img\b[^>]*?\ssrc=)(["'])data:(image\/(?:png|jpe?g|gif|webp));base64,([A-Za-z0-9+/=\s]+)\2/gi, (_, pre, q, type, b64) => {
    const cid = `img${inline.length + 1}.${crypto.randomUUID().slice(0, 8)}@${domain}`;
    inline.push({ cid, type: type.toLowerCase(), name: `image${inline.length + 1}.${type.split('/')[1].replace('jpeg', 'jpg')}`, bytes: base64ToBytes(b64) });
    return `${pre}${q}cid:${cid}${q}`;
  });
  return { html: out, inline };
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// { from, to[], cc[], subject, html, attachments:[{name,type,bytes}], inReplyTo, references, priority, domain }
export function buildMessage(m) {
  const { html, inline } = extractInlineImages(m.html, m.domain);
  const text = htmlToText(html);
  const messageId = m.messageId || `<${crypto.randomUUID()}@${m.domain || 'jeakyung.com'}>`;
  const headers = [
    `From: ${formatAddress(m.from)}`,
    m.to?.length ? `To: ${m.to.map(formatAddress).join(`,${CRLF} `)}` : null,
    m.cc?.length ? `Cc: ${m.cc.map(formatAddress).join(`,${CRLF} `)}` : null,
    `Subject: ${encodeWord(m.subject || '(제목 없음)')}`,
    `Date: ${rfc2822Date()}`,
    `Message-ID: ${messageId}`,
    m.inReplyTo ? `In-Reply-To: ${m.inReplyTo}` : null,
    m.references ? `References: ${m.references}` : null,
    m.priority ? 'X-Priority: 1 (Highest)' : null,
    m.priority ? 'Importance: High' : null,
    m.readReceipt ? `Disposition-Notification-To: ${formatAddress(m.from)}` : null,
    'MIME-Version: 1.0',
    'X-Mailer: Jeakyung Groupware Mail',
  ].filter(Boolean);

  const textPart = (type, value) => [
    `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', wrap76(bytesToBase64(enc.encode(value))),
  ].join(CRLF);

  const bAlt = boundary();
  let body = [
    `Content-Type: multipart/alternative; boundary="${bAlt}"`, '',
    `--${bAlt}`, textPart('text/plain', text),
    `--${bAlt}`, textPart('text/html', `<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`),
    `--${bAlt}--`, '',
  ].join(CRLF);

  if (inline.length) {
    const bRel = boundary();
    body = [
      `Content-Type: multipart/related; boundary="${bRel}"`, '',
      `--${bRel}`, body,
      ...inline.flatMap((img) => {
        const n = attachmentName(img.name);
        return [`--${bRel}`, [`Content-Type: ${img.type}; ${n.type}`, 'Content-Transfer-Encoding: base64', `Content-ID: <${img.cid}>`, `Content-Disposition: inline; ${n.disp}`, '', wrap76(bytesToBase64(img.bytes))].join(CRLF)];
      }),
      `--${bRel}--`, '',
    ].join(CRLF);
  }
  if (m.attachments?.length) {
    const bMix = boundary();
    body = [
      `Content-Type: multipart/mixed; boundary="${bMix}"`, '',
      `--${bMix}`, body,
      ...m.attachments.flatMap((a) => {
        const n = attachmentName(a.name);
        return [`--${bMix}`, [`Content-Type: ${a.type || 'application/octet-stream'}; ${n.type}`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; ${n.disp}`, '', wrap76(bytesToBase64(a.bytes))].join(CRLF)];
      }),
      `--${bMix}--`, '',
    ].join(CRLF);
  }
  // body 의 첫 줄들(Content-Type…)은 최상위 헤더로 붙는다.
  return { raw: enc.encode(`${headers.join(CRLF)}${CRLF}${body}`), messageId };
}
