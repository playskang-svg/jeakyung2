// 활동 로그: 페이지 이동 기록(본인) + 관리자 조회.
// 페이지 이동은 프론트 라우터가 record_page_view 로 보내고, 업무 행동은 api/index.js 중앙 훅이 쌓는다.
import { rpc } from '../lib/rpc.js';
import { all, nowIso } from '../lib/db.js';
import { requireMember, requireRole } from '../lib/auth.js';
import { insertActivity, pageLabel, purgeOldActivity } from '../lib/activityLog.js';

const DISPLAY = "COALESCE(NULLIF(p.preferred_name,''), NULLIF(p.full_name,''), p.name)";

export function register() {
  rpc('record_page_view', async (ctx, p) => {
    const { user } = await requireMember(ctx);
    // 쿼리스트링은 검색어·토큰이 섞일 수 있어 경로만 남긴다.
    const path = String(p?.p_path || '').split('?')[0].split('#')[0].slice(0, 300);
    if (!path.startsWith('/groupware')) return null;
    await insertActivity(ctx.env, {
      userId: user.id, kind: 'page', action: 'page_view', label: pageLabel(path), path,
    });
    return null;
  });

  // 관리자 전용. 필터: 사용자, 종류(page/action), 검색어, 날짜 범위.
  rpc('get_activity_logs', async (ctx, p) => {
    await requireRole(ctx, 'admin');
    await purgeOldActivity(ctx.env).catch(() => {});
    const limit = Math.min(Math.max(parseInt(p?.p_limit, 10) || 100, 1), 300);
    const offset = Math.max(parseInt(p?.p_offset, 10) || 0, 0);
    const where = []; const args = [];
    if (p?.p_user_id) { where.push('a.user_id=?'); args.push(String(p.p_user_id)); }
    if (p?.p_kind === 'page' || p?.p_kind === 'action') { where.push('a.kind=?'); args.push(p.p_kind); }
    if (p?.p_from) { where.push('a.created_at>=?'); args.push(String(p.p_from)); }
    if (p?.p_to) { where.push('a.created_at<?'); args.push(String(p.p_to)); }
    const q = String(p?.p_query || '').trim();
    if (q) {
      where.push(`(a.label LIKE ? OR a.action LIKE ? OR a.path LIKE ? OR a.target_label LIKE ?
        OR ${DISPLAY} LIKE ? OR u.email LIKE ?)`);
      const like = `%${q.replace(/[%_]/g, '')}%`;
      args.push(like, like, like, like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const fromSql = `FROM activity_logs a
      LEFT JOIN profiles p ON p.id=a.user_id
      LEFT JOIN users u ON u.id=a.user_id
      LEFT JOIN departments d ON d.id=p.department_id`;
    const [rows, totalRow, users] = await Promise.all([
      all(ctx.env,
        `SELECT a.id, a.user_id, a.kind, a.action, a.label, a.path, a.target_type, a.target_id,
                a.target_label, a.created_at, ${DISPLAY} AS display_name, u.email, d.name AS department_name
         ${fromSql} ${whereSql} ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`,
        ...args, limit, offset),
      all(ctx.env, `SELECT count(*) AS c ${fromSql} ${whereSql}`, ...args),
      all(ctx.env,
        `SELECT p.id AS user_id, ${DISPLAY} AS display_name, d.name AS department_name
         FROM profiles p LEFT JOIN departments d ON d.id=p.department_id
         WHERE p.membership_status='approved' ORDER BY display_name`),
    ]);
    return { rows, total: totalRow[0]?.c ?? 0, users, generated_at: nowIso() };
  });
}
