// 재경톡(직원 메신저): 대화방(1:1·그룹), 글·첨부, 안 읽은 수.
//  - 모든 대화는 방(chat_rooms)에 속한다. 방 참여자(chat_room_members)만 읽고 보낼 수 있다.
//  - 안 읽은 수 = 내 last_read_at 보다 늦게 온, 남이 보낸 메시지 수.
//  - 새 메시지·방 변화는 접속 중인 참여자에게 소켓으로 바로 전달한다(미접속이면 다음에 목록을 열 때 보인다).
import { rpc } from '../lib/rpc.js';
import { fail } from '../lib/http.js';
import { all, first, run, batch, stmt, uuid, nowIso, placeholders } from '../lib/db.js';
import { requireMember } from '../lib/auth.js';
import { pushToUser, onlineUserIds } from '../do/hub-client.js';
import { alimtalkNotify } from '../lib/alimtalk.js';
import { CHAT_FILE_MAX_BYTES, CHAT_FILE_TYPES, extOf, isImageType, safeFileName } from '../lib/chatFiles.js';

const MAX_LEN = 2000;
const MAX_PER_MIN = 60;
const MAX_MEMBERS = 50; // 한 방의 참여자 수(나 포함)
const MAX_ROOMS = 80;
const DISPLAY = "COALESCE(NULLIF(p.preferred_name,''), NULLIF(p.full_name,''), p.name, '')";

// R2 키는 밖으로 내보내지 않는다. 첨부는 이름·종류·크기만 알려 주고, 받는 것은 /chat/file?id= 로만 한다.
const toMsg = (r, senderName) => {
  if (!r) return r;
  const { attachment_key: key, attachment_name: name, attachment_type: type, attachment_size: size, drive_file_id: _driveId, drive_url: driveUrl, ...rest } = r;
  // 서버에 파일이 있으면 받을 수 있고(archived:false), 10일이 지나 드라이브로 옮겨졌으면 드라이브 주소만 알려 준다.
  const attachment = key || driveUrl ? { name, type, size, is_image: isImageType(type), archived: !key, drive_url: key ? null : driveUrl } : null;
  const out = { ...rest, attachment };
  if (senderName !== undefined) out.sender_name = senderName;
  return out;
};

const preview = (content, attachment) => (attachment ? `📎 ${attachment.name}` : [...content].slice(0, 60).join(''));
const directKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

// 방 목록(내 시점). 직원 이름은 한 번에 모아 붙인다. roomId 를 주면 그 방 하나만.
async function listRooms(env, userId, roomId = null) {
  const rooms = await all(env,
    `SELECT r.id, r.kind, r.name, r.created_at, r.last_message_at, r.last_message_preview, m.last_read_at,
            (SELECT COUNT(*) FROM chat_messages c WHERE c.room_id=r.id AND c.sender_id<>?1 AND c.created_at>m.last_read_at) AS unread
       FROM chat_room_members m JOIN chat_rooms r ON r.id=m.room_id
      WHERE m.user_id=?1 ${roomId ? 'AND r.id=?2' : "AND (r.kind='group' OR r.last_message_at IS NOT NULL)"}
      ORDER BY COALESCE(r.last_message_at, r.created_at) DESC LIMIT ${MAX_ROOMS}`, ...(roomId ? [userId, roomId] : [userId]));
  if (!rooms.length) return [];
  const members = await all(env,
    `SELECT m.room_id, p.id AS user_id, ${DISPLAY} AS display_name, d.name AS department_name
       FROM chat_room_members m JOIN profiles p ON p.id=m.user_id LEFT JOIN departments d ON d.id=p.department_id
      WHERE m.room_id IN (${placeholders(rooms.length)})`, ...rooms.map((r) => r.id));
  const byRoom = new Map();
  for (const m of members) {
    if (!byRoom.has(m.room_id)) byRoom.set(m.room_id, []);
    byRoom.get(m.room_id).push({ user_id: m.user_id, display_name: m.display_name, department_name: m.department_name });
  }
  return rooms.map((r) => {
    const list = byRoom.get(r.id) || [];
    const others = list.filter((m) => m.user_id !== userId);
    const title = r.kind === 'direct' ? (others[0]?.display_name || '(알 수 없음)') : (r.name || others.map((m) => m.display_name).join(', '));
    return { ...r, title, members: list };
  });
}

// 방 하나를 아직 읽음 처리하지 않은 상태 그대로 다른 참여자에게 알릴 때 쓰는 모양(안 읽은 수 0).
const roomForOthers = (room) => ({ ...room, unread: 0 });

async function assertMemberOf(env, roomId, userId) {
  const row = await first(env, 'SELECT r.kind FROM chat_room_members m JOIN chat_rooms r ON r.id=m.room_id WHERE m.room_id=? AND m.user_id=?', String(roomId || ''), userId);
  if (!row) fail(404, '대화방을 찾을 수 없습니다.', 'room_not_found');
  return row;
}

async function approvedIds(env, ids) {
  if (!ids.length) return [];
  const rows = await all(env, `SELECT id FROM profiles WHERE membership_status='approved' AND id IN (${placeholders(ids.length)})`, ...ids);
  return rows.map((r) => r.id);
}

const cleanIds = (value, exclude) => [...new Set((Array.isArray(value) ? value : []).map(String).filter((id) => id && id !== exclude))];

async function assertRate(env, user) {
  const recent = await first(env, 'SELECT COUNT(*) AS n FROM chat_messages WHERE sender_id=? AND created_at>?', user.id, new Date(Date.now() - 60_000).toISOString());
  if (recent.n >= MAX_PER_MIN) fail(429, '메시지를 너무 빨리 보내고 있습니다.', 'rate_limited');
}

const senderName = async (env, id) => (await first(env, `SELECT ${DISPLAY} AS n FROM profiles p WHERE p.id=?`, id))?.n || '';

// 방에 새 글을 넣고(방의 마지막 글·보낸 사람의 읽음 시각 갱신) 다른 참여자에게 밀어 준다.
async function deliver(ctx, user, roomId, row) {
  const { env } = ctx;
  const name = await senderName(env, user.id);
  const att = row.attachment_key ? { name: row.attachment_name } : null;
  await batch(env, [
    stmt(env, `INSERT INTO chat_messages (id,room_id,sender_id,content,created_at,attachment_key,attachment_name,attachment_type,attachment_size)
               VALUES (?,?,?,?,?,?,?,?,?)`, row.id, roomId, user.id, row.content, row.created_at,
      row.attachment_key ?? null, row.attachment_name ?? null, row.attachment_type ?? null, row.attachment_size ?? null),
    stmt(env, 'UPDATE chat_rooms SET last_message_at=?, last_message_preview=? WHERE id=?', row.created_at, preview(row.content, att), roomId),
    stmt(env, 'UPDATE chat_room_members SET last_read_at=? WHERE room_id=? AND user_id=?', row.created_at, roomId, user.id),
  ]);
  const msg = toMsg({ ...row, room_id: roomId, sender_id: user.id }, name);
  const others = await all(env, 'SELECT user_id FROM chat_room_members WHERE room_id=? AND user_id<>?', roomId, user.id);
  ctx.execCtx.waitUntil(Promise.all(others.map((o) => pushToUser(env, o.user_id, 'chat_messages', 'INSERT', msg))));
  // 휴대폰 알림톡: 지금 그룹웨어에 접속해 있지 않은 사람에게만, 같은 방은 10분에 한 번. 메시지 내용은 넣지 않는다.
  ctx.execCtx.waitUntil((async () => {
    const online = new Set(await onlineUserIds(env));
    const ids = others.map((o) => o.user_id).filter((id) => !online.has(id));
    if (!ids.length) return;
    const room = await first(env, 'SELECT kind, name FROM chat_rooms WHERE id=?', roomId);
    await alimtalkNotify(env, {
      userIds: ids, kind: '재경톡', guide: '새 재경톡 메시지가 도착했습니다.',
      title: room?.kind === 'group' ? (room.name || '그룹 대화') : `${name}님과의 1:1 대화`, sender: name,
      path: `talk/${roomId}`, channel: 'talk', ref: roomId, throttleMin: 10, actorId: user.id,
    });
  })().catch(() => {}));
  return msg;
}

export function register(router) {
  rpc('chat_list_rooms', async (ctx) => {
    const { user } = await requireMember(ctx);
    return listRooms(ctx.env, user.id);
  });

  rpc('chat_unread_total', async (ctx) => {
    const { user } = await requireMember(ctx);
    const row = await first(ctx.env,
      `SELECT COUNT(*) AS n FROM chat_messages c JOIN chat_room_members m ON m.room_id=c.room_id AND m.user_id=?1
        WHERE c.sender_id<>?1 AND c.created_at>m.last_read_at`, user.id);
    return row.n;
  });

  // 1:1 방 열기(없으면 만든다). 같은 두 사람은 방이 하나뿐이다.
  rpc('chat_open_direct', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const other = String(p.p_user_id || '');
    if (!other || other === user.id) fail(400, '자기 자신과는 대화할 수 없습니다.', 'invalid_receiver');
    if (!(await approvedIds(env, [other])).length) fail(404, '대화 상대를 찾을 수 없습니다.', 'receiver_not_found');
    const key = directKey(user.id, other);
    let room = await first(env, 'SELECT id FROM chat_rooms WHERE direct_key=?', key);
    if (!room) {
      const id = uuid(); const now = nowIso();
      try {
        await batch(env, [
          stmt(env, "INSERT INTO chat_rooms (id,kind,direct_key,created_by,created_at) VALUES (?,'direct',?,?,?)", id, key, user.id, now),
          stmt(env, 'INSERT INTO chat_room_members (room_id,user_id,joined_at,last_read_at) VALUES (?,?,?,?)', id, user.id, now, now),
          stmt(env, 'INSERT INTO chat_room_members (room_id,user_id,joined_at,last_read_at) VALUES (?,?,?,?)', id, other, now, now),
        ]);
        room = { id };
      } catch (e) {
        room = await first(env, 'SELECT id FROM chat_rooms WHERE direct_key=?', key); // 동시에 만든 쪽이 있으면 그 방을 쓴다
        if (!room) throw e;
      }
    }
    return (await listRooms(env, user.id, room.id))[0];
  });

  rpc('chat_create_group', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const name = String(p.p_name ?? '').trim();
    if ([...name].length > 40) fail(400, '대화방 이름은 40자까지 적을 수 있습니다.', 'name_too_long');
    const wanted = cleanIds(p.p_member_ids, user.id);
    if (wanted.length < 2) fail(400, '그룹 대화는 나 말고 2명 이상을 골라야 합니다.', 'too_few_members');
    if (wanted.length + 1 > MAX_MEMBERS) fail(400, `한 대화방에는 ${MAX_MEMBERS}명까지 들어갈 수 있습니다.`, 'too_many_members');
    const members = await approvedIds(env, wanted);
    if (members.length !== wanted.length) fail(404, '대화 상대를 찾을 수 없습니다.', 'receiver_not_found');
    const id = uuid(); const now = nowIso();
    await batch(env, [
      stmt(env, "INSERT INTO chat_rooms (id,kind,name,created_by,created_at) VALUES (?,'group',?,?,?)", id, name || null, user.id, now),
      ...[user.id, ...members].map((uid) => stmt(env, 'INSERT INTO chat_room_members (room_id,user_id,joined_at,last_read_at) VALUES (?,?,?,?)', id, uid, now, now)),
    ]);
    const room = (await listRooms(env, user.id, id))[0];
    ctx.execCtx.waitUntil(Promise.all(members.map((uid) => pushToUser(env, uid, 'chat_rooms', 'INSERT', roomForOthers(room)))));
    return room;
  });

  rpc('chat_add_members', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const roomId = String(p.p_room_id || '');
    const { kind } = await assertMemberOf(env, roomId, user.id);
    if (kind !== 'group') fail(400, '1:1 대화에는 사람을 추가할 수 없습니다. 새 그룹 대화를 만드세요.', 'not_group');
    const existing = new Set((await all(env, 'SELECT user_id FROM chat_room_members WHERE room_id=?', roomId)).map((r) => r.user_id));
    const fresh = cleanIds(p.p_member_ids, user.id).filter((id) => !existing.has(id));
    if (!fresh.length) fail(400, '추가할 사람을 고르세요.', 'no_members');
    if (existing.size + fresh.length > MAX_MEMBERS) fail(400, `한 대화방에는 ${MAX_MEMBERS}명까지 들어갈 수 있습니다.`, 'too_many_members');
    if ((await approvedIds(env, fresh)).length !== fresh.length) fail(404, '대화 상대를 찾을 수 없습니다.', 'receiver_not_found');
    const now = nowIso();
    await batch(env, fresh.map((uid) => stmt(env, 'INSERT INTO chat_room_members (room_id,user_id,joined_at,last_read_at) VALUES (?,?,?,?)', roomId, uid, now, now)));
    const room = (await listRooms(env, user.id, roomId))[0];
    const everyone = [...existing].filter((id) => id !== user.id);
    ctx.execCtx.waitUntil(Promise.all([
      ...fresh.map((uid) => pushToUser(env, uid, 'chat_rooms', 'INSERT', roomForOthers(room))),
      ...everyone.map((uid) => pushToUser(env, uid, 'chat_rooms', 'UPDATE', roomForOthers(room))),
    ]));
    return room;
  });

  rpc('chat_rename_room', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const roomId = String(p.p_room_id || '');
    const { kind } = await assertMemberOf(env, roomId, user.id);
    if (kind !== 'group') fail(400, '그룹 대화방만 이름을 바꿀 수 있습니다.', 'not_group');
    const name = String(p.p_name ?? '').trim();
    if ([...name].length > 40) fail(400, '대화방 이름은 40자까지 적을 수 있습니다.', 'name_too_long');
    await run(env, 'UPDATE chat_rooms SET name=? WHERE id=?', name || null, roomId);
    const room = (await listRooms(env, user.id, roomId))[0];
    const others = await all(env, 'SELECT user_id FROM chat_room_members WHERE room_id=? AND user_id<>?', roomId, user.id);
    ctx.execCtx.waitUntil(Promise.all(others.map((o) => pushToUser(env, o.user_id, 'chat_rooms', 'UPDATE', roomForOthers(room)))));
    return room;
  });

  // 그룹 나가기. 1:1 방은 나갈 수 없다(30일 뒤 대화가 지워지면 방도 정리된다).
  rpc('chat_leave_room', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const roomId = String(p.p_room_id || '');
    const { kind } = await assertMemberOf(env, roomId, user.id);
    if (kind !== 'group') fail(400, '1:1 대화는 나갈 수 없습니다.', 'not_group');
    await run(env, 'DELETE FROM chat_room_members WHERE room_id=? AND user_id=?', roomId, user.id);
    const remaining = await memberIds(env, roomId);
    if (remaining.length) {
      const room = (await listRooms(env, remaining[0], roomId))[0];
      ctx.execCtx.waitUntil(Promise.all(remaining.map((uid) => pushToUser(env, uid, 'chat_rooms', 'UPDATE', roomForOthers(room)))));
    }
    return true;
  });

  rpc('chat_get_history', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const roomId = String(p.p_room_id || '');
    await assertMemberOf(env, roomId, user.id);
    const limit = Math.min(Math.max(parseInt(p.p_limit, 10) || 100, 1), 200);
    // 가장 최근 limit 건을 시간순으로.
    const rows = await all(env,
      `SELECT c.*, ${DISPLAY} AS sender_name FROM chat_messages c LEFT JOIN profiles p ON p.id=c.sender_id
        WHERE c.room_id=? ORDER BY c.created_at DESC LIMIT ?`, roomId, limit);
    const messages = rows.reverse().map(({ sender_name, ...r }) => toMsg(r, sender_name));
    // 상대가 어디까지 읽었는지(내 글 옆의 "1" 계산용). 내 것은 뺀다.
    const reads = await all(env, 'SELECT user_id, last_read_at FROM chat_room_members WHERE room_id=? AND user_id<>?', roomId, user.id);
    return { messages, reads };
  });

  rpc('chat_send_message', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const roomId = String(p.p_room_id || '');
    const content = String(p.p_content ?? '').trim();
    if (!content) fail(400, '메시지를 입력하세요.', 'empty_message');
    if (content.length > MAX_LEN) fail(400, `메시지는 ${MAX_LEN}자까지 보낼 수 있습니다.`, 'message_too_long');
    await assertMemberOf(env, roomId, user.id);
    await assertRate(env, user);
    return deliver(ctx, user, roomId, { id: uuid(), content, created_at: nowIso() });
  });

  // 방을 열어 보고 있다: 내 읽은 시각을 지금으로.
  rpc('chat_mark_read', async (ctx, p) => {
    const { user } = await requireMember(ctx);
    const roomId = String(p.p_room_id || '');
    const at = nowIso();
    const res = await run(ctx.env, 'UPDATE chat_room_members SET last_read_at=? WHERE room_id=? AND user_id=?', at, roomId, user.id);
    const changed = res.meta?.changes ?? 0;
    // 다른 참여자의 화면에서 내 글 옆 "1"이 바로 사라지도록 읽은 시각을 알린다.
    if (changed) {
      const others = await memberIds(ctx.env, roomId);
      ctx.execCtx.waitUntil(Promise.all(others.filter((id) => id !== user.id)
        .map((id) => pushToUser(ctx.env, id, 'chat_reads', 'UPDATE', { room_id: roomId, user_id: user.id, last_read_at: at }))));
    }
    return changed;
  });

  // 첨부 보내기(multipart: file, room_id). 파일은 R2 에 두고, 첨부만 있는 메시지는 content 에 파일 이름을 넣는다.
  router.add('POST', '/api/gw/chat/upload', async (ctx) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    let form;
    try { form = await ctx.request.formData(); } catch { return fail(400, '잘못된 요청입니다.', 'invalid_request'); }
    const file = form.get('file');
    const roomId = String(form.get('room_id') ?? '');
    if (!file || typeof file === 'string') fail(400, '파일을 선택하세요.', 'invalid_request');
    if (file.size < 1) fail(400, '빈 파일은 보낼 수 없습니다.', 'empty_file');
    if (file.size > CHAT_FILE_MAX_BYTES) fail(413, `파일은 ${CHAT_FILE_MAX_BYTES / 1048576}MB까지 보낼 수 있습니다.`, 'file_too_large');
    const name = safeFileName(file.name);
    const type = CHAT_FILE_TYPES[extOf(name)];
    if (!type) fail(415, '이 종류의 파일은 보낼 수 없습니다.', 'file_type_not_allowed');
    await assertMemberOf(env, roomId, user.id);
    await assertRate(env, user);

    const key = `chat/${uuid()}`;
    await env.FILES.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: type } });
    try {
      return await deliver(ctx, user, roomId, { id: uuid(), content: name, created_at: nowIso(),
        attachment_key: key, attachment_name: name, attachment_type: type, attachment_size: file.size });
    } catch (e) { await env.FILES.delete(key); throw e; }
  });

  // 첨부 받기: 그 방 참여자만. 이미지는 화면에 바로(inline), 나머지는 내려받기로만 연다.
  router.add('GET', '/api/gw/chat/file', async (ctx) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const row = await first(env,
      `SELECT c.attachment_key, c.attachment_name, c.attachment_type, c.drive_url FROM chat_messages c
         JOIN chat_room_members m ON m.room_id=c.room_id AND m.user_id=?
        WHERE c.id=? AND (c.attachment_key IS NOT NULL OR c.drive_url IS NOT NULL)`, user.id, String(ctx.query.id ?? ''));
    if (!row) fail(404, '파일을 찾을 수 없습니다.', 'not_found');
    if (!row.attachment_key) fail(410, '10일이 지나 파일을 구글 드라이브로 옮겼습니다.', 'file_archived');
    const obj = await env.FILES.get(row.attachment_key);
    if (!obj) fail(404, '서버에서 파일을 찾을 수 없습니다.', 'file_expired');
    return new Response(obj.body, {
      headers: {
        'Content-Type': row.attachment_type,
        'Content-Disposition': `${isImageType(row.attachment_type) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.attachment_name)}`,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  });
}

const memberIds = async (env, roomId) => (await all(env, 'SELECT user_id FROM chat_room_members WHERE room_id=?', roomId)).map((r) => r.user_id);
