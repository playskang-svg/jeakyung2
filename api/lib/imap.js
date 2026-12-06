// 아주 작은 IMAP 클라이언트(웹메일용). 서버: IWINV 메일(Dovecot, mail.jeakyung.com:993, LITERAL+·MOVE·SORT 지원).
// 한 요청 = 연결 → 로그인 → 몇 개 명령 → 로그아웃. 연결을 오래 붙잡아 두지 않는다.
import { LineSocket, openTls } from './mailSocket.js';

const enc = new TextEncoder();
const utf8 = new TextDecoder('utf-8');
const LIT = '\u0001';

export class ImapError extends Error {
  constructor(message, code, status) { super(message); this.code = code; this.status = status; }
}

// ---- 응답 토큰 해석: 원자·따옴표 문자열·리터럴({lit:Uint8Array})·NIL(null)·괄호 목록(배열) ----
export function tokenize(text, literals) {
  let i = 0;
  const parseList = (close) => {
    const out = [];
    while (i < text.length) {
      const c = text[i];
      if (c === ' ') { i += 1; continue; }
      if (c === close) { i += 1; return out; }
      if (c === '(') { i += 1; out.push(parseList(')')); continue; }
      if (c === '"') {
        i += 1; let s = '';
        while (i < text.length && text[i] !== '"') {
          if (text[i] === '\\' && i + 1 < text.length) i += 1;
          s += text[i]; i += 1;
        }
        i += 1; out.push(s); continue;
      }
      if (c === LIT) {
        const end = text.indexOf(LIT, i + 1);
        out.push({ lit: literals[Number(text.slice(i + 1, end))] });
        i = end + 1; continue;
      }
      // 원자. BODY[HEADER.FIELDS (A B)]<0.100> 처럼 대괄호 안의 공백·괄호도 한 덩어리로 본다.
      let s = ''; let depth = 0;
      while (i < text.length) {
        const ch = text[i];
        if (ch === '[') depth += 1;
        if (ch === ']') depth -= 1;
        if (depth <= 0 && (ch === ' ' || ch === '(' || ch === ')' || ch === LIT)) break;
        s += ch; i += 1;
      }
      out.push(s === 'NIL' ? null : s);
    }
    return out;
  };
  return parseList(null);
}

// FETCH 응답의 (KEY value KEY value …) 를 객체로.
export function fetchObject(list) {
  const out = {};
  for (let k = 0; k + 1 < list.length; k += 2) out[String(list[k]).toUpperCase()] = list[k + 1];
  return out;
}

export const litText = (v) => (v == null ? '' : typeof v === 'string' ? v : v.lit ? utf8.decode(v.lit) : '');
export const litBytes = (v) => (v == null ? new Uint8Array(0) : typeof v === 'string' ? enc.encode(v) : v.lit || new Uint8Array(0));

// ---- 수정 UTF-7(폴더 이름) ----
export function decodeMailboxName(name) {
  return String(name).replace(/&([^-]*)-/g, (_, b64) => {
    if (!b64) return '&';
    const bin = atob(b64.replace(/,/g, '/') + '==='.slice((b64.length + 3) % 4));
    let s = '';
    for (let k = 0; k + 1 < bin.length; k += 2) s += String.fromCharCode((bin.charCodeAt(k) << 8) | bin.charCodeAt(k + 1));
    return s;
  });
}
export function encodeMailboxName(name) {
  let out = ''; let buf = '';
  const flush = () => {
    if (!buf) return;
    let bin = '';
    for (let k = 0; k < buf.length; k += 1) { const c = buf.charCodeAt(k); bin += String.fromCharCode(c >> 8, c & 255); }
    out += `&${btoa(bin).replace(/=+$/, '').replace(/\//g, ',')}-`; buf = '';
  };
  for (const ch of String(name)) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) { flush(); out += ch === '&' ? '&-' : ch; }
    else buf += ch; // 서러게이트 쌍도 UTF-16 그대로
  }
  flush();
  return out;
}

export const quote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
// 비ASCII·특수문자가 섞일 수 있는 인자는 LITERAL+ 로 보낸다.
export const literal = (s) => ({ literal: typeof s === 'string' ? enc.encode(s) : s });

export class ImapClient {
  constructor(sock) { this.sock = sock; this.seq = 0; this.capabilities = new Set(); }

  static async connect(host, port = 993) {
    const raw = await openTls(host, port);
    const client = new ImapClient(new LineSocket(raw));
    const greeting = await client.readResponse();
    if (!/^\* (OK|PREAUTH)/i.test(greeting.text)) throw new ImapError('메일 서버가 응답하지 않습니다.', 'mail_server_unavailable', 502);
    return client;
  }

  // 한 줄 + 뒤따르는 리터럴들을 읽어 { text(리터럴 자리는 \u0001n\u0001), literals } 로.
  async readResponse() {
    const literals = [];
    let text = '';
    for (;;) {
      const line = utf8.decode(await this.sock.line());
      const m = /\{(\d+)\+?\}$/.exec(line);
      if (!m) { text += line; break; }
      text += line.slice(0, m.index) + LIT + literals.length + LIT;
      literals.push(await this.sock.bytes(Number(m[1])));
    }
    return { text, literals };
  }

  // parts: 문자열 또는 {literal:Uint8Array}. 결과 { status, text, untagged:[토큰배열] }
  async command(...parts) {
    this.seq += 1;
    const tag = `W${this.seq}`;
    const chunks = [enc.encode(`${tag} `)];
    for (const p of parts) {
      if (p && p.literal) chunks.push(enc.encode(`{${p.literal.length}+}\r\n`), p.literal);
      else chunks.push(enc.encode(String(p)));
    }
    chunks.push(enc.encode('\r\n'));
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const buf = new Uint8Array(total);
    let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
    await this.sock.write(buf);

    const untagged = [];
    for (;;) {
      const res = await this.readResponse();
      if (res.text.startsWith(`${tag} `)) {
        const rest = res.text.slice(tag.length + 1);
        const status = rest.split(' ')[0].toUpperCase();
        return { status, text: rest.slice(status.length + 1), untagged };
      }
      if (res.text.startsWith('* ')) {
        const tokens = tokenize(res.text.slice(2), res.literals);
        if (String(tokens[0]).toUpperCase() === 'CAPABILITY') tokens.slice(1).forEach((c) => this.capabilities.add(String(c).toUpperCase()));
        untagged.push(tokens);
      }
      // '+ ' 이어 보내기 요청은 LITERAL+ 를 쓰므로 오지 않는다. 오면 무시.
    }
  }

  async ok(...parts) {
    const res = await this.command(...parts);
    if (res.status !== 'OK') throw new ImapError(res.text || '메일 서버가 요청을 거절했습니다.', 'mail_command_failed', 502);
    return res;
  }

  async login(user, password) {
    const res = await this.command('LOGIN ', literal(user), ' ', literal(password));
    if (res.status !== 'OK') throw new ImapError('메일 아이디 또는 비밀번호가 맞지 않습니다.', 'mail_auth_failed', 400);
    const cap = /\[CAPABILITY ([^\]]+)\]/i.exec(res.text);
    if (cap) cap[1].split(' ').forEach((c) => this.capabilities.add(c.toUpperCase()));
    return res;
  }

  async logout() {
    try { await Promise.race([this.command('LOGOUT'), new Promise((r) => setTimeout(r, 1500))]); } catch { /* 무시 */ }
    await this.sock.close();
  }

  async select(mailbox, readOnly = false) {
    const res = await this.ok(readOnly ? 'EXAMINE ' : 'SELECT ', quote(encodeMailboxName(mailbox)));
    const info = { exists: 0, uidNext: 0, uidValidity: 0 };
    for (const t of res.untagged) {
      if (String(t[1]).toUpperCase() === 'EXISTS') info.exists = Number(t[0]);
      if (String(t[0]).toUpperCase() === 'OK' && Array.isArray(t)) {
        const s = t.slice(1).join(' ');
        const nx = /\[UIDNEXT (\d+)\]/i.exec(s); if (nx) info.uidNext = Number(nx[1]);
        const uv = /\[UIDVALIDITY (\d+)\]/i.exec(s); if (uv) info.uidValidity = Number(uv[1]);
      }
    }
    return info;
  }

  async list() {
    const res = await this.ok('LIST "" "*"');
    return res.untagged.filter((t) => String(t[0]).toUpperCase() === 'LIST').map((t) => ({
      flags: (t[1] || []).map((f) => String(f)),
      delimiter: t[2],
      path: decodeMailboxName(String(t[3])),
    }));
  }

  async status(mailbox, items = 'MESSAGES UNSEEN UIDNEXT UIDVALIDITY') {
    const res = await this.ok('STATUS ', quote(encodeMailboxName(mailbox)), ` (${items})`);
    const row = res.untagged.find((t) => String(t[0]).toUpperCase() === 'STATUS');
    const out = {};
    const list = row?.[2] || [];
    for (let k = 0; k + 1 < list.length; k += 2) out[String(list[k]).toLowerCase()] = Number(list[k + 1]);
    return out;
  }

  // 정렬된 UID 목록(최신 먼저). criteria 는 command parts 배열.
  async sortUids(criteria = ['ALL']) {
    if (this.capabilities.has('SORT')) {
      const res = await this.command('UID SORT (REVERSE ARRIVAL) UTF-8 ', ...criteria);
      if (res.status === 'OK') {
        const row = res.untagged.find((t) => String(t[0]).toUpperCase() === 'SORT');
        return (row || []).slice(1).map(Number).filter(Boolean);
      }
    }
    const res = await this.ok('UID SEARCH CHARSET UTF-8 ', ...criteria);
    const row = res.untagged.find((t) => String(t[0]).toUpperCase() === 'SEARCH');
    return (row || []).slice(1).map(Number).filter(Boolean).sort((a, b) => b - a);
  }

  // UID FETCH → [{uid, ...fetchObject}] (요청 순서와 무관하므로 호출 쪽에서 다시 정렬)
  async fetch(uidSet, items) {
    const res = await this.ok(`UID FETCH ${uidSet} (${items})`);
    return res.untagged
      .filter((t) => String(t[1]).toUpperCase() === 'FETCH')
      .map((t) => { const o = fetchObject(t[2] || []); o.UID = Number(o.UID); return o; });
  }

  store(uidSet, op, flags) { return this.ok(`UID STORE ${uidSet} ${op}FLAGS.SILENT (${flags})`); }

  async move(uidSet, target) {
    if (this.capabilities.has('MOVE')) return this.ok(`UID MOVE ${uidSet} `, quote(encodeMailboxName(target)));
    await this.ok(`UID COPY ${uidSet} `, quote(encodeMailboxName(target)));
    await this.store(uidSet, '+', '\\Deleted');
    return this.ok(`UID EXPUNGE ${uidSet}`);
  }

  async append(mailbox, bytes, flags = '\\Seen') {
    return this.ok('APPEND ', quote(encodeMailboxName(mailbox)), ` (${flags}) `, literal(bytes));
  }

  async quota() {
    if (!this.capabilities.has('QUOTA')) return null;
    const res = await this.command('GETQUOTAROOT INBOX');
    if (res.status !== 'OK') return null;
    const row = res.untagged.find((t) => String(t[0]).toUpperCase() === 'QUOTA');
    const list = row?.[2] || [];
    for (let k = 0; k + 2 < list.length; k += 3) {
      if (String(list[k]).toUpperCase() === 'STORAGE') return { usedKb: Number(list[k + 1]), limitKb: Number(list[k + 2]) };
    }
    return null;
  }
}
