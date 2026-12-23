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

// 줄(CRLF) 단위와 바이트 수 단위로 읽는 도우미. timeoutMs 안에 응답이 없으면 끊는다.
// 청크 배열로 모아 O(N) 으로 읽어 대용량 메일·첨부에서도 메모리/CPU 낭비가 없다.
export class LineSocket {
  constructor(raw, { timeoutMs = 25_000 } = {}) {
    this.raw = raw;
    this.reader = raw.readable.getReader();
    this.writer = raw.writable.getWriter();
    this.chunks = [];
    this.offset = 0; // 첫 청크 안의 읽기 위치
    this.total = 0;  // 아직 소비하지 않은 전체 바이트 수
    this.timeoutMs = timeoutMs;
  }

  async fill() {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('mail_timeout'), { code: 'mail_timeout' })), this.timeoutMs); });
    try {
      const { value, done } = await Promise.race([this.reader.read(), timeout]);
      if (done) throw Object.assign(new Error('mail_connection_closed'), { code: 'mail_connection_closed' });
      if (value && value.length) {
        this.chunks.push(value);
        this.total += value.length;
      }
    } finally { clearTimeout(timer); }
  }

  // 앞쪽 n 바이트를 하나의 Uint8Array 로 꺼낸다.
  _consume(n) {
    if (n === 0) return new Uint8Array(0);
    const first = this.chunks[0];
    const firstAvail = first.length - this.offset;
    if (n <= firstAvail) {
      const out = first.slice(this.offset, this.offset + n);
      this.offset += n;
      this.total -= n;
      if (this.offset >= first.length) { this.chunks.shift(); this.offset = 0; }
      return out;
    }
    const out = new Uint8Array(n);
    let pos = 0;
    while (pos < n) {
      const c = this.chunks[0];
      const avail = c.length - this.offset;
      const take = Math.min(avail, n - pos);
      out.set(c.subarray(this.offset, this.offset + take), pos);
      pos += take;
      this.offset += take;
      this.total -= take;
      if (this.offset >= c.length) { this.chunks.shift(); this.offset = 0; }
    }
    return out;
  }

  _skip(n) {
    let left = n;
    while (left > 0) {
      const c = this.chunks[0];
      const avail = c.length - this.offset;
      const take = Math.min(avail, left);
      left -= take;
      this.offset += take;
      this.total -= take;
      if (this.offset >= c.length) { this.chunks.shift(); this.offset = 0; }
    }
  }

  // CRLF 앞까지의 바이트를 돌려준다.
  async line() {
    let scanned = 0;
    let prevCR = false;
    for (;;) {
      let pos = 0;
      for (let ci = 0; ci < this.chunks.length; ci += 1) {
        const c = this.chunks[ci];
        const start = ci === 0 ? this.offset : 0;
        const len = c.length - start;
        if (pos + len <= scanned) { pos += len; continue; }
        const begin = start + Math.max(0, scanned - pos);
        for (let i = begin; i < c.length; i += 1) {
          const b = c[i];
          if (prevCR && b === 10) {
            const lineLen = pos + (i - start) - 1;
            const out = this._consume(lineLen);
            this._skip(2);
            return out;
          }
          prevCR = b === 13;
        }
        pos += len;
        scanned = pos;
      }
      await this.fill();
    }
  }

  async bytes(n) {
    while (this.total < n) await this.fill();
    return this._consume(n);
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
