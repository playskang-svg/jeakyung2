// 직원 1:1 채팅의 첨부 규칙과 30일 정리.
import { all, run, placeholders } from './db.js';

export const CHAT_RETENTION_DAYS = 30; // 대화(글)를 서버에 두는 기간
export const CHAT_FILE_SERVER_DAYS = 10; // 첨부를 서버(R2)에 두는 기간. 그 뒤 구글 드라이브로 옮기고 서버에서는 지운다.
export const CHAT_FILE_MAX_BYTES = 20 * 1024 * 1024;

// 확장자 → 내려줄 Content-Type. 목록에 없는 확장자(exe, js, html, svg 등)는 받지 않는다.
// 이미지는 화면에 미리 보이고(inline), 나머지는 내려받기(attachment)로만 열린다.
export const CHAT_FILE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  hwp: 'application/x-hwp', hwpx: 'application/vnd.hancom.hwpx', zip: 'application/zip',
};
export const isImageType = (type) => /^image\//.test(String(type || ''));

export const extOf = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]{1,5})$/) || [])[1] || '';

// 경로·제어문자를 걷어낸 표시용 파일 이름(최대 120자).
export function safeFileName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001F\u007F"<>|:*?]/g, '').trim();
  return [...(base || '파일')].slice(0, 120).join('');
}

// 대화(메시지)와 첨부 파일을 CHAT_RETENTION_DAYS 일이 지나면 지운다. 매일 새벽 정리 작업(scheduled)에서 부른다.
export async function purgeOldChat(env, days = CHAT_RETENTION_DAYS) {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  for (;;) {
    const rows = await all(env, 'SELECT id, attachment_key FROM chat_messages WHERE created_at<? LIMIT 200', cutoff);
    if (!rows.length) break;
    const keys = rows.map((r) => r.attachment_key).filter(Boolean);
    if (keys.length) await env.FILES.delete(keys);
    await run(env, `DELETE FROM chat_messages WHERE id IN (${placeholders(rows.length)})`, ...rows.map((r) => r.id));
    if (rows.length < 200) break;
  }
  // 글이 전부 지워진 방은 "마지막 글" 표시를 비우고, 오래됐는데 빈 방과 참여자가 없는 방은 방 자체를 지운다.
  await run(env, 'UPDATE chat_rooms SET last_message_at=NULL, last_message_preview=NULL WHERE last_message_at<?', cutoff);
  await deleteRooms(env, 'SELECT id FROM chat_rooms WHERE (created_at<? AND last_message_at IS NULL) OR id NOT IN (SELECT room_id FROM chat_room_members) LIMIT 100', cutoff);
}

// 방과 그 방의 메시지·첨부(R2)를 지운다. select 는 지울 방 id 를 돌려주는 SQL.
async function deleteRooms(env, select, ...args) {
  for (;;) {
    const rooms = (await all(env, select, ...args)).map((r) => r.id);
    if (!rooms.length) return;
    const holders = placeholders(rooms.length);
    const keys = (await all(env, `SELECT attachment_key FROM chat_messages WHERE room_id IN (${holders}) AND attachment_key IS NOT NULL`, ...rooms)).map((r) => r.attachment_key);
    for (let i = 0; i < keys.length; i += 100) await env.FILES.delete(keys.slice(i, i + 100));
    await run(env, `DELETE FROM chat_messages WHERE room_id IN (${holders})`, ...rooms);
    await run(env, `DELETE FROM chat_rooms WHERE id IN (${holders})`, ...rooms);
    if (rooms.length < 100) return;
  }
}
