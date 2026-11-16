// 회원·조직·프로필 RPC 와 프로필 사진. 원본 SQL: 202607300001, 202607310006, 202608150002, 202609030015, 202609030022.
// 원본은 RLS + SECURITY DEFINER 가 막던 것을 여기서 서버 코드로 같은 규칙으로 강제한다.
import { all, batch, first, nowIso, placeholders, run, stmt, uuid } from '../lib/db.js';
import { fail } from '../lib/http.js';
import { rpc } from '../lib/rpc.js';
import { bearer, currentUser, getEffectiveRole, requireUser, roleAtLeast, sha256Hex } from '../lib/auth.js';
import {
  PROFILE_SELECT, activeRoles, assertStrongPassword, auditStmt, cleanText, effectiveRoleOf, getAccessContext, isDate,
  isUniqueError, publicProfileRow, requireApproved, requireMembershipAdmin,
} from '../lib/identity.js';

const PHOTO_PREFIX = 'profile-photos/';          // R2 키 접두사. profiles.profile_photo_path 에는 접두사 없는 <user_id>/<uuid>.<ext> 를 둔다.
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const PHOTO_MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const PHOTO_EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' };
const ORG_TABLES = { department: 'departments', position: 'positions', job_title: 'job_titles' };

const norm = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const tooLong = (v, n) => typeof v === 'string' && v.length > n;
const bool = (v) => !!v;
const rowIdName = (r) => (r ? { id: r.id, name: r.name } : null);

async function orgValuesOk(env, deptId, posId, jtId) {
  const dept = deptId && await first(env, 'SELECT 1 AS x FROM departments WHERE id=? AND is_active=1 AND archived_at IS NULL', deptId);
  const pos = !posId || await first(env, 'SELECT 1 AS x FROM positions WHERE id=? AND is_active=1', posId); // 직급은 선택(202609030015)
  const jt = jtId && await first(env, 'SELECT 1 AS x FROM job_titles WHERE id=? AND is_active=1', jtId);
  if (!dept || !pos || !jt) fail(422, 'active_organization_values_required', '22023');
}

// ---------------------------------------------------------------- 가입/조직

rpc('get_signup_options', async (ctx) => {
  const pick = (table, extra = '') => all(ctx.env, `SELECT id, name FROM ${table} WHERE is_active=1${extra} ORDER BY sort_order, name`);
  const [departments, positions, jobTitles] = await Promise.all([
    pick('departments', ' AND archived_at IS NULL'), pick('positions'), pick('job_titles'),
  ]);
  return { departments, positions, job_titles: jobTitles };
});

// 승인된 직원만 조직도 조회(원본 RLS organization_select_approved 등).
rpc('get_organization_directory', async (ctx) => {
  await requireApproved(ctx);
  const sel = (table, cols, extra = '') => all(ctx.env, `SELECT ${cols} FROM ${table} ${extra} ORDER BY sort_order, name`);
  const [departments, positions, jobTitles, roles] = await Promise.all([
    sel('departments', 'id,code,name,parent_id,sort_order,is_active,archived_at'),
    sel('positions', 'id,code,name,sort_order,is_active'),
    sel('job_titles', 'id,code,name,sort_order,is_active'),
    all(ctx.env, 'SELECT code,name,sort_order FROM roles ORDER BY sort_order'),
  ]);
  const flag = (rows) => rows.map((r) => ({ ...r, is_active: bool(r.is_active) }));
  return { departments: flag(departments), positions: flag(positions), job_titles: flag(jobTitles), roles };
});

rpc('upsert_organization_item', async (ctx, a) => {
  const { env } = ctx;
  const { user } = await requireMembershipAdmin(ctx);
  const entity = a.p_entity;
  const code = norm(a.p_code)?.toLowerCase() ?? null;
  const name = norm(a.p_name);
  const table = ORG_TABLES[entity];
  if (!table || !code || !name || code.length > 60 || name.length > 120) fail(422, 'valid_organization_item_required', '22023');
  const id = a.p_id || null;
  const sortOrder = Number.isFinite(Number(a.p_sort_order)) ? Math.trunc(Number(a.p_sort_order)) : 0;
  const active = a.p_is_active === undefined || a.p_is_active === null ? 1 : a.p_is_active ? 1 : 0;
  const parentId = entity === 'department' ? a.p_parent_id || null : null;

  if (entity === 'department' && parentId) {
    if (id && parentId === id) fail(422, 'department_parent_cycle', '22023');
    if (!(await first(env, 'SELECT 1 AS x FROM departments WHERE id=?', parentId))) fail(422, 'department_parent_not_found', '22023');
    // 새 부모의 조상 사슬에 자기 자신이 있으면 순환.
    for (let cur = parentId, hops = 0; cur && id && hops < 100; hops++) {
      if (cur === id) fail(422, 'department_parent_cycle', '22023');
      cur = (await first(env, 'SELECT parent_id FROM departments WHERE id=?', cur))?.parent_id ?? null;
    }
  }

  const snapshot = async (rid) => {
    const r = await first(env, `SELECT * FROM ${table} WHERE id=?`, rid);
    return r ? { ...r, is_active: bool(r.is_active) } : null;
  };
  const now = nowIso();
  let resultId = id;
  let before = null;
  try {
    if (!id) {
      resultId = uuid();
      await (entity === 'department'
        ? stmt(env, 'INSERT INTO departments (id,code,name,parent_id,sort_order,is_active) VALUES (?,?,?,?,?,?)', resultId, code, name, parentId, sortOrder, active)
        : stmt(env, `INSERT INTO ${table} (id,code,name,sort_order,is_active) VALUES (?,?,?,?,?)`, resultId, code, name, sortOrder, active)).run();
    } else {
      before = await snapshot(id);
      if (!before) fail(404, `${entity}_not_found`, 'P0002');
      await (entity === 'department'
        ? stmt(env, `UPDATE departments SET code=?1,name=?2,parent_id=?3,sort_order=?4,is_active=?5,
                       archived_at=CASE WHEN ?5=1 THEN NULL ELSE COALESCE(archived_at,?6) END, updated_at=?6 WHERE id=?7`,
            code, name, parentId, sortOrder, active, now, id)
        : stmt(env, `UPDATE ${table} SET code=?,name=?,sort_order=?,is_active=?,updated_at=? WHERE id=?`, code, name, sortOrder, active, now, id)).run();
    }
  } catch (e) {
    if (isUniqueError(e)) fail(409, 'duplicate_organization_code', '23505');
    throw e;
  }
  await auditStmt(env, user.id, id ? 'organization.updated' : 'organization.created', entity, resultId, before, await snapshot(resultId)).run();
  return resultId;
});

// ---------------------------------------------------------------- 가입 승인

rpc('list_pending_memberships', async (ctx) => {
  await requireMembershipAdmin(ctx);
  const rows = await all(ctx.env,
    `SELECT p.id,p.name,p.full_name,p.email,p.phone,p.mobile_phone,p.membership_status,p.created_at,p.requested_hire_date,
            p.requested_employee_number,p.organization_request_note,p.profile_photo_path,
            d.id AS d_id, d.name AS d_name, pos.id AS p_id, pos.name AS p_name, jt.id AS j_id, jt.name AS j_name
       FROM profiles p
       LEFT JOIN departments d ON d.id=p.requested_department_id
       LEFT JOIN positions pos ON pos.id=p.requested_position_id
       LEFT JOIN job_titles jt ON jt.id=p.requested_job_title_id
      WHERE p.membership_status='pending' ORDER BY p.created_at`);
  return rows.map(({ d_id, d_name, p_id, p_name, j_id, j_name, ...r }) => ({
    ...r,
    requested_department: d_id ? { id: d_id, name: d_name } : null,
    requested_position: p_id ? { id: p_id, name: p_name } : null,
    requested_job_title: j_id ? { id: j_id, name: j_name } : null,
  }));
});

rpc('approve_membership', async (ctx, a) => {
  const { env } = ctx;
  const { user, role } = await requireMembershipAdmin(ctx);
  const roleCode = a.p_role_code;
  if (!(await first(env, 'SELECT 1 AS x FROM roles WHERE code=?', roleCode))) fail(422, 'invalid_role', '22023');
  if (['super_admin', 'admin'].includes(roleCode) && role !== 'super_admin') fail(403, 'super_admin_required_for_admin_role', '42501');
  await orgValuesOk(env, a.p_department_id, a.p_position_id, a.p_job_title_id);
  const prev = await first(env, 'SELECT * FROM profiles WHERE id=?', a.p_user_id);
  if (!prev) fail(404, 'profile_not_found', 'P0002');
  if (prev.membership_status !== 'pending') fail(409, 'membership_not_pending', 'P0001');
  if (a.p_hire_date && !isDate(a.p_hire_date)) fail(422, 'hire_date_and_employee_number_required', '22023');
  const hireDate = a.p_hire_date || prev.requested_hire_date;
  const employeeNumber = norm(a.p_employee_number)?.slice(0, 60) || prev.requested_employee_number;
  if (!hireDate || !employeeNumber) fail(422, 'hire_date_and_employee_number_required', '22023');

  const now = nowIso();
  let res;
  try {
    // 먼저 pending 에서만 상태를 바꿔 동시 승인을 막고, 성공했을 때만 역할을 기록한다.
    res = await run(env,
      `UPDATE profiles SET membership_status='approved', department_id=?, position_id=?, job_title_id=?, hire_date=?, employee_number=?,
         employment_status='active', approved_at=?, approved_by=?, rejection_reason=NULL, locked_at=NULL, resigned_at=NULL,
         preferred_start_role=?, updated_at=? WHERE id=? AND membership_status='pending'`,
      a.p_department_id, a.p_position_id || null, a.p_job_title_id, hireDate, employeeNumber, now, user.id, roleCode, now, a.p_user_id);
  } catch (e) {
    if (isUniqueError(e)) fail(409, 'duplicate_employee_number', '23505');
    throw e;
  }
  if (!res.meta.changes) fail(409, 'membership_not_pending', 'P0001');
  const grant = (code) => stmt(env,
    `INSERT INTO user_role_assignments (user_id,role_code,assigned_by,is_active,assigned_at,updated_at) VALUES (?1,?2,?3,1,?4,?4)
     ON CONFLICT(user_id,role_code) DO UPDATE SET is_active=1, revoked_at=NULL, updated_at=?4`, a.p_user_id, code, user.id, now);
  await batch(env, [
    grant('employee'), grant(roleCode),
    stmt(env, `INSERT INTO user_active_roles (user_id,active_role_code,updated_at) VALUES (?,?,?)
               ON CONFLICT(user_id) DO UPDATE SET active_role_code=excluded.active_role_code, updated_at=excluded.updated_at`, a.p_user_id, roleCode, now),
    auditStmt(env, user.id, 'membership.approved', 'profile', a.p_user_id, { membership_status: 'pending' }, { membership_status: 'approved' }, { role_code: roleCode }),
  ]);
  return publicProfileRow(await first(env, 'SELECT * FROM profiles WHERE id=?', a.p_user_id));
});

rpc('reject_membership', async (ctx, a) => {
  const { env } = ctx;
  const { user } = await requireMembershipAdmin(ctx);
  const reason = norm(a.p_reason);
  if (!reason || reason.length > 1000) fail(422, 'valid_rejection_reason_required', '22023');
  const prev = await first(env, 'SELECT * FROM profiles WHERE id=?', a.p_user_id);
  if (!prev) fail(404, 'profile_not_found', 'P0002');
  if (prev.membership_status !== 'pending') fail(409, 'membership_not_pending', 'P0001');
  const now = nowIso();
  const res = await run(env,
    `UPDATE profiles SET membership_status='rejected', rejection_reason=?, approved_at=NULL, approved_by=?, updated_at=? WHERE id=? AND membership_status='pending'`,
    reason, user.id, now, a.p_user_id);
  if (!res.meta.changes) fail(409, 'membership_not_pending', 'P0001');
  await auditStmt(env, user.id, 'membership.rejected', 'profile', a.p_user_id, { membership_status: 'pending' }, { membership_status: 'rejected' }).run();
  return publicProfileRow(await first(env, 'SELECT * FROM profiles WHERE id=?', a.p_user_id));
});

// ---------------------------------------------------------------- 프로필

rpc('get_my_effective_access_context', async (ctx) => {
  // 토큰 없이 부르면 null(원본과 동일). 만료·폐기된 토큰이면 401 로 알려 클라이언트가 세션을 비우게 한다.
  const user = bearer(ctx.request) ? await requireUser(ctx) : await currentUser(ctx);
  return user ? getAccessContext(ctx.env, user.id) : null;
});

rpc('update_my_employee_profile', async (ctx, a) => {
  const { env } = ctx;
  const user = await requireApproved(ctx);
  if (tooLong(a.p_preferred_name, 120) || tooLong(a.p_mobile_phone, 40) || tooLong(a.p_office_phone, 40)
    || tooLong(a.p_extension_number, 20) || tooLong(a.p_introduction, 300)) fail(422, 'profile_value_too_long', '22023');
  const next = {
    preferred_name: norm(a.p_preferred_name), mobile_phone: norm(a.p_mobile_phone), office_phone: norm(a.p_office_phone),
    extension_number: norm(a.p_extension_number), introduction: norm(a.p_introduction),
  };
  const cur = await first(env, 'SELECT preferred_name,mobile_phone,office_phone,extension_number,introduction FROM profiles WHERE id=?', user.id);
  const changed = Object.keys(next).filter((k) => (cur?.[k] ?? null) !== next[k]);
  const writes = [stmt(env,
    'UPDATE profiles SET preferred_name=?, mobile_phone=?, phone=?, office_phone=?, extension_number=?, introduction=?, updated_at=? WHERE id=?',
    next.preferred_name, next.mobile_phone, next.mobile_phone, next.office_phone, next.extension_number, next.introduction, nowIso(), user.id)];
  if (changed.length) writes.push(auditStmt(env, user.id, 'profile.self_updated', 'profile', user.id, null, null, { changed_fields: changed }));
  await batch(env, writes);
  return getAccessContext(env, user.id);
});

rpc('get_employee_profile_catalog', async (ctx, a) => {
  const { env } = ctx;
  await requireMembershipAdmin(ctx);
  const search = norm(a.p_search);
  const like = search ? `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const rows = await all(env,
    `${PROFILE_SELECT} WHERE p.membership_status='approved' AND (?1 IS NULL OR p.department_id=?1)
       AND (?2 IS NULL OR p.full_name LIKE ?2 ESCAPE '\\' OR p.employee_number LIKE ?2 ESCAPE '\\' OR p.company_email LIKE ?2 ESCAPE '\\')
     ORDER BY p.full_name`, a.p_department_id || null, like);
  const roleRows = await all(env,
    `SELECT ura.user_id, ura.role_code FROM user_role_assignments ura JOIN roles r ON r.code=ura.role_code
      WHERE ura.is_active=1 AND ura.revoked_at IS NULL ORDER BY r.sort_order`);
  const rolesBy = new Map();
  for (const r of roleRows) (rolesBy.get(r.user_id) ?? rolesBy.set(r.user_id, []).get(r.user_id)).push(r.role_code);
  const changes = await all(env,
    `SELECT id, action, target_id, metadata, created_at FROM audit_logs WHERE target_type='profile' ORDER BY created_at DESC LIMIT 100`);
  return {
    employees: rows.map((p) => {
      const roles = rolesBy.get(p.id) ?? [];
      return {
        id: p.id, full_name: p.full_name || p.name, preferred_name: p.preferred_name,
        display_name: p.preferred_name || p.full_name || p.name,
        employee_number: p.employee_number, company_email: p.company_email, mobile_phone: p.mobile_phone, office_phone: p.office_phone,
        extension_number: p.extension_number, hire_date: p.hire_date, employment_status: p.employment_status, work_location: p.work_location,
        introduction: p.introduction, profile_photo_path: p.profile_photo_path, membership_status: p.membership_status,
        department_id: p.department_id, department_name: p.department_name, position_id: p.position_id, position_name: p.position_name,
        job_title_id: p.job_title_id, job_title_name: p.job_title_name, preferred_start_role: p.preferred_start_role,
        active_role: p.employment_status === 'resigned' ? null : roles[0] ?? null, roles,
      };
    }),
    recent_changes: changes.map((c) => ({ ...c, metadata: safeJson(c.metadata) })),
  };
});

function safeJson(s) { try { return JSON.parse(s); } catch { return {}; } }

rpc('update_employee_profile', async (ctx, a) => {
  const { env } = ctx;
  const { user, role } = await requireMembershipAdmin(ctx);
  const id = a.p_user_id;
  const before = await first(env, `SELECT * FROM profiles WHERE id=? AND membership_status='approved'`, id);
  if (!before) fail(404, 'approved_profile_not_found', 'P0002');
  const beforeRoles = (await activeRoles(env, id)).map((r) => r.code);
  const validRoles = await all(env, 'SELECT code, sort_order FROM roles ORDER BY sort_order');
  const valid = new Set(validRoles.map((r) => r.code));
  const given = Array.isArray(a.p_roles) ? a.p_roles : [];
  if (given.some((c) => !valid.has(c))) fail(422, 'invalid_role', '22023');
  const requested = [...new Set([...given, 'employee'])];
  for (const code of ['super_admin', 'admin']) {
    if (beforeRoles.includes(code) !== requested.includes(code) && role !== 'super_admin') fail(403, 'super_admin_required_for_admin_role', '42501');
  }
  if (!a.p_preferred_start_role || !requested.includes(a.p_preferred_start_role)) fail(422, 'preferred_role_must_be_assigned', '22023');
  const status = a.p_employment_status;
  if (!['active', 'leave', 'resigned'].includes(status)) fail(422, 'invalid_employment_status', '22023');
  const fullName = norm(a.p_full_name);
  if (!fullName) fail(422, 'full_name_required', '22023');
  await orgValuesOk(env, a.p_department_id, a.p_position_id, a.p_job_title_id);
  if (a.p_hire_date && !isDate(a.p_hire_date)) fail(422, 'invalid_hire_date', '22023');

  const next = {
    full_name: fullName.slice(0, 120), employee_number: norm(a.p_employee_number)?.slice(0, 60) ?? null,
    department_id: a.p_department_id, position_id: a.p_position_id || null, job_title_id: a.p_job_title_id,
    hire_date: a.p_hire_date || null, company_email: norm(a.p_company_email)?.slice(0, 320) ?? null,
    mobile_phone: norm(a.p_mobile_phone)?.slice(0, 40) ?? null, office_phone: norm(a.p_office_phone)?.slice(0, 40) ?? null,
    extension_number: norm(a.p_extension_number)?.slice(0, 20) ?? null, employment_status: status,
    work_location: norm(a.p_work_location)?.slice(0, 160) ?? null,
  };

  // 마지막 시스템 관리자 보호.
  if (beforeRoles.includes('super_admin') && (!requested.includes('super_admin') || status === 'resigned')) {
    const others = await first(env,
      `SELECT COUNT(*) AS n FROM user_role_assignments ura JOIN profiles pp ON pp.id=ura.user_id
        WHERE ura.role_code='super_admin' AND ura.user_id<>? AND ura.is_active=1 AND ura.revoked_at IS NULL
          AND pp.membership_status='approved' AND pp.employment_status<>'resigned'`, id);
    if (others.n < 1) {
      await auditStmt(env, user.id, 'role.last_super_admin_removal_blocked', 'profile', id, null, null,
        { attempted_change: status === 'resigned' ? 'employment_resigned' : 'role_revocation' }).run();
      return { ok: false, code: 'last_super_admin_protected' };
    }
  }

  const changedFields = Object.keys(next).filter((k) => (before[k] ?? null) !== next[k]);
  const now = nowIso();
  const upsertRole = (code) => stmt(env,
    `INSERT INTO user_role_assignments (user_id,role_code,assigned_by,is_active,assigned_at,updated_at) VALUES (?1,?2,?3,1,?4,?4)
     ON CONFLICT(user_id,role_code) DO UPDATE SET is_active=1, revoked_at=NULL, assigned_by=?3,
       assigned_at=CASE WHEN is_active=1 THEN assigned_at ELSE ?4 END, updated_at=?4`, id, code, user.id, now);
  const added = requested.filter((c) => !beforeRoles.includes(c));
  const removed = beforeRoles.filter((c) => !requested.includes(c));
  const writes = [
    stmt(env,
      `UPDATE profiles SET full_name=?1, name=?1, employee_number=?2, department_id=?3, position_id=?4, job_title_id=?5, hire_date=?6,
         company_email=?7, mobile_phone=?8, phone=?8, office_phone=?9, extension_number=?10, employment_status=?11, work_location=?12,
         preferred_start_role=?13, resigned_at=CASE WHEN ?11='resigned' THEN COALESCE(resigned_at,?14) ELSE NULL END, updated_at=?14 WHERE id=?15`,
      next.full_name, next.employee_number, next.department_id, next.position_id, next.job_title_id, next.hire_date,
      next.company_email, next.mobile_phone, next.office_phone, next.extension_number, status, next.work_location,
      a.p_preferred_start_role, now, id),
    ...requested.map(upsertRole),
    stmt(env,
      `UPDATE user_role_assignments SET is_active=0, revoked_at=?, updated_at=? WHERE user_id=? AND is_active=1 AND role_code NOT IN (${placeholders(requested.length)})`,
      now, now, id, ...requested),
  ];
  if (added.length) writes.push(auditStmt(env, user.id, 'role.assigned', 'profile', id, null, null, { roles: added }));
  if (removed.length) writes.push(auditStmt(env, user.id, 'role.revoked', 'profile', id, null, null, { roles: removed }));
  if (status === 'resigned') {
    writes.push(stmt(env, `INSERT INTO user_active_roles (user_id,active_role_code,updated_at) VALUES (?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET active_role_code=excluded.active_role_code, updated_at=excluded.updated_at`, id, a.p_preferred_start_role, now));
  }
  if (changedFields.length) writes.push(auditStmt(env, user.id, 'profile.admin_updated', 'profile', id, null, null, { changed_fields: changedFields }));
  try {
    await batch(env, writes);
  } catch (e) {
    if (isUniqueError(e)) fail(409, 'duplicate_employee_number', '23505');
    throw e;
  }
  const top = validRoles.find((r) => requested.includes(r.code))?.code ?? null;
  return { ok: true, user_id: id, active_role: status === 'resigned' ? null : top };
});

rpc('get_profile_names', async (ctx, a) => {
  await requireApproved(ctx);
  const ids = (Array.isArray(a.p_ids) ? a.p_ids : []).slice(0, 90);
  if (!ids.length) return [];
  return all(ctx.env,
    `SELECT id, name, full_name, preferred_name, COALESCE(NULLIF(preferred_name,''), full_name, name) AS display_name
       FROM profiles WHERE id IN (${placeholders(ids.length)})`, ...ids);
});

// ---------------------------------------------------------------- 비밀번호 재설정 링크 (관리자 발급)

rpc('admin_issue_password_reset', async (ctx, a) => {
  const { env } = ctx;
  const { user, role } = await requireMembershipAdmin(ctx);
  const target = await first(env, 'SELECT id FROM users WHERE id=?', a.p_user_id);
  if (!target) fail(404, 'profile_not_found', 'P0002');
  // 관리자 계열 계정의 비밀번호는 시스템 관리자만 재설정할 수 있다(권한 상승 방지).
  const targetRoles = (await activeRoles(env, target.id)).map((r) => r.code);
  if (targetRoles.some((c) => c === 'super_admin' || c === 'admin') && role !== 'super_admin') fail(403, 'super_admin_required_for_admin_role', '42501');
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const expires = new Date(Date.now() + 24 * 3600e3).toISOString();
  await batch(env, [
    stmt(env, 'DELETE FROM password_resets WHERE user_id=?', target.id),
    stmt(env, 'INSERT INTO password_resets (token_hash,user_id,expires_at) VALUES (?,?,?)', await sha256Hex(token), target.id, expires),
    auditStmt(env, user.id, 'password.reset_issued', 'profile', target.id),
  ]);
  const origin = new URL(ctx.request.url).origin;
  return { token, expires_at: expires, url: `${origin}/groupware/reset-password/update?reset_token=${token}` };
});

// ---------------------------------------------------------------- 프로필 사진

function be16(b, i) { return (b[i] << 8) | b[i + 1]; }
function be32(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
const ascii = (b, from, to) => String.fromCharCode(...b.slice(from, to));

// shortcut: 원본은 magick-wasm 으로 디코딩했다. 무료 플랜 번들/CPU 한도 때문에 시그니처 + 헤더의 크기만 읽는다. 디코딩 검증이 필요해지면 이미지 변환 서비스를 붙인다.
export function inspectImage(b) {
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 4) === 'PNG' && ascii(b, 12, 16) === 'IHDR') return { format: 'png', width: be32(b, 16), height: be32(b, 20) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { format: 'jpeg', height: be16(b, i + 5), width: be16(b, i + 7) };
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      i += 2 + be16(b, i + 2);
    }
    return { format: 'jpeg', width: 0, height: 0 };
  }
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') {
    const kind = ascii(b, 12, 16);
    if (kind === 'VP8 ') return { format: 'webp', width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
    if (kind === 'VP8L') {
      return { format: 'webp', width: 1 + (((b[22] & 0x3f) << 8) | b[21]), height: 1 + (((b[24] & 0xf) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    }
    if (kind === 'VP8X') return { format: 'webp', width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    return { format: 'webp', width: 0, height: 0 };
  }
  return null;
}

// set_profile_photo 본체. rpc 와 업로드 함수가 같이 쓴다. 권한: 본인 또는 관리자.
async function setProfilePhoto(env, actor, actorRole, { userId, path, mime, size }) {
  if (userId !== actor.id && !roleAtLeast(actorRole, 'admin')) fail(403, 'profile_photo_admin_required', '42501');
  if (typeof path !== 'string' || path.split('/')[0] !== userId || !Object.values(PHOTO_MIME).includes(mime) || !(size >= 1 && size <= PHOTO_MAX_BYTES)
    || !(await env.FILES.head(PHOTO_PREFIX + path))) fail(422, 'invalid_profile_photo', '22023');
  const prev = await first(env, `SELECT profile_photo_path FROM profiles WHERE id=? AND membership_status='approved' AND employment_status<>'resigned'`, userId);
  if (!prev) fail(404, 'profile_not_found', 'P0002');
  const old = await all(env, `SELECT storage_path FROM profile_photo_files WHERE profile_id=? AND lifecycle_status='active'`, userId);
  const now = nowIso();
  await batch(env, [
    stmt(env, `UPDATE profile_photo_files SET lifecycle_status='cleanup_candidate', replaced_at=? WHERE profile_id=? AND lifecycle_status='active'`, now, userId),
    stmt(env, 'INSERT INTO profile_photo_files (id,profile_id,storage_path,mime_type,file_size,uploaded_by) VALUES (?,?,?,?,?,?)', uuid(), userId, path, mime, size, actor.id),
    stmt(env, 'UPDATE profiles SET profile_photo_path=?, updated_at=? WHERE id=?', path, now, userId),
    auditStmt(env, actor.id, userId === actor.id ? 'profile.photo_changed' : 'profile.photo_admin_changed', 'profile', userId, null, null,
      { previous_photo_replaced: prev.profile_photo_path != null }),
  ]);
  // 교체된 사진은 더 쓰일 곳이 없다(접근 규칙이 active 만 허용) — 저장소에서 바로 지운다.
  if (old.length) await env.FILES.delete(old.map((o) => PHOTO_PREFIX + o.storage_path));
}

// register_signup_profile_photo: 원본은 service_role 전용이라 rpc 로 노출하지 않고 업로드 함수만 부른다.
async function registerSignupPhoto(env, { userId, tokenHash, path, mime, size }) {
  const ok = await first(env,
    `SELECT 1 AS x FROM profiles WHERE id=? AND membership_status='pending' AND signup_photo_token_hash=? AND signup_photo_token_expires_at>?`,
    userId, tokenHash, nowIso());
  if (!ok || path.split('/')[0] !== userId || !Object.values(PHOTO_MIME).includes(mime) || !(size >= 1 && size <= PHOTO_MAX_BYTES)
    || !(await env.FILES.head(PHOTO_PREFIX + path))) fail(403, 'signup_photo_token_invalid', '42501');
  await batch(env, [
    stmt(env, 'INSERT INTO profile_photo_files (id,profile_id,storage_path,mime_type,file_size,uploaded_by) VALUES (?,?,?,?,?,NULL)', uuid(), userId, path, mime, size),
    stmt(env, 'UPDATE profiles SET profile_photo_path=?, signup_photo_token_hash=NULL, signup_photo_token_expires_at=NULL, updated_at=? WHERE id=?', path, nowIso(), userId),
    auditStmt(env, null, 'profile.signup_photo_uploaded', 'profile', userId, null, null, { source: 'signup' }),
  ]);
}

rpc('set_profile_photo', async (ctx, a) => {
  const user = await requireUser(ctx);
  await setProfilePhoto(ctx.env, user, await getEffectiveRole(ctx.env, user.id),
    { userId: a.p_user_id, path: a.p_storage_path, mime: a.p_mime_type, size: Number(a.p_file_size) });
  return null;
});

const photoError = (status, code) => fail(status, code, code);

async function uploadPhoto(ctx) {
  const { env, request } = ctx;
  let form;
  try { form = await request.formData(); } catch { return photoError(400, 'invalid_profile_photo_request'); }
  const file = form.get('file');
  const targetUserId = String(form.get('user_id') ?? '');
  const signupToken = String(form.get('signup_token') ?? '');
  if (!file || typeof file === 'string' || !targetUserId) return photoError(400, 'invalid_profile_photo_request');
  if (file.size < 1 || file.size > PHOTO_MAX_BYTES) return photoError(413, 'profile_photo_size_exceeded');
  if (!Object.values(PHOTO_MIME).includes(file.type)) return photoError(415, 'profile_photo_type_not_allowed');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const info = inspectImage(bytes);
  if (!info || PHOTO_MIME[info.format] !== file.type) return photoError(415, 'profile_photo_signature_mismatch');
  if (!info.width || !info.height) return photoError(400, 'profile_photo_decode_failed');
  if (info.width !== info.height || info.width > 512) return photoError(422, 'profile_photo_square_512_required');

  const user = await currentUser(ctx);
  if (!user && !signupToken) return photoError(401, 'authentication_required');
  const role = user ? await getEffectiveRole(env, user.id) : null;
  if (user && targetUserId !== user.id && !roleAtLeast(role, 'admin')) return photoError(403, 'profile_photo_admin_required');

  const path = `${targetUserId}/${crypto.randomUUID()}.${PHOTO_EXT[info.format]}`;
  const key = PHOTO_PREFIX + path;
  const mime = PHOTO_MIME[info.format];
  const tokenHash = signupToken ? await sha256Hex(signupToken) : '';
  if (!user) {
    const pending = await first(env,
      `SELECT 1 AS x FROM profiles WHERE id=? AND membership_status='pending' AND signup_photo_token_hash=? AND signup_photo_token_expires_at>?`,
      targetUserId, tokenHash, nowIso());
    if (!pending) return photoError(403, 'signup_photo_token_invalid');
  }
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: mime } });
  try {
    if (user) await setProfilePhoto(env, user, role, { userId: targetUserId, path, mime, size: file.size });
    else await registerSignupPhoto(env, { userId: targetUserId, tokenHash, path, mime, size: file.size });
  } catch (e) {
    await env.FILES.delete(key);
    if (e?.code === 'signup_photo_token_invalid' || e?.status) throw e;
    return photoError(400, 'profile_photo_upload_failed');
  }
  return { storage_path: path };
}

// 원본 정책 profile_photo_storage_select: 본인 또는 관리자만, 활성 사진만.
async function readPhoto(ctx) {
  const user = await requireUser(ctx);
  const path = String(ctx.query.path ?? '');
  const role = await getEffectiveRole(ctx.env, user.id);
  const isAdmin = roleAtLeast(role, 'admin');
  if (!path || (path.split('/')[0] !== user.id && !isAdmin)) fail(403, 'forbidden', 'forbidden');
  if (!(await first(ctx.env, `SELECT 1 AS x FROM profile_photo_files WHERE storage_path=? AND lifecycle_status='active'`, path))) fail(404, 'not_found', 'not_found');
  const obj = await ctx.env.FILES.get(PHOTO_PREFIX + path);
  if (!obj) fail(404, 'not_found', 'not_found');
  return new Response(obj.body, {
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': 'private, max-age=86400, immutable', // 경로가 업로드마다 새로 생기므로 불변.
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function register(router) {
  router.add('POST', '/api/gw/fn/profile-photo-upload', uploadPhoto);
  router.add('GET', '/api/gw/profile-photo', readPhoto);
}
