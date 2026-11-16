// portal: 출퇴근(attendance_records), 구글 활동 기록(google_activity_logs), 관리자 시스템 사용량.
// 원본 202609030021/22, 202611030005, 202611070001, 202607310004. 첨부 정리(board-attachment-cleanup)와 get_admin_file_cleanup_details 는 boards 담당(api/lib/boardFiles.js)이 가진다.
import { rpc } from '../lib/rpc.js';
import { all, first, run, uuid, nowIso, parseJson } from '../lib/db.js';
import { fail } from '../lib/http.js';
import { requireMember, requireRole } from '../lib/auth.js';
import { bad, toInt, toUuid, seoulDate, DATE_RE, GOOGLE_KINDS, logGoogleActivity } from '../lib/portalUtil.js';

// ---- 출퇴근 ---------------------------------------------------------------------------------
// 시각은 서버가 찍는다. 이미 적힌 시각은 고칠 수 없다(DB 방아쇠가 한 번 더 막는다).
const minutes = (r) => (r.checked_in_at && r.checked_out_at ? Math.round((Date.parse(r.checked_out_at) - Date.parse(r.checked_in_at)) / 60000) : null);

// 날짜 인자: 비어 있으면 기본값, 있으면 YYYY-MM-DD 여야 한다(원본의 date 캐스팅).
function dateArg(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!DATE_RE.test(String(value)) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) bad('날짜 형식이 올바르지 않습니다.', 'invalid_date');
  return String(value);
}
const daysAgo = (n) => seoulDate(Date.now() - n * 864e5);

function registerAttendance() {
  rpc('punch_in', async (ctx) => {
    const { user } = await requireMember(ctx);
    const now = nowIso();
    const row = await first(ctx.env,
      `INSERT INTO attendance_records (id,profile_id,work_date,checked_in_at,created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(profile_id,work_date) DO UPDATE SET checked_in_at=excluded.checked_in_at WHERE attendance_records.checked_in_at IS NULL
       RETURNING *`, uuid(), user.id, seoulDate(), now, now);
    if (!row) fail(409, '오늘 출근은 이미 기록되어 있습니다.', '23505');
    return row;
  });

  rpc('punch_out', async (ctx) => {
    const { user } = await requireMember(ctx);
    const today = seoulDate();
    const row = await first(ctx.env,
      `UPDATE attendance_records SET checked_out_at=? WHERE profile_id=? AND work_date=? AND checked_in_at IS NOT NULL AND checked_out_at IS NULL RETURNING *`,
      nowIso(), user.id, today);
    if (row) return row;
    const existing = await first(ctx.env, 'SELECT * FROM attendance_records WHERE profile_id=? AND work_date=?', user.id, today);
    if (!existing?.checked_in_at) bad('출근을 먼저 기록해 주세요.', '22023');
    return fail(409, '오늘 퇴근은 이미 기록되어 있습니다.', '23505');
  });

  rpc('get_my_attendance', async (ctx, p) => {
    const { user } = await requireMember(ctx);
    const from = dateArg(p?.p_from, daysAgo(30));
    const to = dateArg(p?.p_to, seoulDate());
    const rows = await all(ctx.env,
      'SELECT work_date,checked_in_at,checked_out_at FROM attendance_records WHERE profile_id=? AND work_date BETWEEN ? AND ? ORDER BY work_date DESC', user.id, from, to);
    return rows.map((r) => ({ ...r, worked_minutes: minutes(r) }));
  });

  rpc('get_member_attendance', async (ctx, p) => {
    await requireRole(ctx, 'admin');
    const from = dateArg(p?.p_from, daysAgo(30));
    const to = dateArg(p?.p_to, seoulDate());
    const profileId = toUuid(p?.p_profile_id);
    const limit = Math.min(Math.max(toInt(p?.p_limit, 500), 1), 2000);
    const rows = await all(ctx.env,
      `SELECT a.profile_id,
              coalesce(nullif(p.preferred_name,''), nullif(p.full_name,''), p.name) AS display_name,
              d.name AS department_name, a.work_date, a.checked_in_at, a.checked_out_at
         FROM attendance_records a
         JOIN profiles p ON p.id=a.profile_id
         LEFT JOIN departments d ON d.id=p.department_id
        WHERE (? IS NULL OR a.profile_id=?) AND a.work_date BETWEEN ? AND ?
        ORDER BY a.work_date DESC, display_name LIMIT ?`, profileId, profileId, from, to, limit);
    return rows.map((r) => ({ ...r, worked_minutes: minutes(r) }));
  });
}

// ---- 구글 활동 기록 -----------------------------------------------------------------------------
function registerGoogleLogs() {
  rpc('log_google_activity', async (ctx, p) => {
    const { user } = await requireMember(ctx);
    if (!GOOGLE_KINDS.includes(p?.p_kind)) bad('invalid_google_activity_kind', 'invalid_google_activity_kind');
    return logGoogleActivity(ctx.env, user.id, p.p_kind, p.p_title, p.p_target_id, p.p_url);
  });

  rpc('admin_get_google_activity_logs', async (ctx, p) => {
    await requireRole(ctx, 'admin');
    const limit = Math.min(Math.max(toInt(p?.p_limit, 200), 1), 1000);
    return all(ctx.env,
      `SELECT l.id,l.kind,l.title,l.url,l.created_at, coalesce(p.name,'(탈퇴 회원)') AS user_name, p.email AS user_email
         FROM google_activity_logs l LEFT JOIN profiles p ON p.id=l.user_id ORDER BY l.created_at DESC LIMIT ?`, limit);
  });

  // 승인된 직원이면 누가 어떤 문서를 만들었는지(이름·파일 이름·링크·일시)만 읽는다.
  rpc('get_doc_create_logs', async (ctx, p) => {
    await requireMember(ctx);
    const limit = Math.min(Math.max(toInt(p?.p_limit, 100), 1), 300);
    return all(ctx.env,
      `SELECT l.id,l.title,l.url,l.created_at, coalesce(p.name,'(탈퇴 회원)') AS user_name
         FROM google_activity_logs l LEFT JOIN profiles p ON p.id=l.user_id WHERE l.kind='doc_create' ORDER BY l.created_at DESC LIMIT ?`, limit);
  });
}

// ---- 시스템 사용량 ------------------------------------------------------------------------------
// 첨부파일의 R2 키는 board_attachments.storage_path 와 같다(api/lib/boardFiles.js). 프로필 사진·결재 첨부도 같은 버킷에 있어
// 게시판 파일 형식(<board>/<user>/<inline|general>/<post>/<file>)인 객체만 센다.
const BOARD_KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/(inline|general)\/[0-9a-f-]{36}\/./i;
const R2_LIST_PAGES = 5; // 한 페이지 1000개. 무료 플랜 R2 연산 한도 때문에 5000개까지만 센다.

// 테이블이 없거나 구조가 달라도 사용량 화면 전체가 죽지 않게, 조각마다 실패하면 기본값을 쓴다.
async function safe(load, fallback) {
  try { return (await load()) ?? fallback; } catch (e) { console.error('usage', e?.message || e); return fallback; }
}
const n = (v) => Number(v ?? 0);

async function r2Usage(env, trackedKeys) {
  const total = { objects: 0, bytes: 0 };
  let objects = 0; let bytes = 0; let orphanObjects = 0; let orphanBytes = 0; let cursor;
  for (let page = 0; page < R2_LIST_PAGES; page += 1) {
    const listed = await env.FILES.list({ cursor, limit: 1000 });
    for (const o of listed.objects) {
      total.objects += 1; total.bytes += o.size;
      if (!BOARD_KEY.test(o.key)) continue;
      objects += 1; bytes += o.size;
      if (!trackedKeys.has(o.key)) { orphanObjects += 1; orphanBytes += o.size; }
    }
    if (!listed.truncated) break;
    cursor = listed.cursor;
  }
  return { object_count: objects, object_bytes: bytes, orphan_object_count: orphanObjects, orphan_object_bytes: orphanBytes, r2_total: total };
}

async function systemUsage(env) {
  const now = nowIso();
  const since30 = new Date(Date.now() - 30 * 864e5).toISOString();
  const day30 = daysAgo(29);

  const members = await safe(() => first(env,
    `SELECT count(*) total, coalesce(sum(membership_status='pending'),0) pending, coalesce(sum(membership_status='approved'),0) approved,
            coalesce(sum(membership_status='rejected'),0) rejected, coalesce(sum(membership_status='locked'),0) locked,
            coalesce(sum(membership_status='resigned'),0) resigned FROM profiles`), {});
  const dashboards = await safe(() => first(env,
    `SELECT count(*) widgets_total, coalesce(sum(is_active=1 AND archived_at IS NULL),0) active, coalesce(sum(archived_at IS NOT NULL),0) archived,
            (SELECT count(*) FROM dashboard_widget_assignments) assignments, (SELECT count(*) FROM user_dashboard_preferences) preferences
       FROM dashboard_widgets`), {});
  const content = await safe(() => first(env,
    `SELECT (SELECT count(*) FROM boards) boards_total,
            (SELECT count(*) FROM boards WHERE is_active=1 AND archived_at IS NULL) boards_active,
            (SELECT count(*) FROM boards WHERE archived_at IS NOT NULL) boards_archived,
            (SELECT count(*) FROM board_posts) posts_total,
            (SELECT count(*) FROM board_posts WHERE status='published' AND deleted_at IS NULL) posts_published,
            (SELECT count(*) FROM board_posts WHERE status='draft' AND deleted_at IS NULL) posts_draft,
            (SELECT count(*) FROM board_posts WHERE status='hidden' AND deleted_at IS NULL) posts_hidden,
            (SELECT count(*) FROM board_posts WHERE status='deleted' OR deleted_at IS NOT NULL) posts_deleted,
            (SELECT count(*) FROM board_comments) comments_total,
            (SELECT count(*) FROM board_comments WHERE deleted_at IS NOT NULL) comments_deleted,
            (SELECT count(*) FROM board_reactions) reactions_total,
            (SELECT count(*) FROM board_post_views WHERE viewed_on >= ?) post_views_30d`, day30), {});
  const attachments = await safe(() => first(env,
    `SELECT count(*) records_total,
            coalesce(sum(deleted_at IS NOT NULL),0) deleted_metadata,
            coalesce(sum(deleted_at IS NULL AND lifecycle_status='active'),0) active,
            coalesce(sum(deleted_at IS NULL AND lifecycle_status='pending'),0) pending,
            coalesce(sum(deleted_at IS NULL AND lifecycle_status='cleanup_candidate'),0) cleanup_candidates,
            coalesce(sum(deleted_at IS NULL AND purpose='inline_image' AND lifecycle_status<>'cleanup_candidate'),0) inline_images,
            coalesce(sum(deleted_at IS NULL AND purpose='general_attachment' AND lifecycle_status<>'cleanup_candidate'),0) general_files,
            coalesce(sum(CASE WHEN deleted_at IS NULL THEN file_size END),0) tracked_bytes,
            coalesce(sum(CASE WHEN deleted_at IS NULL AND lifecycle_status='active' THEN file_size END),0) active_bytes,
            coalesce(sum(CASE WHEN deleted_at IS NULL AND lifecycle_status='pending' THEN file_size END),0) pending_bytes,
            coalesce(sum(CASE WHEN deleted_at IS NULL AND lifecycle_status='cleanup_candidate' THEN file_size END),0) cleanup_bytes,
            coalesce(sum(deleted_at IS NULL AND lifecycle_status='cleanup_candidate' AND cleanup_after <= ?),0) due_cleanup_count,
            coalesce(sum(CASE WHEN deleted_at IS NULL AND lifecycle_status='cleanup_candidate' AND cleanup_after <= ? THEN file_size END),0) due_cleanup_bytes
       FROM board_attachments`, now, now), {});

  const tracked = new Set((await safe(() => all(env, 'SELECT storage_path FROM board_attachments WHERE deleted_at IS NULL'), [])).map((r) => r.storage_path));
  const storage = await safe(() => r2Usage(env, tracked), { object_count: 0, object_bytes: 0, orphan_object_count: 0, orphan_object_bytes: 0, r2_total: { objects: 0, bytes: 0 } });

  const [boards, posts, comments, files] = await Promise.all([
    safe(() => all(env, 'SELECT id,name,slug,board_type,is_active,archived_at,settings FROM boards ORDER BY name'), []),
    safe(() => all(env, "SELECT board_id, count(*) c FROM board_posts WHERE status<>'deleted' AND deleted_at IS NULL GROUP BY board_id"), []),
    safe(() => all(env, 'SELECT board_id, count(*) c FROM board_comments WHERE deleted_at IS NULL GROUP BY board_id'), []),
    safe(() => all(env,
      `SELECT board_id, count(*) c, coalesce(sum(file_size),0) bytes,
              coalesce(sum(purpose='inline_image'),0) inline_images, coalesce(sum(purpose='general_attachment'),0) general_files
         FROM board_attachments WHERE deleted_at IS NULL AND lifecycle_status<>'cleanup_candidate' GROUP BY board_id`), []),
  ]);
  const cleanupByBoard = await safe(() => all(env, "SELECT board_id, count(*) c FROM board_attachments WHERE deleted_at IS NULL AND lifecycle_status='cleanup_candidate' GROUP BY board_id"), []);
  const by = (rows) => new Map(rows.map((r) => [r.board_id, r]));
  const [pm, cm, fm, km] = [by(posts), by(comments), by(files), by(cleanupByBoard)];
  const boardRows = boards.map((b) => {
    const s = parseJson(b.settings, {}) ?? {};
    const f = fm.get(b.id);
    return {
      id: b.id, name: b.name, slug: b.slug, board_type: b.board_type, is_active: !!b.is_active, archived_at: b.archived_at,
      posts: n(pm.get(b.id)?.c), comments: n(cm.get(b.id)?.c), attachments: n(f?.c), attachment_bytes: n(f?.bytes),
      inline_images: n(f?.inline_images), general_files: n(f?.general_files), cleanup_candidates: n(km.get(b.id)?.c),
      max_file_size_mb: n(s.max_file_size_mb ?? 20), max_inline_image_size_mb: n(s.max_inline_image_size_mb ?? 10),
      max_inline_images: n(s.max_inline_images ?? 20), max_total_attachment_mb: n(s.max_total_attachment_mb ?? 50),
      preserve_image_originals: s.preserve_image_originals === true || s.preserve_image_originals === 'true',
    };
  });

  const audit30 = await safe(() => first(env, 'SELECT count(*) c FROM audit_logs WHERE created_at >= ?', since30), { c: 0 });
  // D1 은 쿼리 메타에 현재 DB 크기를 준다. 무료 플랜 한도(5GB)와 비교해 보라고 같이 내려준다.
  const d1Bytes = await safe(async () => (await env.DB.prepare('SELECT 1').run()).meta?.size_after, null);

  return {
    generated_at: now,
    members: Object.fromEntries(Object.entries(members).map(([k, v]) => [k, n(v)])),
    dashboards: Object.fromEntries(Object.entries(dashboards).map(([k, v]) => [k, n(v)])),
    content: Object.fromEntries(Object.entries(content).map(([k, v]) => [k, n(v)])),
    attachments: {
      ...Object.fromEntries(Object.entries(attachments).map(([k, v]) => [k, n(v)])),
      ...Object.fromEntries(Object.entries(storage).filter(([k]) => k !== 'r2_total')),
      // 원본은 Supabase 버킷 설정. R2 는 공개 버킷이 아니고 업로드 한도는 보드 설정(max_file_size_mb)이 정한다.
      bucket_public: false, bucket_file_size_limit: null, allowed_mime_types: [],
    },
    boards: boardRows,
    activity: { audit_events_30d: n(audit30.c), post_views_30d: n(content.post_views_30d) },
    cloudflare: { d1_bytes: d1Bytes, d1_limit_bytes: 5 * 1024 ** 3, r2_object_count: storage.r2_total.objects, r2_bytes: storage.r2_total.bytes },
  };
}

export function registerMisc() {
  registerAttendance();
  registerGoogleLogs();
  rpc('get_admin_system_usage', async (ctx) => { await requireRole(ctx, 'admin'); return systemUsage(ctx.env); });
}
