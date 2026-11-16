// PresenceHub: 접속자(Presence) + 사용자별 실시간 푸시(채팅/알림) 허브. 인스턴스 하나(idFromName('main'))를 쓴다.
// Hibernation API: 소켓이 유휴면 DO 가 메모리에서 내려가 요금/CPU 가 들지 않는다. 상태는 소켓 attachment 에만 둔다.
// 신원(uid/name/dept)은 Worker(routes/realtime.js)가 세션 토큰으로 확인해 내부 헤더로 넘긴다 — 클라이언트 값은 믿지 않는다.
import { touchPresenceRow } from './presence-db.js';

const MAX_SOCKETS_PER_USER = 5;
const MAX_MSG_BYTES = 4096;

export class PresenceHub {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    // 클라이언트 keepalive 'ping' 에는 DO 를 깨우지 않고 'pong' 으로 바로 답한다.
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/ws' && request.headers.get('Upgrade') === 'websocket') return this.accept(request);
    if (pathname === '/online') return Response.json(this.online());
    if (pathname === '/push' && request.method === 'POST') {
      const { userId, table, event, new: rec, old } = await request.json();
      return Response.json({ delivered: this.push(userId, { t: 'pg', table, event, new: rec ?? null, old: old ?? null }) });
    }
    return new Response('not found', { status: 404 });
  }

  accept(request) {
    const uid = request.headers.get('X-Gw-Uid');
    if (!uid) return new Response('unauthorized', { status: 401 });
    const mine = this.sockets().filter((w) => w.deserializeAttachment()?.uid === uid);
    // 한 사용자가 소켓을 너무 많이 열면 가장 오래된 것부터 닫는다.
    while (mine.length >= MAX_SOCKETS_PER_USER) mine.shift().close(4008, 'too many connections');

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.state.acceptWebSocket(server);
    server.serializeAttachment({
      uid,
      name: decodeURIComponent(request.headers.get('X-Gw-Name') || ''),
      dept: decodeURIComponent(request.headers.get('X-Gw-Dept') || ''),
      at: new Date().toISOString(),
      present: true, // 접속 즉시 명단에 오른다(서버가 신원을 정하므로 track 페이로드는 쓰지 않는다)
      sub: false,
    });
    server.send(JSON.stringify({ t: 'ready', uid }));
    this.broadcastPresence();
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'gw.v1' } });
  }

  sockets(except) { return this.state.getWebSockets().filter((w) => w !== except && w.readyState === 1); }

  // 사용자별 1건(여러 탭이면 가장 먼저 접속한 시각). track/untrack 으로 present=false 면 명단에서 뺀다.
  online(except) {
    const m = new Map();
    for (const w of this.sockets(except)) {
      const a = w.deserializeAttachment();
      if (!a?.present) continue;
      const cur = m.get(a.uid);
      if (!cur || a.at < cur.online_at) m.set(a.uid, { user_id: a.uid, name: a.name, department: a.dept, online_at: a.at });
    }
    return [...m.values()];
  }

  broadcastPresence(except) {
    const msg = JSON.stringify({ t: 'presence', users: this.online(except) });
    for (const w of this.sockets(except)) {
      if (w.deserializeAttachment()?.sub) { try { w.send(msg); } catch { /* 닫히는 중 */ } }
    }
  }

  push(userId, payload) {
    const msg = JSON.stringify(payload);
    let n = 0;
    for (const w of this.sockets()) {
      if (w.deserializeAttachment()?.uid !== userId) continue;
      try { w.send(msg); n++; } catch { /* 닫히는 중 */ }
    }
    return n;
  }

  webSocketMessage(ws, data) {
    if (typeof data !== 'string' || data.length > MAX_MSG_BYTES) return;
    let m; try { m = JSON.parse(data); } catch { return; }
    const a = ws.deserializeAttachment();
    if (!a) return;
    if (m.t === 'sub') { a.sub = true; ws.serializeAttachment(a); ws.send(JSON.stringify({ t: 'presence', users: this.online() })); }
    else if (m.t === 'unsub') { a.sub = false; ws.serializeAttachment(a); }
    else if (m.t === 'track' || m.t === 'untrack') { a.present = m.t === 'track'; ws.serializeAttachment(a); this.broadcastPresence(); }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code === 1005 ? 1000 : code, reason); } catch { /* 이미 닫힘 */ }
    await this.afterLeave(ws);
  }

  async webSocketError(ws) { await this.afterLeave(ws); }

  async afterLeave(ws) {
    const a = ws.deserializeAttachment();
    this.broadcastPresence(ws);
    // 그 사용자의 마지막 소켓이 닫힐 때만 "마지막 접속" 한 번 기록한다.
    if (a?.uid && !this.sockets(ws).some((w) => w.deserializeAttachment()?.uid === a.uid)) {
      try { await touchPresenceRow(this.env, a.uid, null, true); } catch (e) { console.error('presence leave', e?.message); }
    }
  }
}
