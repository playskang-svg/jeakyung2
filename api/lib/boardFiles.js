// 게시판 파일: 업로드(R2) · 권한 확인 후 스트리밍 · 서명 URL · 첨부 정리.
// 원본: edge function board-image-upload / board-attachment-cleanup, SQL register_inline_board_image,
// register_board_attachment, get_board_attachment_path, can_read_board_attachment_path,
// collect/select/finalize_board_attachment_cleanup, get_admin_file_cleanup_details.
// R2 키는 원본 Storage 경로와 같다: <board>/<user>/<inline|general>/<post>/<uuid>[.ext | -name].
import { all, first, nowIso, placeholders, run, stmt, batch, uuid } from './db.js';
import { HttpError, fail, json } from './http.js';
import { requireRole, requireUser } from './auth.js';
import { rpc } from './rpc.js';
import {
  postVisibleBinds, postVisibleSql, openBoardAccess, BoardAccess, loadActor,
} from './boardAccess.js';
import {
  EXTENSION_BY_FORMAT, MAX_INLINE_IMAGE_BYTES, MAX_PIXELS, MIME_BY_FORMAT, detectFormat, readDimensions,
} from './boardImage.js';

const MB = 1048576;
const BLOCKED_EXT = /\.(exe|dll|bat|cmd|com|scr|msi|js|jar|sh|ps1)$/i;
// 원본 버킷(groupware-board-attachments)의 allowed_mime_types.
export const GENERAL_MIME_ALLOWLIST = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'text/plain', 'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const SAFE_FILE = /[^a-zA-Z0-9._-]+/g;
const BOARD_KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/(inline|general)\/[0-9a-f-]{36}\/./i;
const SIGNED_TTL_SECONDS = 120;
const clamp = (value, fallback, min, max) => Math.min(Math.max(value == null || Number.isNaN(Number(value)) ? fallback : Number(value), min), max);
const inHours = (hours) => new Date(Date.now() + hours * 3600e3).toISOString();

// ---------- 서명 URL ----------
let secretCache = null;
async function signingSecret(env) {
  if (env.BOARD_FILE_SECRET) return env.BOARD_FILE_SECRET;
  if (secretCache) return secretCache;
  let row = await first(env, "SELECT value FROM internal_secrets WHERE key='board_file_signing'");
  if (!row) {
    const fresh = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await run(env, "INSERT OR IGNORE INTO internal_secrets (key,value) VALUES ('board_file_signing',?)", fresh);
    row = await first(env, "SELECT value FROM internal_secrets WHERE key='board_file_signing'");
  }
  secretCache = row.value;
  return secretCache;
}

async function hmacHex(env, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(await signingSecret(env)),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const timingSafeEqual = (a, b) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

export async function signAttachmentUrl(env, attachmentId, userId) {
  const exp = Math.floor(Date.now() / 1000) + SIGNED_TTL_SECONDS;
  const sig = await hmacHex(env, `${attachmentId}.${userId}.${exp}`);
  return `/api/gw/boards/attachments/${attachmentId}/file?u=${userId}&e=${exp}&s=${sig}`;
}

// 서명이 맞고 만료 전이면 서명에 박힌 사용자 id, 아니면 null.
async function userFromSignature(env, attachmentId, query) {
  const { u, e, s } = query;
  if (!u || !e || !s || Number(e) < Date.now() / 1000) return null;
  return timingSafeEqual(await hmacHex(env, `${attachmentId}.${u}.${e}`), String(s)) ? u : null;
}

// ---------- 첨부 읽기 권한 (get_board_attachment_path + 분류·글 제한 패치) ----------
export async function authorizeAttachmentRead(env, access, attachmentId) {
  const a = await first(env,
    `SELECT * FROM board_attachments WHERE id=? AND deleted_at IS NULL
       AND (lifecycle_status='active' OR (lifecycle_status='pending' AND uploaded_by=?))`, attachmentId, access.userId);
  const post = a?.post_id ? await first(env,
    `SELECT p.* FROM board_posts p WHERE p.id=? AND p.deleted_at IS NULL AND p.status<>'deleted' AND ${postVisibleSql('p')}`,
    a.post_id, ...postVisibleBinds(access.userId)) : null;
  if (!a || !post) fail(403, 'attachment_access_denied', '42501');
  await access.loadBoards([a.board_id]);
  const ok = access.canSeeDraft(post)
    && access.can(a.board_id, 'detail_read')
    && (a.purpose !== 'general_attachment' || (access.can(a.board_id, 'attachment_view') && access.can(a.board_id, 'attachment_download')));
  if (!ok) fail(403, 'attachment_access_denied', '42501');
  return a;
}

// rpc get_board_attachment_path: 프론트가 <img src> 로 바로 쓰는 서명된 주소를 함께 준다.
rpc('get_board_attachment_path', async (ctx, params) => {
  const access = await openBoardAccess(ctx);
  const a = await authorizeAttachmentRead(ctx.env, access, params.p_attachment_id);
  return {
    storage_path: a.storage_path, original_name: a.original_name, mime_type: a.mime_type, purpose: a.purpose,
    url: await signAttachmentUrl(ctx.env, a.id, access.userId),
  };
});

const asciiName = (name) => name.replace(/[^\x20-\x7e]|["\\]/g, '_');

async function serveAttachment(ctx) {
  const { env } = ctx;
  const attachmentId = ctx.params.id;
  let userId = await userFromSignature(env, attachmentId, ctx.query);
  if (!userId) userId = (await requireUser(ctx)).id;
  // 서명 주소로 들어오면 서명에 박힌 사용자로 권한을 다시 확인한다(그 사이 권한이 회수됐을 수 있다).
  const access = ctx._boardAccess ?? new BoardAccess(env, await loadActor(env, userId));
  const a = await authorizeAttachmentRead(env, access, attachmentId);
  const object = await env.FILES.get(a.storage_path);
  if (!object) fail(404, 'attachment_file_missing', 'P0002');
  const isImage = /^image\/(jpeg|png|webp|gif)$/.test(a.mime_type);
  const inline = isImage && ctx.query.download !== '1';
  const headers = new Headers({
    'Content-Type': a.mime_type,
    'Content-Length': String(object.size),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${asciiName(a.original_name)}"; filename*=UTF-8''${encodeURIComponent(a.original_name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=60',
  });
  return new Response(object.body, { headers });
}

// ---------- 업로드 공통 ----------
async function readUpload(ctx) {
  let form;
  try { form = await ctx.request.formData(); } catch { throw new HttpError(400, 'invalid_upload_request', '22023'); }
  const file = form.get('file');
  const boardId = String(form.get('board_id') ?? '');
  const postId = String(form.get('post_id') ?? '');
  if (!file || typeof file === 'string' || !boardId || !postId) throw new HttpError(400, 'invalid_upload_request', '22023');
  return { form, file, boardId, postId };
}

async function loadEditablePost(env, access, boardId, postId) {
  const post = await first(env, 'SELECT * FROM board_posts WHERE id=? AND board_id=? AND deleted_at IS NULL', postId, boardId);
  await access.loadBoards([boardId]);
  if (!post || !access.can(boardId, 'attachment_upload') || !access.canEditPost(post)) fail(403, 'attachment_upload_denied', '42501');
  return post;
}

const fnWrapper = (handler) => async (ctx) => {
  try {
    return await handler(ctx);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error('board file error', e?.stack || e);
    return json({ error: 'image_upload_failed' }, 400);
  }
};

// 현재 글에 붙은(정리 후보·삭제 제외) 첨부 합계/개수.
async function currentUsage(env, postId, excludeId = null) {
  const row = await first(env,
    `SELECT COALESCE(SUM(file_size),0) AS total,
            SUM(CASE WHEN purpose='inline_image' THEN 1 ELSE 0 END) AS inline_count
       FROM board_attachments
      WHERE post_id=? AND deleted_at IS NULL AND lifecycle_status<>'cleanup_candidate' AND (? IS NULL OR id<>?)`,
    postId, excludeId, excludeId);
  return { total: Number(row.total), inlineCount: Number(row.inline_count ?? 0) };
}

// register_inline_board_image + board-image-upload 함수.
export async function uploadInlineBoardImage(ctx) {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  const { form, file, boardId, postId } = await readUpload(ctx);
  const originalName = String(form.get('original_name') ?? file.name ?? 'image');
  const replaces = String(form.get('replaces_attachment_id') ?? '') || null;

  if (file.size < 1 || file.size > MAX_INLINE_IMAGE_BYTES) throw new HttpError(413, 'inline_image_size_exceeded', '22023');
  if (!Object.values(MIME_BY_FORMAT).includes(file.type)) throw new HttpError(415, 'image_type_not_allowed', '22023');
  if (!/\.(jpe?g|png|webp|gif)$/i.test(originalName)) throw new HttpError(415, 'image_extension_not_allowed', '22023');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = detectFormat(bytes);
  if (!format || MIME_BY_FORMAT[format] !== file.type) throw new HttpError(415, 'image_signature_mismatch', '22023');
  const dims = readDimensions(format, bytes);
  if (!dims) throw new HttpError(400, '이미지를 해석할 수 없습니다. 손상되지 않은 이미지인지 확인해 주세요.', '22023');
  if (dims.width * dims.height > MAX_PIXELS) throw new HttpError(422, 'invalid_image_dimensions', '22023');

  const post = await loadEditablePost(env, access, boardId, postId);
  const settings = access.board(boardId).settings;
  if (!settings.allow_images) fail(403, 'images_disabled', '42501');

  // 24시간이 지난 미등록(pending) 이미지는 정리 후보로 돌린다.
  await run(env,
    `UPDATE board_attachments SET lifecycle_status='cleanup_candidate', removed_at=COALESCE(removed_at,?)
      WHERE post_id=? AND lifecycle_status='pending' AND cleanup_after<=? AND deleted_at IS NULL`, nowIso(), postId, nowIso());

  const maxBytes = clamp(settings.max_inline_image_size_mb, 10, 1, 10) * MB;
  const maxImages = clamp(settings.max_inline_images, 20, 1, 20);
  const maxTotal = clamp(settings.max_total_attachment_mb, 50, 1, 50) * MB;
  if (file.size > maxBytes) fail(400, 'inline_image_size_exceeded', '22023');
  if (replaces) {
    const target = await first(env,
      `SELECT 1 AS ok FROM board_attachments WHERE id=? AND post_id=? AND purpose='inline_image' AND deleted_at IS NULL AND lifecycle_status IN ('pending','active')`, replaces, postId);
    if (!target) fail(403, 'invalid_replacement_attachment', '42501');
  }
  const usage = await currentUsage(env, postId, null);
  if (usage.inlineCount >= maxImages && !replaces) fail(400, 'inline_image_count_exceeded', '22023');
  const without = replaces ? await currentUsage(env, postId, replaces) : usage;
  if (without.total + file.size > maxTotal) fail(400, 'attachment_total_size_exceeded', '22023');

  const id = uuid();
  const key = `${boardId}/${access.userId}/inline/${postId}/${uuid()}.${EXTENSION_BY_FORMAT[format]}`;
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: MIME_BY_FORMAT[format] }, customMetadata: { uploader: access.userId } });
  const name = originalName.slice(0, 255);
  try {
    await run(env,
      `INSERT INTO board_attachments (id,board_id,post_id,storage_path,original_name,mime_type,file_size,uploaded_by,purpose,lifecycle_status,
         image_width,image_height,image_format,alignment,display_size,cleanup_after)
       VALUES (?,?,?,?,?,?,?,?,'inline_image','pending',?,?,?,'center','medium',?)`,
      id, boardId, postId, key, name, MIME_BY_FORMAT[format], file.size, access.userId, dims.width, dims.height, format, inHours(24));
  } catch (e) {
    await env.FILES.delete(key);
    throw e;
  }
  return json({ attachment: { id, original_name: name, mime_type: MIME_BY_FORMAT[format], file_size: file.size, image_width: dims.width, image_height: dims.height, purpose: 'inline_image' } });
}

// register_board_attachment + 업로드. 원본은 Storage 직접 업로드 → rpc 등록 두 단계였으나 한 요청으로 합쳤다.
export async function uploadGeneralAttachment(ctx) {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  const { file, boardId, postId } = await readUpload(ctx);
  const originalName = String(file.name ?? 'attachment');
  const mime = file.type || 'application/octet-stream';

  await loadEditablePost(env, access, boardId, postId);
  const settings = access.board(boardId).settings;
  if (!settings.allow_attachments) fail(403, 'attachments_disabled', '42501');
  const maxBytes = clamp(settings.max_file_size_mb, 20, 1, 20) * MB;
  const maxTotal = clamp(settings.max_total_attachment_mb, 50, 1, 50) * MB;
  if (file.size < 1 || file.size > maxBytes) fail(400, 'attachment_size_exceeded', '22023');
  if (BLOCKED_EXT.test(originalName) || !GENERAL_MIME_ALLOWLIST.has(mime)) fail(400, 'attachment_type_blocked', '22023');
  const usage = await currentUsage(env, postId, null);
  if (usage.total + file.size > maxTotal) fail(400, 'attachment_total_size_exceeded', '22023');

  const safeName = originalName.normalize('NFKC').replace(SAFE_FILE, '-').replace(/^-+|-+$/g, '') || 'attachment';
  const id = uuid();
  const key = `${boardId}/${access.userId}/general/${postId}/${uuid()}-${safeName}`;
  await env.FILES.put(key, file.stream(), { httpMetadata: { contentType: mime }, customMetadata: { uploader: access.userId } });
  const name = originalName.slice(0, 255);
  try {
    await batch(env, [
      stmt(env, `INSERT INTO board_attachments (id,board_id,post_id,storage_path,original_name,mime_type,file_size,uploaded_by,purpose,lifecycle_status)
                 VALUES (?,?,?,?,?,?,?,?,'general_attachment','active')`, id, boardId, postId, key, name, mime, file.size, access.userId),
      stmt(env, `UPDATE board_posts SET attachment_count=(SELECT COUNT(*) FROM board_attachments a WHERE a.post_id=? AND a.deleted_at IS NULL AND a.lifecycle_status='active') WHERE id=?`, postId, postId),
    ]);
  } catch (e) {
    await env.FILES.delete(key);
    throw e;
  }
  return json({ attachment: { id, original_name: name, mime_type: mime, file_size: file.size, purpose: 'general_attachment' } });
}

// ---------- 첨부 정리 ----------
// 살아 있는 글 본문이 아직 가리키는 첨부는 유예가 지났어도 건너뛴다. 본문에 id 문자열이 있는지만 본다(보수적).
const NOT_REFERENCED = `NOT EXISTS (SELECT 1 FROM board_posts p WHERE p.deleted_at IS NULL AND instr(p.content_document, a.id) > 0)`;

// collect_board_attachment_cleanup_targets. 지움 표시 + 유예 경과 첨부, 그리고 기록 없이 하루 넘게 남은 R2 파일(orphan).
export async function collectCleanupTargets(env, limit = 200) {
  const take = Math.max(Number(limit) || 200, 1);
  const attachments = await all(env,
    `SELECT 'attachment' AS kind, a.id AS attachment_id, a.storage_path, a.file_size FROM board_attachments a
      WHERE a.lifecycle_status='cleanup_candidate' AND a.deleted_at IS NULL AND a.cleanup_after IS NOT NULL AND a.cleanup_after<=?
        AND ${NOT_REFERENCED} ORDER BY a.storage_path LIMIT ?`, nowIso(), take);
  const orphans = attachments.length < take ? await findOrphans(env, take - attachments.length) : [];
  return [...attachments, ...orphans];
}

// shortcut: R2 목록은 한 번에 1000개씩 최대 3쪽만 훑고, 다음 실행이 이어 받도록 커서를 internal_secrets 에 둔다. 버킷이 매우 커지면 한 바퀴 도는 데 여러 날이 걸린다.
async function findOrphans(env, limit) {
  const cursorRow = await first(env, "SELECT value FROM internal_secrets WHERE key='board_cleanup_cursor'");
  let cursor = cursorRow?.value || undefined;
  const found = [];
  const cutoff = Date.now() - 24 * 3600e3;
  for (let page = 0; page < 3 && found.length < limit; page += 1) {
    const listing = await env.FILES.list({ limit: 1000, cursor });
    const keys = listing.objects.filter((o) => BOARD_KEY.test(o.key) && o.uploaded.getTime() < cutoff);
    for (let i = 0; i < keys.length; i += 300) {
      const slice = keys.slice(i, i + 300);
      const known = new Set((await all(env,
        'SELECT storage_path FROM board_attachments WHERE storage_path IN (SELECT value FROM json_each(?))',
        JSON.stringify(slice.map((o) => o.key)))).map((r) => r.storage_path));
      for (const o of slice) if (!known.has(o.key)) found.push({ kind: 'orphan', attachment_id: null, storage_path: o.key, file_size: o.size });
    }
    cursor = listing.truncated ? listing.cursor : undefined;
    if (!listing.truncated) break;
  }
  if (cursor) await run(env, "INSERT OR REPLACE INTO internal_secrets (key,value) VALUES ('board_cleanup_cursor',?)", cursor);
  else await run(env, "DELETE FROM internal_secrets WHERE key='board_cleanup_cursor'");
  return found.slice(0, limit);
}

// select_board_attachment_cleanup_targets: 관리자가 고른 것만. 유예는 보지 않고, 본문이 가리키는 것은 건너뛴다.
export async function selectCleanupTargets(env, ids) {
  const list = (ids ?? []).filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)).slice(0, 200);
  if (!list.length) return [];
  return all(env,
    `SELECT 'attachment' AS kind, a.id AS attachment_id, a.storage_path, a.file_size FROM board_attachments a
      WHERE a.id IN (${placeholders(list.length)}) AND a.lifecycle_status='cleanup_candidate' AND a.deleted_at IS NULL
        AND ${NOT_REFERENCED} ORDER BY a.storage_path`, ...list);
}

// finalize_board_attachment_cleanup: 파일이 실제로 지워진 첨부만 기록에 반영한다.
export async function finalizeCleanup(env, ids) {
  if (!ids.length) return 0;
  const res = await run(env,
    `UPDATE board_attachments SET deleted_at=?, lifecycle_status='deleted' WHERE id IN (${placeholders(ids.length)}) AND deleted_at IS NULL`,
    nowIso(), ...ids);
  return res.meta?.changes ?? 0;
}

// 사람(최고 관리자)과 예약 실행(scheduled)이 같이 쓴다. 파일을 먼저 지우고, 지워진 것만 기록에 반영한다.
export async function runBoardAttachmentCleanup(env, { dryRun = false, attachmentIds = [], calledBy = 'schedule' } = {}) {
  const selecting = attachmentIds.length > 0;
  const targets = selecting ? await selectCleanupTargets(env, attachmentIds) : await collectCleanupTargets(env, 200);
  const summary = {
    called_by: calledBy,
    selected: selecting ? Math.min(attachmentIds.length, 200) : null,
    skipped_in_use: selecting ? Math.min(attachmentIds.length, 200) - targets.length : null,
    attachments: targets.filter((t) => t.kind === 'attachment').length,
    orphans: targets.filter((t) => t.kind === 'orphan').length,
    freed_bytes: targets.reduce((sum, t) => sum + Number(t.file_size ?? 0), 0),
  };
  if (dryRun) return { dry_run: true, ...summary };
  if (!targets.length) return { dry_run: false, ...summary, removed: 0, finalized: 0 };
  await env.FILES.delete(targets.map((t) => t.storage_path));
  const finalizedIds = targets.filter((t) => t.kind === 'attachment').map((t) => t.attachment_id);
  const finalized = await finalizeCleanup(env, finalizedIds);
  return { dry_run: false, ...summary, removed: targets.length, finalized };
}

async function cleanupHandler(ctx) {
  await requireRole(ctx, 'super_admin').catch((e) => {
    if (e instanceof HttpError && e.status === 403) throw new HttpError(403, 'super_admin_required', '42501');
    if (e instanceof HttpError && e.status === 401) throw new HttpError(401, 'authentication_required', '42501');
    throw e;
  });
  const body = await ctx.body();
  const ids = Array.isArray(body?.attachmentIds) ? body.attachmentIds.filter((x) => typeof x === 'string') : [];
  return json(await runBoardAttachmentCleanup(ctx.env, { dryRun: body?.dryRun === true, attachmentIds: ids, calledBy: 'super_admin' }));
}

// get_admin_file_cleanup_details
rpc('get_admin_file_cleanup_details', async (ctx) => {
  const access = await openBoardAccess(ctx);
  if (!access.isMembershipAdmin) fail(403, 'membership_admin_required', '42501');
  const largest = await first(ctx.env,
    `SELECT a.original_name,a.file_size,a.purpose,b.name AS board_name,a.created_at FROM board_attachments a JOIN boards b ON b.id=a.board_id
      WHERE a.deleted_at IS NULL ORDER BY a.file_size DESC, a.created_at DESC LIMIT 1`);
  const candidates = await all(ctx.env,
    `SELECT a.id,a.original_name,a.file_size,a.purpose,b.name AS board_name,a.cleanup_after,a.created_at FROM board_attachments a JOIN boards b ON b.id=a.board_id
      WHERE a.deleted_at IS NULL AND a.lifecycle_status='cleanup_candidate'
      ORDER BY a.cleanup_after IS NULL, a.cleanup_after, a.file_size DESC LIMIT 50`);
  return { largest_file: largest ?? null, cleanup_candidates: candidates };
});

export function registerBoardFiles(router) {
  router.add('POST', '/api/gw/fn/board-image-upload', fnWrapper(uploadInlineBoardImage));
  router.add('POST', '/api/gw/fn/board-attachment-upload', fnWrapper(uploadGeneralAttachment));
  router.add('POST', '/api/gw/fn/board-attachment-cleanup', fnWrapper(cleanupHandler));
  router.add('GET', '/api/gw/boards/attachments/:id/file', async (ctx) => {
    try { return await serveAttachment(ctx); } catch (e) {
      if (e instanceof HttpError) return json({ error: { message: e.message, code: e.code } }, e.status);
      throw e;
    }
  });
}

