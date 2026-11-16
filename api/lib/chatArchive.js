// 채팅 첨부 보관: CHAT_FILE_SERVER_DAYS(10일)가 지난 첨부를 jeakyungdrive01 구글 드라이브의 "재경 채팅 첨부" 폴더로 옮기고
// 서버(R2)에서는 지운다. 서버 용량을 아끼는 것이 목적이라 드라이브 업로드가 성공한 파일만 지운다(실패하면 서버에 남겨 다음 날 다시 한다).
// 매일 새벽 정리 작업(scheduled)에서 purgeOldChat 보다 먼저 부른다.
import { googleToken } from '../../calendar/google.js';
import { all, first, run } from './db.js';
import { CHAT_FILE_SERVER_DAYS } from './chatFiles.js';

const FOLDER_NAME = '재경 채팅 첨부';
const FOLDER_KEY = 'chat_drive_folder_id';
// 무료 플랜은 한 번 실행에 외부 호출 50번까지다. 파일 하나에 2~3번이라 하루 20개씩 옮기고 나머지는 다음 날로 넘긴다.
const PER_RUN = 20;

export const cleanName = (value) => String(value ?? '').replace(/[\\/:*?"<>|\u0000-\u001F]/g, '').trim();

async function driveJson(token, url, init = {}) {
  const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`google_${res.status}`);
  return res.json();
}

// 폴더는 한 번 만들고 id 를 기억한다. 사람이 폴더를 지워서 못 찾으면 새로 만든다.
// 사서함 첨부(mailFiles.js)도 같은 함수로 자기 폴더("재경 쪽지함 첨부")를 쓴다.
export async function ensureFolder(env, token, { fresh = false, name = FOLDER_NAME, key = FOLDER_KEY } = {}) {
  if (!fresh) {
    const saved = await first(env, 'SELECT value FROM internal_secrets WHERE key=?', key);
    if (saved?.value) return saved.value;
  }
  const folder = await driveJson(token, 'https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' }),
  });
  await run(env, 'INSERT INTO internal_secrets (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, folder.id);
  return folder.id;
}

export async function uploadFile(token, folderId, { name, type, bytes }) {
  const boundary = `jk${crypto.randomUUID()}`;
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folderId] })}\r\n--${boundary}\r\nContent-Type: ${type || 'application/octet-stream'}\r\n\r\n`;
  return driveJson(token, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink', {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: new Blob([head, bytes, `\r\n--${boundary}--`]),
  });
}

export async function archiveChatFiles(env, days = CHAT_FILE_SERVER_DAYS) {
  if (!env.GOOGLE_OAUTH) return { skipped: 'google_not_configured', archived: 0 };
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const rows = await all(env,
    `SELECT m.id, m.attachment_key, m.attachment_name, m.attachment_type, m.created_at,
            COALESCE(NULLIF(sp.preferred_name,''), NULLIF(sp.full_name,''), sp.name, '') AS sender,
            r.kind, r.name AS room_name,
            (SELECT group_concat(COALESCE(NULLIF(op.preferred_name,''), NULLIF(op.full_name,''), op.name, ''), ',')
               FROM chat_room_members rm JOIN profiles op ON op.id=rm.user_id
              WHERE rm.room_id=m.room_id AND rm.user_id<>m.sender_id) AS others
       FROM chat_messages m
       JOIN chat_rooms r ON r.id=m.room_id
       LEFT JOIN profiles sp ON sp.id=m.sender_id
      WHERE m.attachment_key IS NOT NULL AND m.created_at<? ORDER BY m.created_at LIMIT ?`, cutoff, PER_RUN);
  if (!rows.length) return { archived: 0 };

  let token;
  let folderId;
  try {
    token = await googleToken(env);
    folderId = await ensureFolder(env, token);
  } catch (error) {
    console.error('chat archive: google unavailable', error?.message || error);
    return { skipped: 'google_unavailable', archived: 0 };
  }

  let archived = 0;
  for (const row of rows) {
    try {
      const object = await env.FILES.get(row.attachment_key);
      if (!object) {
        // 서버 파일이 이미 없으면 옮길 것이 없다. 첨부 표시만 걷어 글자 메시지로 남긴다.
        await run(env, 'UPDATE chat_messages SET attachment_key=NULL WHERE id=?', row.id);
        continue;
      }
      const bytes = await object.arrayBuffer();
      // 1:1 은 "보낸이→받는이", 그룹은 "보낸이→그룹 방이름(없으면 참여자)".
      const target = row.kind === 'group' ? `그룹 ${row.room_name || row.others || ''}` : row.others || '';
      const name = `${row.created_at.slice(0, 10)} ${cleanName(row.sender)}→${cleanName(target)} ${cleanName(row.attachment_name)}`.slice(0, 200);
      const payload = { name, type: row.attachment_type, bytes };
      let file;
      try {
        file = await uploadFile(token, folderId, payload);
      } catch (error) {
        if (!String(error.message).endsWith('_404')) throw error;
        folderId = await ensureFolder(env, token, { fresh: true }); // 폴더가 지워졌다: 새로 만들고 한 번 더
        file = await uploadFile(token, folderId, payload);
      }
      await run(env, 'UPDATE chat_messages SET drive_file_id=?, drive_url=?, attachment_key=NULL WHERE id=?', file.id, file.webViewLink ?? null, row.id);
      await env.FILES.delete(row.attachment_key);
      archived += 1;
    } catch (error) {
      console.error('chat archive failed', row.id, error?.message || error); // 서버 파일은 그대로 두고 내일 다시 한다
    }
  }
  return { archived };
}
