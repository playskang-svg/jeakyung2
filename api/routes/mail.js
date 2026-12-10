// 사내레터(사내 레터): 제목·본문(편집기)·첨부를 직원 여러 명에게 보내고, 받은 레터함·보낸 레터함에서 본다.
//  - 보내기: 승인된 직원만, 받는 사람도 승인된 직원(나 자신 제외), 최대 50명.
//  - 읽기: 보낸 사람과 받는 사람만. 받는 사람끼리는 누가 함께 받았는지 보이고, 읽음 여부는 보낸 사람만 본다.
//  - 받은 레터는 상단 알림(groupware_notifications)에도 한 줄씩 쌓이고, 레터를 열면 그 알림도 읽음이 된다.
//  - 지우기는 내 사서함에서만 숨긴다. 모두 지우면 정리 작업이 진짜로 지운다(mailFiles.js).
import { rpc } from '../lib/rpc.js';
import { fail } from '../lib/http.js';
import { all, first, run, batch, stmt, uuid, nowIso, placeholders } from '../lib/db.js';
import { requireMember } from '../lib/auth.js';
import { notify } from '../do/hub-client.js';
import { alimtalkNotify } from '../lib/alimtalk.js';
import { normalizeBoardDocument, validateBoardDocument, extractBoardDocumentText, walkNodes } from '../lib/boardDocument.js';
import { CHAT_FILE_MAX_BYTES, CHAT_FILE_TYPES, extOf, isImageType, safeFileName } from '../lib/chatFiles.js';
import { MAIL_MAX_FILES, MAIL_MAX_RECIPIENTS, MAIL_MAX_TOTAL_BYTES } from '../lib/mailFiles.js';

const DISPLAY = "COALESCE(NULLIF(p.preferred_name,''), NULLIF(p.full_name,''), p.name, '')";
const PAGE = 50;
const MAX_SUBJECT = 200;

const parseJsonField = (value, fallback) => { try { return JSON.parse(String(value ?? '')); } catch { return fallback; } };
const attachmentOut = (a) => ({
  id: a.id, name: a.name, type: a.type, size: a.size, is_image: isImageType(a.type),
  archived: !a.r2_key, drive_url: a.r2_key ? null : a.drive_url,
});

// 본문: 게시판 편집기 문서를 그대로 쓰되, 올린 사진(inlineImage)은 본문에 넣지 않고 첨부로 보낸다(게시판 그림 저장소에 묶이지 않게).
// 주소로 넣는 그림(externalImage)·유튜브는 게시판과 같이 허용한다.
function checkBody(doc) {
  if (doc == null) return { type: 'doc', content: [{ type: 'paragraph' }] };
  normalizeBoardDocument(doc);
  validateBoardDocument(doc);
  let image = false;
  walkNodes(doc, (node) => { if (node && node.type === 'inlineImage') image = true; });
  if (image) fail(400, '사진은 본문에 넣지 말고 첨부로 보내 주세요.', 'image_in_body');
  return doc;
}

// 이 레터를 볼 수 있는가: 보낸 사람이거나 받는 사람. 내 사서함에서 지웠어도 주소로는 열 수 있다.
async function access(env, messageId, userId) {
  const row = await first(env,
    `SELECT m.*, (m.sender_id=?2) AS is_sender, r.read_at AS my_read_at, (r.user_id IS NOT NULL) AS is_recipient
       FROM mail_messages m LEFT JOIN mail_recipients r ON r.message_id=m.id AND r.user_id=?2
      WHERE m.id=?1`, String(messageId || ''), userId);
  if (!row || (!row.is_sender && !row.is_recipient)) fail(404, '레터를 찾을 수 없습니다.', 'mail_not_found');
  return row;
}

export function register(router) {
  // 받은 레터함(inbox) / 보낸 레터함(sent) / 전체(all = 둘을 합쳐 시간순). 최신순, p_before(created_at) 로 이전 페이지.
  // 각 줄에 direction('in' 받음 / 'out' 보냄)을 붙여 전체 목록에서도 구분한다.
  rpc('mail_list', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const before = p.p_before ? String(p.p_before) : '9999';
    const attachments = '(SELECT COUNT(*) FROM mail_attachments a WHERE a.message_id=m.id)';
    const sent = () => all(env,
      `SELECT m.id, m.subject, substr(m.body_text,1,80) AS preview, m.created_at, ${attachments} AS attachment_count,
              (SELECT COUNT(*) FROM mail_recipients r WHERE r.message_id=m.id) AS recipient_count,
              (SELECT COUNT(*) FROM mail_recipients r WHERE r.message_id=m.id AND r.read_at IS NOT NULL) AS read_count,
              (SELECT group_concat(n, ', ') FROM (SELECT ${DISPLAY} AS n FROM mail_recipients r JOIN profiles p ON p.id=r.user_id WHERE r.message_id=m.id LIMIT 3)) AS recipient_names
         FROM mail_messages m
        WHERE m.sender_id=? AND m.sender_deleted_at IS NULL AND m.created_at<?
        ORDER BY m.created_at DESC LIMIT ${PAGE}`, user.id, before).then((rows) => rows.map((r) => ({ ...r, direction: 'out' })));
    const inbox = () => all(env,
      `SELECT m.id, m.subject, substr(m.body_text,1,80) AS preview, m.created_at, ${attachments} AS attachment_count,
              r.read_at, m.sender_id, ${DISPLAY} AS sender_name, d.name AS sender_department
         FROM mail_recipients r JOIN mail_messages m ON m.id=r.message_id
         LEFT JOIN profiles p ON p.id=m.sender_id LEFT JOIN departments d ON d.id=p.department_id
        WHERE r.user_id=? AND r.deleted_at IS NULL AND m.created_at<?
        ORDER BY m.created_at DESC LIMIT ${PAGE}`, user.id, before).then((rows) => rows.map((r) => ({ ...r, direction: 'in' })));
    if (p.p_box === 'sent') return sent();
    if (p.p_box === 'all') {
      const [a, b] = await Promise.all([inbox(), sent()]);
      return [...a, ...b].sort((x, y) => y.created_at.localeCompare(x.created_at)).slice(0, PAGE);
    }
    return inbox();
  });

  rpc('mail_unread_count', async (ctx) => {
    const { user } = await requireMember(ctx);
    return (await first(ctx.env, 'SELECT COUNT(*) AS n FROM mail_recipients WHERE user_id=? AND read_at IS NULL AND deleted_at IS NULL', user.id)).n;
  });

  // 레터 열기. 받는 사람이 처음 열면 읽음으로 바꾸고 그 레터의 상단 알림도 읽음 처리한다.
  rpc('mail_get', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const m = await access(env, p.p_id, user.id);
    const [sender, recipients, files] = await Promise.all([
      first(env, `SELECT p.id AS user_id, ${DISPLAY} AS display_name, d.name AS department_name FROM profiles p LEFT JOIN departments d ON d.id=p.department_id WHERE p.id=?`, m.sender_id),
      all(env, `SELECT r.user_id, ${DISPLAY} AS display_name, d.name AS department_name, r.read_at
                  FROM mail_recipients r LEFT JOIN profiles p ON p.id=r.user_id LEFT JOIN departments d ON d.id=p.department_id
                 WHERE r.message_id=? ORDER BY display_name`, m.id),
      all(env, 'SELECT * FROM mail_attachments WHERE message_id=? ORDER BY sort_order', m.id),
    ]);
    let readAt = m.my_read_at;
    if (m.is_recipient && !readAt) {
      readAt = nowIso();
      await batch(env, [
        stmt(env, 'UPDATE mail_recipients SET read_at=? WHERE message_id=? AND user_id=? AND read_at IS NULL', readAt, m.id, user.id),
        stmt(env, "UPDATE groupware_notifications SET read_at=COALESCE(read_at,?) WHERE user_id=? AND related_entity_type='mail_message' AND related_entity_id=?", readAt, user.id, m.id),
      ]);
      // 상단 알림 숫자가 바로 줄도록 내 화면에 변경을 알린다.
      ctx.execCtx?.waitUntil(notify(env, user.id, { id: m.id, user_id: user.id, read_at: readAt }, { event: 'UPDATE' }));
    }
    return {
      id: m.id, subject: m.subject, body: JSON.parse(m.body_json), created_at: m.created_at, parent_id: m.parent_id,
      is_sender: !!m.is_sender, is_recipient: !!m.is_recipient, read_at: readAt,
      sender: sender || { user_id: m.sender_id, display_name: '(알 수 없음)', department_name: null },
      // 읽음 여부는 보낸 사람만 본다.
      recipients: recipients.map((r) => (m.is_sender ? r : { ...r, read_at: undefined })),
      attachments: files.map(attachmentOut),
    };
  });

  // 내 사서함에서 지우기(받은 레터·보낸 레터 모두). 다른 사람의 사서함에는 남는다.
  rpc('mail_delete', async (ctx, p) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const ids = [...new Set((Array.isArray(p.p_ids) ? p.p_ids : []).map(String))].slice(0, 90);
    if (!ids.length) return 0;
    const now = nowIso();
    const [a, b] = await batch(env, [
      stmt(env, `UPDATE mail_recipients SET deleted_at=?, read_at=COALESCE(read_at,?) WHERE user_id=? AND deleted_at IS NULL AND message_id IN (${placeholders(ids.length)})`, now, now, user.id, ...ids),
      stmt(env, `UPDATE mail_messages SET sender_deleted_at=? WHERE sender_id=? AND sender_deleted_at IS NULL AND id IN (${placeholders(ids.length)})`, now, user.id, ...ids),
    ]);
    return (a.meta?.changes ?? 0) + (b.meta?.changes ?? 0);
  });

  // 보내기(multipart): subject, body(편집기 문서 JSON), recipients(직원 id JSON 배열), parent_id(답장일 때), files(여러 개).
  router.add('POST', '/api/gw/mail/send', async (ctx) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    let form;
    try { form = await ctx.request.formData(); } catch { return fail(400, '잘못된 요청입니다.', 'invalid_request'); }

    const subject = String(form.get('subject') ?? '').trim();
    if (!subject) fail(400, '제목을 입력하세요.', 'empty_subject');
    if ([...subject].length > MAX_SUBJECT) fail(400, `제목은 ${MAX_SUBJECT}자까지 적을 수 있습니다.`, 'subject_too_long');
    const body = checkBody(parseJsonField(form.get('body'), null));

    const wanted = [...new Set((parseJsonField(form.get('recipients'), []) || []).map(String).filter((id) => id && id !== user.id))];
    if (!wanted.length) fail(400, '받는 사람을 고르세요.', 'no_recipients');
    if (wanted.length > MAIL_MAX_RECIPIENTS) fail(400, `받는 사람은 ${MAIL_MAX_RECIPIENTS}명까지 고를 수 있습니다.`, 'too_many_recipients');
    const approved = await all(env, `SELECT id FROM profiles WHERE membership_status='approved' AND id IN (${placeholders(wanted.length)})`, ...wanted);
    if (approved.length !== wanted.length) fail(404, '받는 사람을 찾을 수 없습니다.', 'recipient_not_found');

    const parentId = String(form.get('parent_id') ?? '').trim() || null;
    if (parentId) await access(env, parentId, user.id); // 볼 수 있는 레터에만 답장한다

    const files = form.getAll('files').filter((f) => f && typeof f !== 'string');
    if (files.length > MAIL_MAX_FILES) fail(400, `첨부는 ${MAIL_MAX_FILES}개까지 보낼 수 있습니다.`, 'too_many_files');
    let total = 0;
    const prepared = files.map((file) => {
      if (file.size < 1) fail(400, '빈 파일은 보낼 수 없습니다.', 'empty_file');
      if (file.size > CHAT_FILE_MAX_BYTES) fail(413, `파일은 하나에 ${CHAT_FILE_MAX_BYTES / 1048576}MB까지 보낼 수 있습니다.`, 'file_too_large');
      total += file.size;
      const name = safeFileName(file.name);
      const type = CHAT_FILE_TYPES[extOf(name)];
      if (!type) fail(415, `이 종류의 파일은 보낼 수 없습니다: ${name}`, 'file_type_not_allowed');
      return { file, name, type };
    });
    if (total > MAIL_MAX_TOTAL_BYTES) fail(413, `첨부는 모두 합쳐 ${MAIL_MAX_TOTAL_BYTES / 1048576}MB까지 보낼 수 있습니다.`, 'files_too_large');

    const id = uuid();
    const now = nowIso();
    const senderName = (await first(env, `SELECT ${DISPLAY} AS n FROM profiles p WHERE p.id=?`, user.id))?.n || '';
    const stored = [];
    try {
      for (const [i, f] of prepared.entries()) {
        const key = `mail/${uuid()}`;
        await env.FILES.put(key, await f.file.arrayBuffer(), { httpMetadata: { contentType: f.type } });
        stored.push({ id: uuid(), key, name: f.name, type: f.type, size: f.file.size, sort: i });
      }
      const notices = wanted.map((uid) => ({
        id: uuid(), user_id: uid, notification_type: 'mail', title: `새 사내레터 · ${senderName}`,
        message: [...subject].slice(0, 80).join(''), route: `/mailbox/${id}`,
        related_entity_type: 'mail_message', related_entity_id: id, read_at: null, created_at: now,
      }));
      await batch(env, [
        stmt(env, 'INSERT INTO mail_messages (id,sender_id,subject,body_json,body_text,parent_id,created_at) VALUES (?,?,?,?,?,?,?)',
          id, user.id, subject, JSON.stringify(body), extractBoardDocumentText(body).slice(0, 2000), parentId, now),
        ...wanted.map((uid) => stmt(env, 'INSERT INTO mail_recipients (message_id,user_id,created_at) VALUES (?,?,?)', id, uid, now)),
        ...stored.map((s) => stmt(env, 'INSERT INTO mail_attachments (id,message_id,name,type,size,r2_key,created_at,sort_order) VALUES (?,?,?,?,?,?,?,?)',
          s.id, id, s.name, s.type, s.size, s.key, now, s.sort)),
        ...notices.map((n) => stmt(env,
          'INSERT INTO groupware_notifications (id,user_id,notification_type,title,message,route,related_entity_type,related_entity_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          n.id, n.user_id, n.notification_type, n.title, n.message, n.route, n.related_entity_type, n.related_entity_id, n.created_at)),
      ]);
      ctx.execCtx.waitUntil(Promise.all(notices.map((n) => notify(env, n.user_id, n))));
      // 휴대폰 알림톡: 제목·보낸 사람만, '열기'로 레터 화면.
      ctx.execCtx.waitUntil(alimtalkNotify(env, {
        userIds: wanted, kind: '사내레터', guide: '새 사내레터가 도착했습니다.', title: subject, sender: senderName,
        path: `mailbox/${id}`, channel: 'letter', ref: id, actorId: user.id,
      }));
    } catch (e) {
      for (const s of stored) await env.FILES.delete(s.key);
      throw e;
    }
    return { id, created_at: now };
  });

  // 첨부 받기: 보낸 사람·받는 사람만. 이미지는 화면에 바로(inline), 나머지는 내려받기로.
  router.add('GET', '/api/gw/mail/file', async (ctx) => {
    const { env } = ctx;
    const { user } = await requireMember(ctx);
    const a = await first(env, 'SELECT * FROM mail_attachments WHERE id=?', String(ctx.query.id ?? ''));
    if (!a) fail(404, '파일을 찾을 수 없습니다.', 'not_found');
    await access(env, a.message_id, user.id).catch(() => fail(404, '파일을 찾을 수 없습니다.', 'not_found'));
    if (!a.r2_key) fail(410, '10일이 지나 파일을 구글 드라이브로 옮겼습니다.', 'file_archived');
    const obj = await env.FILES.get(a.r2_key);
    if (!obj) fail(404, '서버에서 파일을 찾을 수 없습니다.', 'file_expired');
    return new Response(obj.body, {
      headers: {
        'Content-Type': a.type,
        'Content-Disposition': `${isImageType(a.type) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  });
}
