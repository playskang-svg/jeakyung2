// 재경사서함(쪽지) 첨부 보관과 정리. 첨부 종류·크기 규칙은 재경톡(chatFiles.js)과 같다.
//  - archiveMailFiles: 10일 지난 첨부를 구글 드라이브 "재경 사서함 첨부" 폴더로 옮기고 서버(R2)에서 지운다.
//  - purgeOldMail: 보관 기간이 지난 쪽지, 보낸 사람과 받는 사람이 모두 지운 쪽지를 첨부째 지운다.
import { googleToken } from '../../calendar/google.js';
import { all, run, placeholders } from './db.js';
import { CHAT_FILE_SERVER_DAYS } from './chatFiles.js';
import { cleanName, ensureFolder, uploadFile } from './chatArchive.js';

export const MAIL_RETENTION_DAYS = 365;
export const MAIL_MAX_FILES = 5;
export const MAIL_MAX_TOTAL_BYTES = 30 * 1024 * 1024;
export const MAIL_MAX_RECIPIENTS = 50;

const FOLDER = { name: '재경 사서함 첨부', key: 'mail_drive_folder_id' };
// 재경톡 보관과 같은 새벽 실행에서 돈다. 외부 호출 50번 한도를 나눠 쓰려고 하루 15개씩.
const PER_RUN = 15;

export async function archiveMailFiles(env, days = CHAT_FILE_SERVER_DAYS) {
  if (!env.GOOGLE_OAUTH) return { skipped: 'google_not_configured', archived: 0 };
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const rows = await all(env,
    `SELECT a.id, a.r2_key, a.name, a.type, a.created_at, m.subject,
            COALESCE(NULLIF(p.preferred_name,''), NULLIF(p.full_name,''), p.name, '') AS sender
       FROM mail_attachments a JOIN mail_messages m ON m.id=a.message_id LEFT JOIN profiles p ON p.id=m.sender_id
      WHERE a.r2_key IS NOT NULL AND a.created_at<? ORDER BY a.created_at LIMIT ?`, cutoff, PER_RUN);
  if (!rows.length) return { archived: 0 };

  let token;
  let folderId;
  try {
    token = await googleToken(env);
    folderId = await ensureFolder(env, token, FOLDER);
  } catch (error) {
    console.error('mail archive: google unavailable', error?.message || error);
    return { skipped: 'google_unavailable', archived: 0 };
  }

  let archived = 0;
  for (const row of rows) {
    try {
      const object = await env.FILES.get(row.r2_key);
      if (!object) { await run(env, 'UPDATE mail_attachments SET r2_key=NULL WHERE id=?', row.id); continue; }
      // "날짜 보낸이 [제목] 원본이름"
      const name = `${row.created_at.slice(0, 10)} ${cleanName(row.sender)} [${cleanName(row.subject).slice(0, 40)}] ${cleanName(row.name)}`.slice(0, 200);
      const payload = { name, type: row.type, bytes: await object.arrayBuffer() };
      let file;
      try {
        file = await uploadFile(token, folderId, payload);
      } catch (error) {
        if (!String(error.message).endsWith('_404')) throw error;
        folderId = await ensureFolder(env, token, { ...FOLDER, fresh: true });
        file = await uploadFile(token, folderId, payload);
      }
      await run(env, 'UPDATE mail_attachments SET drive_file_id=?, drive_url=?, r2_key=NULL WHERE id=?', file.id, file.webViewLink ?? null, row.id);
      await env.FILES.delete(row.r2_key);
      archived += 1;
    } catch (error) {
      console.error('mail archive failed', row.id, error?.message || error); // 서버 파일은 그대로 두고 내일 다시 한다
    }
  }
  return { archived };
}

export async function purgeOldMail(env, days = MAIL_RETENTION_DAYS) {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  for (;;) {
    const ids = (await all(env,
      `SELECT m.id FROM mail_messages m
        WHERE m.created_at<?
           OR (m.sender_deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mail_recipients r WHERE r.message_id=m.id AND r.deleted_at IS NULL))
        LIMIT 90`, cutoff)).map((r) => r.id);
    if (!ids.length) return;
    const holders = placeholders(ids.length);
    const keys = (await all(env, `SELECT r2_key FROM mail_attachments WHERE message_id IN (${holders}) AND r2_key IS NOT NULL`, ...ids)).map((r) => r.r2_key);
    for (let i = 0; i < keys.length; i += 100) await env.FILES.delete(keys.slice(i, i + 100));
    await run(env, `DELETE FROM mail_attachments WHERE message_id IN (${holders})`, ...ids);
    await run(env, `DELETE FROM mail_recipients WHERE message_id IN (${holders})`, ...ids);
    await run(env, `DELETE FROM mail_messages WHERE id IN (${holders})`, ...ids);
    if (ids.length < 90) return;
  }
}
