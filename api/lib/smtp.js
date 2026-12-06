// SMTP 보내기(465, 처음부터 TLS). 인증: AUTH PLAIN.
import { LineSocket, openTls } from './mailSocket.js';
import { bytesToBase64 } from './mime.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

export class SmtpError extends Error {
  constructor(message, code, status = 502) { super(message); this.code = code; this.status = status; }
}

async function reply(sock) {
  let code = 0; const lines = [];
  for (;;) {
    const line = dec.decode(await sock.line());
    lines.push(line);
    code = Number(line.slice(0, 3));
    if (line[3] !== '-') break;
  }
  return { code, text: lines.join('\n') };
}

async function expect(sock, cmd, okCodes, failMessage, failCode = 'smtp_failed') {
  if (cmd != null) await sock.write(`${cmd}\r\n`);
  const r = await reply(sock);
  if (!okCodes.includes(r.code)) throw new SmtpError(`${failMessage} (${r.code} ${r.text.slice(4, 160)})`, failCode);
  return r;
}

// 본문의 줄 머리 '.' 를 '..' 로(점 채우기), 끝에 CRLF.CRLF
function dotStuff(raw) {
  const out = [];
  let lineStart = true;
  for (let i = 0; i < raw.length; i += 1) {
    const b = raw[i];
    if (lineStart && b === 46) out.push(46);
    out.push(b);
    lineStart = b === 10;
  }
  if (!(raw[raw.length - 2] === 13 && raw[raw.length - 1] === 10)) out.push(13, 10);
  out.push(46, 13, 10);
  return new Uint8Array(out);
}

// { host, port, user, password, from, recipients[], raw:Uint8Array }
export async function sendMail({ host, port = 465, user, password, from, recipients, raw }) {
  const sock = new LineSocket(await openTls(host, port), { timeoutMs: 40_000 });
  try {
    await expect(sock, null, [220], '메일 서버에 연결하지 못했습니다.');
    await expect(sock, 'EHLO jeakyung.com', [250], '메일 서버 인사에 실패했습니다.');
    const token = bytesToBase64(enc.encode(`\u0000${user}\u0000${password}`));
    await expect(sock, `AUTH PLAIN ${token}`, [235], '메일 보내기 로그인에 실패했습니다.', 'mail_auth_failed');
    await expect(sock, `MAIL FROM:<${from}>`, [250], '보내는 사람 주소가 거부됐습니다.');
    const rejected = [];
    for (const to of recipients) {
      await sock.write(`RCPT TO:<${to}>\r\n`);
      const r = await reply(sock);
      if (![250, 251].includes(r.code)) rejected.push(to);
    }
    if (rejected.length === recipients.length) throw new SmtpError(`받는 사람 주소가 모두 거부됐습니다: ${rejected.join(', ')}`, 'smtp_rejected', 400);
    await expect(sock, 'DATA', [354], '본문 보내기를 시작하지 못했습니다.');
    await sock.write(dotStuff(raw));
    await expect(sock, null, [250], '메일 서버가 메일을 받지 않았습니다.');
    try { await sock.write('QUIT\r\n'); } catch { /* 무시 */ }
    return { rejected };
  } finally {
    await sock.close();
  }
}
