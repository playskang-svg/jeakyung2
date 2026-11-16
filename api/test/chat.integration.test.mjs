// 재경톡: 대화방(1:1·그룹), 글·첨부 보내기, 권한, 안 읽은 수, 30일 정리. 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv } from './d1shim.mjs';
import { getRpc } from '../lib/rpc.js';
import { createRouter } from '../lib/router.js';
import { purgeOldChat } from '../lib/chatFiles.js';
import { register } from '../routes/chat.js';

const root = new URL('../../d1/migrations/', import.meta.url);
const env = createEnv(['0001_core.sql', '0010_identity.sql', '0400_realtime.sql', '0503_chat_attachments.sql', '0504_chat_drive_archive.sql', '0505_chat_rooms.sql'].map((f) => new URL(f, root)));
const pushes = [];
env.PRESENCE_HUB = { idFromName: () => 'x', get: () => ({ fetch: async (_url, init) => { pushes.push(JSON.parse(init.body)); return Response.json({ delivered: 1 }); } }) };
const exec = (sql, ...a) => env.sqlite.prepare(sql).run(...a);
const one = (sql, ...a) => env.sqlite.prepare(sql).get(...a);
const ids = { me: 'a0000000-0000-4000-8000-000000000001', you: 'a0000000-0000-4000-8000-000000000002', third: 'a0000000-0000-4000-8000-000000000003', fourth: 'a0000000-0000-4000-8000-000000000005', pending: 'a0000000-0000-4000-8000-000000000004' };
for (const [name, id] of Object.entries(ids)) {
  exec('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)', id, `${name}@x.kr`, 'x');
  exec('INSERT INTO profiles (id,name,email,membership_status) VALUES (?,?,?,?)', id, `이름-${name}`, `${name}@x.kr`, name === 'pending' ? 'pending' : 'approved');
  if (name !== 'pending') exec('INSERT INTO user_role_assignments (user_id,role_code) VALUES (?,?)', id, 'employee');
}
const router = createRouter();
register(router);

const waited = [];
const ctxOf = (who, request, query = {}) => ({
  env, params: {}, query, _user: { id: ids[who], email: `${who}@x.kr` }, user: async () => ({ id: ids[who] }),
  request, body: async () => ({}), execCtx: { waitUntil: (p) => waited.push(p) },
});
const upload = (who, roomId, file) => {
  const form = new FormData();
  if (file) form.set('file', file);
  form.set('room_id', roomId);
  return router.match('POST', '/api/gw/chat/upload').handler(ctxOf(who, new Request('http://x/api/gw/chat/upload', { method: 'POST', body: form })));
};
const download = (who, id) => router.match('GET', '/api/gw/chat/file').handler(ctxOf(who, new Request('http://x/api/gw/chat/file'), { id }));
const rpc = (who, name, params) => getRpc(name)(ctxOf(who, new Request('http://x/')), params);
const fails = (promise, message) => assert.rejects(promise, (e) => e.message === message, `expected ${message}`);
const png = () => new File([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], '사진.png', { type: 'image/png' });

let direct;
let group;
let imageMsg;
let docMsg;

test('1:1 방: 없으면 만들고, 같은 두 사람은 어느 쪽에서 열어도 같은 방', async () => {
  direct = await rpc('me', 'chat_open_direct', { p_user_id: ids.you });
  assert.equal(direct.kind, 'direct');
  assert.equal(direct.title, '이름-you', '1:1 방 이름은 상대 이름');
  assert.equal(direct.members.length, 2);
  const again = await rpc('you', 'chat_open_direct', { p_user_id: ids.me });
  assert.equal(again.id, direct.id);
  assert.equal(again.title, '이름-me');
  assert.equal(one('SELECT count(*) AS n FROM chat_rooms').n, 1);
});

test('1:1 방을 열 수 없는 경우: 자기 자신, 미승인 직원', async () => {
  await fails(rpc('me', 'chat_open_direct', { p_user_id: ids.me }), '자기 자신과는 대화할 수 없습니다.');
  await fails(rpc('me', 'chat_open_direct', { p_user_id: ids.pending }), '대화 상대를 찾을 수 없습니다.');
  await fails(rpc('pending', 'chat_open_direct', { p_user_id: ids.you }), '승인된 직원만 사용할 수 있습니다.');
});

test('글을 보내면 상대에게 방 id 가 붙은 메시지가 바로 전달된다', async () => {
  pushes.length = 0;
  const msg = await rpc('me', 'chat_send_message', { p_room_id: direct.id, p_content: '확인 부탁드립니다' });
  assert.equal(msg.room_id, direct.id);
  assert.equal(msg.attachment, null);
  assert.equal(msg.sender_name, '이름-me');
  await Promise.all(waited);
  assert.deepEqual(pushes.map((p) => [p.userId, p.table, p.event]), [[ids.you, 'chat_messages', 'INSERT']]);
  const room = one('SELECT last_message_preview AS p FROM chat_rooms WHERE id=?', direct.id);
  assert.equal(room.p, '확인 부탁드립니다');
});

test('빈 글·너무 긴 글·방 밖 사람은 보낼 수 없다', async () => {
  await fails(rpc('me', 'chat_send_message', { p_room_id: direct.id, p_content: '   ' }), '메시지를 입력하세요.');
  await fails(rpc('me', 'chat_send_message', { p_room_id: direct.id, p_content: 'x'.repeat(2001) }), '메시지는 2000자까지 보낼 수 있습니다.');
  await fails(rpc('third', 'chat_send_message', { p_room_id: direct.id, p_content: 'hi' }), '대화방을 찾을 수 없습니다.');
  await fails(rpc('third', 'chat_get_history', { p_room_id: direct.id }), '대화방을 찾을 수 없습니다.');
});

test('안 읽은 수: 남이 보낸 글만 세고, 읽음 처리하면 0', async () => {
  assert.equal(await rpc('you', 'chat_unread_total', {}), 1);
  assert.equal(await rpc('me', 'chat_unread_total', {}), 0, '내가 보낸 글은 안 읽은 글이 아니다');
  const list = await rpc('you', 'chat_list_rooms', {});
  assert.equal(list.length, 1);
  assert.equal(list[0].unread, 1);
  assert.equal(list[0].last_message_preview, '확인 부탁드립니다');
  await rpc('you', 'chat_mark_read', { p_room_id: direct.id });
  assert.equal(await rpc('you', 'chat_unread_total', {}), 0);
  await rpc('me', 'chat_mark_read', { p_room_id: direct.id }); // 내 쪽도 다시 읽음 처리해도 문제없다
});

test('목록에는 글이 오간 1:1 방과 그룹 방만 나온다', async () => {
  await rpc('me', 'chat_open_direct', { p_user_id: ids.third }); // 열어만 보고 글은 안 보냄
  const list = await rpc('me', 'chat_list_rooms', {});
  assert.equal(list.length, 1);
  assert.equal(list[0].id, direct.id);
});

test('이미지·문서 첨부: 미리보기 정보가 오고 저장 키는 밖으로 나가지 않는다', async () => {
  imageMsg = await upload('me', direct.id, png());
  assert.equal(imageMsg.content, '사진.png');
  assert.deepEqual(imageMsg.attachment, { name: '사진.png', type: 'image/png', size: 8, is_image: true, archived: false, drive_url: null });
  assert.ok(!JSON.stringify(imageMsg).includes('chat/'));
  docMsg = await upload('me', direct.id, new File(['hello'], '견적서 (최종).xlsx'));
  const doc = await download('you', docMsg.id);
  assert.match(doc.headers.get('Content-Disposition'), /^attachment; filename\*=UTF-8''/);
  assert.equal(decodeURIComponent(doc.headers.get('Content-Disposition').split("''")[1]), '견적서 (최종).xlsx');
  assert.equal(doc.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match((await download('you', imageMsg.id)).headers.get('Content-Disposition'), /^inline;/);
  assert.equal(one('SELECT last_message_preview AS p FROM chat_rooms WHERE id=?', direct.id).p, '📎 견적서 (최종).xlsx');
});

test('방 참여자가 아니면 첨부를 받을 수 없다', async () => {
  await fails(download('third', docMsg.id), '파일을 찾을 수 없습니다.');
  await download('me', docMsg.id);
});

test('보낼 수 없는 파일: 종류·크기·빈 파일·방', async () => {
  await fails(upload('me', direct.id, new File(['x'], 'run.exe')), '이 종류의 파일은 보낼 수 없습니다.');
  await fails(upload('me', direct.id, new File(['<svg/>'], 'a.svg')), '이 종류의 파일은 보낼 수 없습니다.');
  await fails(upload('me', direct.id, new File([], 'a.pdf')), '빈 파일은 보낼 수 없습니다.');
  await fails(upload('me', direct.id, new File([new Uint8Array(20 * 1048576 + 1)], 'big.pdf')), '파일은 20MB까지 보낼 수 있습니다.');
  await fails(upload('third', direct.id, new File(['x'], 'a.pdf')), '대화방을 찾을 수 없습니다.');
  await fails(upload('pending', direct.id, new File(['x'], 'a.pdf')), '승인된 직원만 사용할 수 있습니다.');
  await fails(upload('me', direct.id, null), '파일을 선택하세요.');
  const msg = await upload('me', direct.id, new File(['x'], '..\\..\\evil/보고서.pdf'));
  assert.equal(msg.attachment.name, '보고서.pdf');
});

test('그룹 방: 나 말고 2명 이상, 승인된 직원만, 참여자 모두에게 방이 전달된다', async () => {
  await fails(rpc('me', 'chat_create_group', { p_name: '배차팀', p_member_ids: [ids.you] }), '그룹 대화는 나 말고 2명 이상을 골라야 합니다.');
  await fails(rpc('me', 'chat_create_group', { p_name: '배차팀', p_member_ids: [ids.you, ids.pending] }), '대화 상대를 찾을 수 없습니다.');
  await fails(rpc('me', 'chat_create_group', { p_name: '가'.repeat(41), p_member_ids: [ids.you, ids.third] }), '대화방 이름은 40자까지 적을 수 있습니다.');
  pushes.length = 0;
  group = await rpc('me', 'chat_create_group', { p_name: '배차팀', p_member_ids: [ids.you, ids.third, ids.you, ids.me] });
  assert.equal(group.kind, 'group');
  assert.equal(group.title, '배차팀');
  assert.equal(group.members.length, 3, '중복·나 자신은 한 번만');
  await Promise.all(waited);
  assert.deepEqual(pushes.filter((p) => p.table === 'chat_rooms').map((p) => p.userId).sort(), [ids.third, ids.you].sort());
});

test('그룹에 보낸 글은 보낸 사람 빼고 모두에게 가고, 안 읽은 수가 각자 따로 센다', async () => {
  pushes.length = 0;
  await rpc('you', 'chat_send_message', { p_room_id: group.id, p_content: '내일 배차표 올렸습니다' });
  await Promise.all(waited);
  assert.deepEqual(pushes.filter((p) => p.table === 'chat_messages').map((p) => p.userId).sort(), [ids.me, ids.third].sort());
  const mine = (await rpc('me', 'chat_list_rooms', {})).find((r) => r.id === group.id);
  assert.equal(mine.unread, 1);
  assert.equal((await rpc('you', 'chat_list_rooms', {})).find((r) => r.id === group.id).unread, 0);
  const history = await rpc('third', 'chat_get_history', { p_room_id: group.id });
  assert.equal(history.at(-1).sender_name, '이름-you');
});

test('그룹에 사람 추가·이름 바꾸기·나가기, 1:1 방은 불가', async () => {
  await fails(rpc('me', 'chat_add_members', { p_room_id: direct.id, p_member_ids: [ids.third] }), '1:1 대화에는 사람을 추가할 수 없습니다. 새 그룹 대화를 만드세요.');
  await fails(rpc('me', 'chat_add_members', { p_room_id: group.id, p_member_ids: [ids.you] }), '추가할 사람을 고르세요.');
  await fails(rpc('fourth', 'chat_add_members', { p_room_id: group.id, p_member_ids: [ids.fourth] }), '대화방을 찾을 수 없습니다.');
  const added = await rpc('me', 'chat_add_members', { p_room_id: group.id, p_member_ids: [ids.fourth] });
  assert.equal(added.members.length, 4);
  assert.equal((await rpc('fourth', 'chat_list_rooms', {})).length, 1, '새 참여자의 목록에 방이 생긴다');
  assert.equal((await rpc('fourth', 'chat_unread_total', {})), 0, '들어오기 전 글은 안 읽은 글로 세지 않는다');

  const renamed = await rpc('you', 'chat_rename_room', { p_room_id: group.id, p_name: '배차·운송팀' });
  assert.equal(renamed.title, '배차·운송팀');
  await fails(rpc('me', 'chat_rename_room', { p_room_id: direct.id, p_name: 'x' }), '그룹 대화방만 이름을 바꿀 수 있습니다.');

  await rpc('fourth', 'chat_leave_room', { p_room_id: group.id });
  await fails(rpc('fourth', 'chat_get_history', { p_room_id: group.id }), '대화방을 찾을 수 없습니다.');
  await fails(rpc('me', 'chat_leave_room', { p_room_id: direct.id }), '1:1 대화는 나갈 수 없습니다.');
});

test('이름 없는 그룹은 참여자 이름으로 표시된다', async () => {
  const room = await rpc('me', 'chat_create_group', { p_name: '', p_member_ids: [ids.you, ids.fourth] });
  assert.equal(room.title, '이름-you, 이름-fourth');
});

test('30일이 지난 대화·첨부와 빈 방을 정리한다(R2 파일 포함)', async () => {
  const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
  exec('UPDATE chat_messages SET created_at=? WHERE room_id=?', old, direct.id);
  exec('UPDATE chat_rooms SET last_message_at=? WHERE id=?', old, direct.id);
  const before = env.FILES.objects.size;
  await purgeOldChat(env);
  assert.equal(one('SELECT count(*) AS n FROM chat_messages WHERE room_id=?', direct.id).n, 0);
  assert.equal(env.FILES.objects.size, before - 3, '이 방의 첨부 3개가 서버에서 지워진다');
  assert.equal(one('SELECT count(*) AS n FROM chat_rooms WHERE id=?', direct.id).n, 1, '방은 남고(31일 전에 만든 게 아니므로)');
  assert.equal(one('SELECT last_message_preview AS p FROM chat_rooms WHERE id=?', direct.id).p, null, '마지막 글 표시는 비운다');
  assert.ok(one('SELECT count(*) AS n FROM chat_messages WHERE room_id=?', group.id).n >= 1, '최근 그룹 대화는 남는다');
  await fails(download('you', docMsg.id), '파일을 찾을 수 없습니다.');
});

test('참여자가 모두 나간 방은 글·첨부째 지운다', async () => {
  const room = await rpc('me', 'chat_create_group', { p_name: '임시', p_member_ids: [ids.you, ids.third] });
  await upload('me', room.id, new File(['x'], '임시.pdf'));
  const before = env.FILES.objects.size;
  for (const who of ['me', 'you', 'third']) await rpc(who, 'chat_leave_room', { p_room_id: room.id });
  await purgeOldChat(env);
  assert.equal(one('SELECT count(*) AS n FROM chat_rooms WHERE id=?', room.id).n, 0);
  assert.equal(one('SELECT count(*) AS n FROM chat_messages WHERE room_id=?', room.id).n, 0);
  assert.equal(env.FILES.objects.size, before - 1);
});
