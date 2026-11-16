// identity 도메인 공용 도우미: 요청 IP, 무차별 대입 제한, 비밀번호 정책, 접근 컨텍스트, 감사 로그 구문.
import { all, first, nowIso, stmt, uuid } from './db.js';
import { fail } from './http.js';
import { requireRole, requireUser } from './auth.js';

export const clientIp = (request) => request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0].trim() || 'unknown';

// ---- 무차별 대입 제한 (login_attempts) ----
// check: 잠겨 있으면 429. fail: 실패 1회 기록(창 안에서 max 번째 실패면 lockSec 동안 잠금). clear: 성공 시 기록 삭제.
export async function rateCheck(env, keys) {
  const rows = await all(env, `SELECT key, locked_until FROM login_attempts WHERE key IN (${keys.map(() => '?').join(',')})`, ...keys);
  const now = nowIso();
  if (rows.some((r) => r.locked_until && r.locked_until > now)) {
    fail(429, '요청이 너무 많아 잠시 제한되었습니다. 몇 분 뒤 다시 시도해 주세요.', 'over_request_rate_limit');
  }
  return rows.map((r) => r.key);
}

export async function rateFail(env, key, { max, windowSec, lockSec }) {
  const now = nowIso();
  const cutoff = new Date(Date.now() - windowSec * 1000).toISOString();
  const lockUntil = new Date(Date.now() + lockSec * 1000).toISOString();
  await stmt(env,
    `INSERT INTO login_attempts (key,fails,window_start,locked_until) VALUES (?1,1,?2,NULL)
     ON CONFLICT(key) DO UPDATE SET
       fails = CASE WHEN window_start < ?3 THEN 1 ELSE fails + 1 END,
       window_start = CASE WHEN window_start < ?3 THEN ?2 ELSE window_start END,
       locked_until = CASE WHEN (CASE WHEN window_start < ?3 THEN 1 ELSE fails + 1 END) >= ?4 THEN ?5 ELSE locked_until END`,
    key, now, cutoff, max, lockUntil).run();
}

export const rateClear = (env, keys) => keys.length
  ? stmt(env, `DELETE FROM login_attempts WHERE key IN (${keys.map(() => '?').join(',')})`, ...keys).run()
  : null;

// ---- 비밀번호 정책: 8자 이상 + 영문 대/소문자 + 숫자 + 특수문자 (authService 의 weak_password 문구와 동일) ----
export function assertStrongPassword(password) {
  const p = String(password ?? '');
  const ok = p.length >= 8 && p.length <= 200 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p);
  if (!ok) fail(422, '비밀번호가 보안 기준에 맞지 않습니다.', 'weak_password');
}

export const normalizeEmail = (v) => String(v ?? '').trim().toLowerCase();
export const isEmail = (v) => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
export const cleanText = (v, max) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s.slice(0, max) : null;
};
export const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
export const isUuidLike = (v) => typeof v === 'string' && /^[0-9a-f-]{8,64}$/i.test(v);

// ---- 접근 권한 ----
// 원본 is_approved_member(): 승인됨 + 퇴사 아님.
export async function requireApproved(ctx) {
  const user = await requireUser(ctx);
  const p = await first(ctx.env, `SELECT 1 AS ok FROM profiles WHERE id=? AND membership_status='approved' AND employment_status<>'resigned'`, user.id);
  if (!p) fail(403, 'approved_member_required', '42501');
  return user;
}

// 원본 is_membership_admin(): 승인 + (admin|super_admin 중 가장 높은 역할). requireRole 은 퇴사/회수 역할을 이미 걸러낸다.
export async function requireMembershipAdmin(ctx) {
  const { user, role } = await requireRole(ctx, 'admin').catch((e) => {
    if (e.status === 403) fail(403, 'membership_admin_required', '42501');
    throw e;
  });
  return { user, role };
}

// ---- 감사 로그 (batch 용 구문) ----
export const auditStmt = (env, actorId, action, targetType, targetId, before = null, after = null, metadata = {}) =>
  stmt(env,
    `INSERT INTO audit_logs (id,actor_user_id,action,target_type,target_id,before_data,after_data,metadata) VALUES (?,?,?,?,?,?,?,?)`,
    uuid(), actorId, action, targetType, targetId == null ? null : String(targetId),
    before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), JSON.stringify(metadata));

// ---- 프로필/접근 컨텍스트 ----
export const PROFILE_SELECT = `
  SELECT p.*, d.name AS department_name, pos.name AS position_name, jt.name AS job_title_name
    FROM profiles p
    LEFT JOIN departments d ON d.id=p.department_id
    LEFT JOIN positions pos ON pos.id=p.position_id
    LEFT JOIN job_titles jt ON jt.id=p.job_title_id`;

export const activeRoles = (env, userId) => all(env,
  `SELECT r.code, r.name, r.sort_order FROM user_role_assignments ura JOIN roles r ON r.code=ura.role_code
    WHERE ura.user_id=? AND ura.is_active=1 AND ura.revoked_at IS NULL ORDER BY r.sort_order`, userId);

// 원본 get_user_active_role: 승인 + 퇴사 아님일 때 보유 역할 중 가장 높은 것.
export const effectiveRoleOf = (profile, roles) =>
  profile && profile.membership_status === 'approved' && profile.employment_status !== 'resigned' ? roles[0]?.code ?? null : null;

// 원본 get_my_effective_access_context() 의 jsonb 와 같은 키.
export async function getAccessContext(env, userId) {
  const p = await first(env, `${PROFILE_SELECT} WHERE p.id=?`, userId);
  if (!p) return null;
  const roles = await activeRoles(env, userId);
  return {
    profile: {
      id: p.id, name: p.name, full_name: p.full_name || p.name, preferred_name: p.preferred_name,
      display_name: p.preferred_name || p.full_name || p.name,
      email: p.email, company_email: p.company_email, phone: p.phone, mobile_phone: p.mobile_phone,
      office_phone: p.office_phone, extension_number: p.extension_number, employee_number: p.employee_number,
      hire_date: p.hire_date, employment_status: p.employment_status, work_location: p.work_location,
      introduction: p.introduction, profile_photo_path: p.profile_photo_path, membership_status: p.membership_status,
      department_id: p.department_id, department_name: p.department_name,
      position_id: p.position_id, position_name: p.position_name,
      job_title_id: p.job_title_id, job_title_name: p.job_title_name,
      preferred_start_role: p.preferred_start_role, rejection_reason: p.rejection_reason,
      approved_at: p.approved_at, locked_at: p.locked_at, resigned_at: p.resigned_at,
      created_at: p.created_at, updated_at: p.updated_at,
    },
    roles,
    active_role: effectiveRoleOf(p, roles),
  };
}

// 서명 토큰·내부 전용 컬럼을 뺀 프로필 행(approve/reject 의 반환값).
export const publicProfileRow = (p) => {
  if (!p) return p;
  const { signup_photo_token_hash, signup_photo_token_expires_at, ...rest } = p;
  return rest;
};

export const isUniqueError = (e) => /UNIQUE constraint failed/i.test(String(e?.message ?? e));
