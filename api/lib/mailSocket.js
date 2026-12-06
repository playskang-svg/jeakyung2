// 메일 서버(IMAP 993·SMTP 465)와 TLS 로 바로 붙는 소켓. Worker 에서는 cloudflare:sockets 를 쓰고,
// 테스트(node)에서는 globalThis.__mailSocketFactory(host, port) 로 바꿔 끼운다.
// 반환: { readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>, close() }
export async function openTls(host, port) {
  if (typeof globalThis.__mailSocketFactory === 'function') return globalThis.__mailSocketFactory(host, port);
  const { connect } = await import('cloudflare:sockets');
  const socket = connect({ hostname: host, port }, { secureTransport: 'on', allowHalfOpen: false });
  await socket.opened;
  return { readable: socket.readable, writable: socket.writable, close: () => socket.close().catch(() => {}) };
}

const enc = new TextEncoder();
const concat = (a, b) => {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0); out.set(b, a.length);
  return out;
};

// 줄(CRLF) 단위와 바이트 수 단위로 읽는 도우미. timeoutMs 안에 응답이 없으면 끊는다.
export class LineSocket {
  constructor(raw, { timeoutMs = 25_000 } = {}) {
    this.raw = raw;
    this.reader = raw.readable.getReader();
    this.writer = raw.writable.getWriter();
    this.buf = new Uint8Array(0);
    this.timeoutMs = timeoutMs;
  }

  async fill() {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('mail_timeout'), { code: 'mail_timeout' })), this.timeoutMs); });
    try {
      const { value, done } = await Promise.race([this.reader.read(), timeout]);
      if (done) throw Object.assign(new Error('mail_connection_closed'), { code: 'mail_connection_closed' });
      this.buf = concat(this.buf, value);
    } finally { clearTimeout(timer); }
  }

  // CRLF 앞까지의 바이트를 돌려준다.
  async line() {
    let from = 0;
    for (;;) {
      for (let i = from; i < this.buf.length - 1; i += 1) {
        if (this.buf[i] === 13 && this.buf[i + 1] === 10) {
          const out = this.buf.slice(0, i);
          this.buf = this.buf.slice(i + 2);
          return out;
        }
      }
      from = Math.max(0, this.buf.length - 1);
      await this.fill();
    }
  }

  async bytes(n) {
    while (this.buf.length < n) await this.fill();
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }

  async write(data) {
    await this.writer.write(typeof data === 'string' ? enc.encode(data) : data);
  }

  async close() {
    try { this.reader.releaseLock(); } catch { /* 무시 */ }
    try { this.writer.releaseLock(); } catch { /* 무시 */ }
    try { await this.raw.close(); } catch { /* 무시 */ }
  }
}
