// 실시간 검증 (로컬 wrangler dev + Durable Object). 실행(저장소 루트에서, 상태는 .wrangler/state-realtime 에만 쓴다):
//   P=.wrangler/state-realtime; node scripts/realtime-test/seed.mjs
//   for f in d1/migrations/0001_core.sql d1/migrations/0010_identity.sql d1/migrations/0400_realtime.sql d1/migrations/0503_chat_attachments.sql d1/migrations/0504_chat_drive_archive.sql d1/migrations/0505_chat_rooms.sql scripts/realtime-test/seed.sql; do wrangler d1 execute DB --local --persist-to $P --file $f; done
//   wrangler dev -c scripts/realtime-test/wrangler.test.jsonc --persist-to $P --port 8799 --ip 127.0.0.1 &   (ai 바인딩 없는 테스트 전용 설정)
//   node scripts/realtime-test/verify.mjs
import http from 'node:http';
import fs from 'node:fs';
const BASE = 'http://127.0.0.1:8799';
const T = JSON.parse(fs.readFileSync(new URL('./tokens.json', import.meta.url)));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(50); } return false; };

// 1) auth rejection at HTTP level
function upgradeStatus(token, mode) {
  return new Promise((resolve) => {
    const headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64') };
    let path = '/api/gw/ws/hub';
    if (token && mode === 'proto') headers['Sec-WebSocket-Protocol'] = 'gw.v1, tk.' + token;
    if (token && mode === 'query') path += '?token=' + token;
    const req = http.request(BASE + path, { headers });
    req.on('response', (res) => resolve(res.statusCode));
    req.on('upgrade', (res, sock) => { sock.destroy(); resolve(res.statusCode); });
    req.on('error', () => resolve('err'));
    req.end();
  });
}
ok(await upgradeStatus(null) === 401, 'no token -> 401');
ok(await upgradeStatus('nope', 'proto') === 401, 'bad token -> 401');
ok(await upgradeStatus(T.expired, 'proto') === 401, 'expired session -> 401');
ok(await upgradeStatus(T.pending, 'proto') === 403, 'unapproved member -> 403');
ok(await upgradeStatus(T.alice, 'proto') === 101, 'valid token (subprotocol) -> 101');
ok(await upgradeStatus(T.alice, 'query') === 101, 'valid token (query) -> 101');
const plain = await fetch(BASE + '/api/gw/ws/hub', { headers: { Authorization: 'Bearer ' + T.alice } });
ok(plain.status === 426, 'no Upgrade header -> 426');

// 2) client lib, one module instance per user
const load = async (tag, token) => {
  const m = await import(new URL('../../source/src/groupware/lib/realtime.js?' + tag, import.meta.url));
  m.configureRealtime({ getToken: () => token, apiBase: BASE + '/api/gw' });
  return m;
};
const alice = await load('a', T.alice), bob = await load('b', T.bob);
const events = { a: [], b: [], an: [], bn: [] };
const mk = (m, who, uid) => {
  const ch = m.createChannel('online-users');
  const status = [];
  ch.on('presence', { event: 'sync' }, () => {});
  ch.subscribe((s) => status.push(s));
  m.createChannel('chat:' + uid).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, (p) => events[who].push(p.new)).subscribe();
  m.createChannel('n:' + uid).on('postgres_changes', { event: '*', schema: 'public', table: 'groupware_notifications', filter: 'user_id=eq.' + uid }, (p) => events[who + 'n'].push(p.new)).subscribe();
  return { ch, status };
};
const A = mk(alice, 'a', 'ua');
ok(await until(() => A.status.includes('SUBSCRIBED')), 'alice SUBSCRIBED');
await A.ch.track({ user_id: 'FAKE', name: 'hacker' });
const B = mk(bob, 'b', 'ub');
ok(await until(() => B.status.includes('SUBSCRIBED')), 'bob SUBSCRIBED');
await B.ch.track({});
ok(await until(() => Object.keys(A.ch.presenceState()).length === 2), 'alice sees 2 online (presence sync)');
const names = Object.values(A.ch.presenceState()).map((l) => l[0].name).sort();
ok(names.length === 2 && !names.includes('hacker'), 'names set by server, client payload ignored: ' + names.join(','));
ok(!Object.keys(A.ch.presenceState()).includes('FAKE'), 'spoofed user_id ignored');

// 3) chat: REST persist + push to receiver
const rpc = async (tok, name, body) => (await fetch(BASE + '/api/gw/rpc/' + name, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, tok ? { Authorization: 'Bearer ' + tok } : {}), body: JSON.stringify(body) })).json();
const room = (await rpc(T.alice, 'chat_open_direct', { p_user_id: 'ub' })).data;
ok(room?.kind === 'direct', 'alice opens a direct room with bob');
const sent = await rpc(T.alice, 'chat_send_message', { p_room_id: room.id, p_content: 'hello bob' });
ok(sent.data?.sender_id === 'ua' && sent.data.room_id === room.id, 'send persisted, sender = session user');
ok(await until(() => events.b.length === 1 && events.b[0].content === 'hello bob'), 'bob receives new message over WebSocket');
ok(events.a.length === 0, 'sender gets no push');
ok((await rpc(T.alice, 'chat_open_direct', { p_user_id: 'up' })).error?.code === 'receiver_not_found', 'room with unapproved member rejected');
ok((await rpc(T.alice, 'chat_open_direct', { p_user_id: 'ua' })).error?.code === 'invalid_receiver', 'room with self rejected');
ok((await rpc(T.pending, 'chat_send_message', { p_room_id: room.id, p_content: 'x' })).error?.code === 'forbidden', 'unapproved sender rejected');
ok((await rpc(null, 'chat_send_message', { p_room_id: room.id, p_content: 'x' })).error?.code === 'not_authenticated', 'anonymous send rejected');
ok((await rpc(T.alice, 'chat_send_message', { p_room_id: room.id, p_content: 'a'.repeat(2001) })).error?.code === 'message_too_long', '>2000 chars rejected');
const hist = await rpc(T.bob, 'chat_get_history', { p_room_id: room.id, p_limit: 50 });
ok(hist.data?.length === 1 && hist.data[0].content === 'hello bob', 'bob reads history');
ok((await rpc(T.admin, 'chat_get_history', { p_room_id: room.id })).error?.code === 'room_not_found', 'third party (admin) cannot read alice-bob room');
ok((await rpc(T.bob, 'chat_unread_total', {})).data === 1, 'bob has 1 unread');
await rpc(T.bob, 'chat_mark_read', { p_room_id: room.id });
ok((await rpc(T.bob, 'chat_unread_total', {})).data === 0, 'bob reads the room');

// 4) notification push
const r1 = await (await fetch(BASE + '/__notify?uid=ub')).json();
ok(r1.n === 1 && await until(() => events.bn.length === 1 && events.bn[0].user_id === 'ub'), 'notify(ub) reaches bob notifications channel');
ok(events.an.length === 0, 'alice does not get bob notification');

// 5) presence rpcs
const online = await rpc(T.alice, 'get_online_profiles', {});
ok(online.data?.length === 2 && online.data[0].is_me && online.data[0].profile_id === 'ua', 'get_online_profiles (me first)');
ok((await rpc(T.alice, 'get_member_login_summary', {})).error?.code === 'forbidden', 'employee cannot read login summary');
const sum = await rpc(T.admin, 'get_member_login_summary', {});
ok(sum.data?.find((r) => r.profile_id === 'ua')?.is_online === true && sum.data.find((r) => r.profile_id === 'ub').is_online, 'admin summary shows online');
ok((await rpc(T.admin, 'get_member_login_events', { p_profile_id: 'ua' })).data.length >= 1, 'admin reads login events');
ok((await rpc(T.alice, 'get_member_login_events', { p_profile_id: 'ua' })).error?.code === 'forbidden', 'employee cannot read login events');
ok((await rpc(T.alice, 'touch_presence', { p_user_agent: 'x' })).error === undefined, 'touch_presence ok');

// 6) leave
await bob.closeRealtime();
ok(await until(() => Object.keys(A.ch.presenceState()).length === 1), 'after bob leaves, alice presence drops to 1');
await alice.closeRealtime();
console.log(fails ? '\n' + fails + ' FAILED' : '\nALL PASSED');
process.exit(fails ? 1 : 0);
