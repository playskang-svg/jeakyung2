// supabase-js Realtime 호환 채널 부분집합 (Cloudflare Durable Object PresenceHub 용 WebSocket 클라이언트).
//
// 지원: supabase.channel(name) → createChannel(name, opts)
//   .on('presence', {event:'sync'|'join'|'leave'}, cb)
//   .on('postgres_changes', {event, table, filter:'col=eq.val'}, cb)   ← chat_messages, groupware_notifications
//   .subscribe(cb) / .track(payload) / .untrack() / .presenceState() / .unsubscribe()   + removeChannel(ch)
// 미지원(원본 코드에서 쓰지 않음): broadcast 송신(send 는 'error' 반환).
//
// 모든 채널이 WebSocket 하나를 공유한다(채널이 하나도 없으면 닫는다).
// 서버가 신원을 정한다: track() 페이로드는 서버에 보내지 않고, 접속자 명단의 user_id/name/department 는 세션에서 나온 값이다.
// postgres_changes 는 서버가 "내 것"만 보내 준다(받는 사람 본인의 chat_messages, 본인 알림). filter 는 클라이언트에서 한 번 더 거른다.
//
// 인증 토큰: configureRealtime({ getToken }) 또는 createChannel(name, { getToken, apiBase }) 로 알려 준다.
//   getToken: () => string | Promise<string>   (세션 토큰 원문)   apiBase: 기본 '/api/gw' (절대 URL 도 가능)

const cfg = { getToken: null, apiBase: '/api/gw' };
export function configureRealtime(opts = {}) {
  if (opts.getToken) cfg.getToken = opts.getToken;
  if (opts.apiBase) cfg.apiBase = opts.apiBase;
}

const PING_MS = 55_000;
const DEAD_MS = 150_000;
const channels = new Set();
let ws = null;
let open = false;
let connecting = false;
let retry = 0;
let reconnectTimer = null;
let closeTimer = null;
let pingTimer = null;
let lastRx = 0;
let myId = null;
let presenceUsers = null; // 서버가 마지막으로 보낸 접속자 목록 [{user_id,name,department,online_at}], 연결 전엔 null
const presenceWaiters = new Set();

function wsUrl() {
  const u = new URL(`${cfg.apiBase.replace(/\/$/, '')}/ws/hub`, typeof location !== 'undefined' ? location.href : undefined);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

const send = (obj) => { if (ws && open) ws.send(JSON.stringify(obj)); };
const wantsPresence = () => [...channels].some((c) => c._presence.length);

function parseFilter(f) {
  const m = /^(\w+)=eq\.(.*)$/.exec(f || '');
  return m ? { col: m[1], val: m[2] } : null;
}

function dispatchPg(msg) {
  const rec = msg.new ?? msg.old ?? {};
  for (const ch of channels) {
    for (const l of ch._pg) {
      if (l.table && l.table !== msg.table) continue;
      if (l.event !== '*' && l.event !== msg.event) continue;
      const f = parseFilter(l.filter);
      if (f && rec[f.col] !== undefined && String(rec[f.col]) !== f.val) continue;
      try {
        l.cb({ schema: 'public', table: msg.table, commit_timestamp: new Date().toISOString(), eventType: msg.event, new: msg.new ?? {}, old: msg.old ?? {}, errors: null });
      } catch (e) { console.error('realtime listener', e); }
    }
  }
}

function dispatchPresence(users) {
  presenceUsers = users;
  presenceWaiters.forEach((fn) => fn());
  for (const ch of channels) {
    if (!ch._presence.length) continue;
    const prev = ch._state;
    const next = {};
    for (const u of users) next[u.user_id] = [u];
    ch._state = next;
    for (const l of ch._presence) {
      try {
        if (l.event === 'sync') l.cb();
        else if (l.event === 'join') for (const k of Object.keys(next)) { if (!prev[k]) l.cb({ key: k, newPresences: next[k], currentPresences: next[k] }); }
        else if (l.event === 'leave') for (const k of Object.keys(prev)) { if (!next[k]) l.cb({ key: k, leftPresences: prev[k], currentPresences: [] }); }
      } catch (e) { console.error('realtime listener', e); }
    }
  }
}

function onReady() {
  open = true;
  retry = 0;
  if (wantsPresence()) send({ t: 'sub' });
  if ([...channels].some((c) => c._tracked)) send({ t: 'track' });
  for (const ch of channels) ch._notify('SUBSCRIBED');
  clearInterval(pingTimer);
  pingTimer = setInterval(() => {
    if (!ws || !open) return;
    if (Date.now() - lastRx > DEAD_MS) { try { ws.close(); } catch { /* 이미 닫힘 */ } return; }
    try { ws.send('ping'); } catch { /* onclose 가 처리 */ }
  }, PING_MS);
}

function scheduleReconnect() {
  if (reconnectTimer || !channels.size) return;
  const wait = Math.min(30_000, 1000 * 2 ** retry++) * (0.7 + Math.random() * 0.6);
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, wait);
}

async function connect() {
  if (ws || connecting || !channels.size) return;
  connecting = true;
  let token = null;
  try { token = await cfg.getToken?.(); } catch { /* 아래에서 처리 */ }
  connecting = false;
  if (!channels.size || ws) return;
  if (!token) { for (const ch of channels) ch._notify('CHANNEL_ERROR'); scheduleReconnect(); return; }

  // 토큰은 URL 이 아니라 Sec-WebSocket-Protocol 로 보낸다(접속 로그에 남지 않게).
  const sock = new WebSocket(wsUrl(), ['gw.v1', `tk.${token}`]);
  ws = sock;
  lastRx = Date.now();
  sock.onmessage = (ev) => {
    lastRx = Date.now();
    if (typeof ev.data !== 'string' || ev.data === 'pong') return;
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.t === 'ready') { myId = msg.uid || null; onReady(); }
    else if (msg.t === 'presence') dispatchPresence(msg.users || []);
    else if (msg.t === 'pg') dispatchPg(msg);
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null; open = false; presenceUsers = null;
    clearInterval(pingTimer);
    for (const ch of channels) ch._notify('CLOSED');
    scheduleReconnect();
  };
  sock.onerror = () => { /* 이어서 onclose 가 온다 */ };
}

function shutdown() {
  clearTimeout(reconnectTimer); reconnectTimer = null;
  clearInterval(pingTimer);
  const s = ws; ws = null; open = false; presenceUsers = null; myId = null; retry = 0;
  if (s) { s.onclose = null; try { s.close(1000); } catch { /* 이미 닫힘 */ } }
}

function release() {
  if (channels.size) return;
  // React StrictMode/화면 전환으로 곧바로 다시 구독하는 경우 소켓을 닫았다 열지 않도록 잠시 기다린다.
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => { if (!channels.size) shutdown(); }, 1500);
}

export function createChannel(name, opts = {}) {
  if (opts.getToken || opts.apiBase) configureRealtime(opts);
  const ch = {
    topic: name,
    _presence: [], _pg: [], _state: {}, _tracked: null, _cb: null, _subscribed: false,
    on(type, filter = {}, cb) {
      if (type === 'presence') ch._presence.push({ event: filter.event || 'sync', cb });
      else if (type === 'postgres_changes') ch._pg.push({ event: filter.event || '*', table: filter.table, filter: filter.filter, cb });
      // 'broadcast' 는 서버 쪽 지원이 없어 등록만 받고 호출되지 않는다.
      return ch;
    },
    subscribe(cb) {
      ch._cb = cb || null;
      channels.add(ch);
      clearTimeout(closeTimer);
      if (open) { if (ch._presence.length) send({ t: 'sub' }); ch._notify('SUBSCRIBED'); }
      else connect();
      return ch;
    },
    _notify(status) {
      if (status === 'SUBSCRIBED') { if (ch._subscribed) return; ch._subscribed = true; } else ch._subscribed = false;
      try { ch._cb?.(status); } catch (e) { console.error('realtime subscribe cb', e); }
    },
    async track(payload) { ch._tracked = payload ?? {}; send({ t: 'track' }); return 'ok'; },
    async untrack() {
      ch._tracked = null;
      if (![...channels].some((c) => c._tracked)) send({ t: 'untrack' });
      return 'ok';
    },
    presenceState() { return ch._state; },
    async send() { return 'error'; },
    async unsubscribe() {
      channels.delete(ch);
      ch._subscribed = false;
      if (open && !wantsPresence()) send({ t: 'unsub' });
      release();
      return 'ok';
    },
  };
  return ch;
}

export const removeChannel = (ch) => (ch ? ch.unsubscribe() : Promise.resolve('ok'));

// 로그아웃 때 부른다: 모든 채널을 버리고 소켓을 닫는다.
export function closeRealtime() {
  channels.clear();
  internal = null;
  clearTimeout(closeTimer);
  shutdown();
}

// ----- 접속 현황 도우미(presenceService 용) -----
// 화면 어디에서도 usePresence 를 쓰지 않아도, 로그인한 동안 소켓 하나를 열어 두어 서버가 "접속 중"을 알게 한다.
let internal = null;
export function ensurePresence() {
  if (!internal) internal = createChannel('presence-internal').on('presence', { event: 'sync' }, () => {}).subscribe();
  return internal;
}
export const isRealtimeOpen = () => open;
export const realtimeUserId = () => myId; // 서버가 세션에서 확인한 내 id
// 마지막 접속자 목록. 아직 받은 적이 없으면 ms 동안 기다리고, 그래도 없으면 null.
export function getPresenceUsers(ms = 2500) {
  if (presenceUsers) return Promise.resolve(presenceUsers);
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); presenceWaiters.delete(done); resolve(presenceUsers); };
    const t = setTimeout(done, ms);
    presenceWaiters.add(done);
  });
}
