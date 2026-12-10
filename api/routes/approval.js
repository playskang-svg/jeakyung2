// 전자결재 도메인: rpc 호환 함수 + 문서/파일 전용 엔드포인트.
// 판단(상태 전이·권한)은 lib/approvalFlow.js 의 순수 함수가 하고, 여기서는 사실(facts)을 읽고 계획(plan)을 SQL 로 옮긴다.
//
// 동시성: D1 batch 는 한 트랜잭션이다. 상태를 바꾸는 흐름은 (1) 첫 구문이 "읽었던 상태가 그대로일 때만" 바뀌고
// (2) 둘째 구문이 changes()>0 일 때만 이력(approval_actions, id=nonce)을 넣고 (3) 나머지는 그 nonce 가 있을 때만 실행된다.
// 두 요청이 겹치면 한쪽의 첫 구문이 0행을 바꿔 전부 건너뛰고, 그 요청은 충돌 오류를 받는다.
import { rpc } from '../lib/rpc.js';
import { fail } from '../lib/http.js';
import { all, first, run, stmt, batch, uuid, nowIso, parseJson } from '../lib/db.js';
import { requireUser, getEffectiveRole, roleAtLeast } from '../lib/auth.js';
import { notify } from '../do/hub-client.js';
import * as F from '../lib/approvalFlow.js';
import { alimtalkNotify } from '../lib/alimtalk.js';
import { attachmentKey, credentialKey, fileUrl, signFileToken, verifyFileToken } from '../lib/approvalFiles.js';

const NAME = "COALESCE(NULLIF(p.preferred_name,''),NULLIF(p.full_name,''),p.name)";
const bool = (v) => (v == null ? v : !!v);
const J = (s, d = null) => parseJson(s, d);
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const mk = (env) => (sql, ...a) => stmt(env, sql, ...a.map((v) => (v === undefined ? null : v)));
const many = async (env, stmts) => (await batch(env, stmts)).map((r) => r.results);
const conflictMsg = (e) => /UNIQUE constraint failed/i.test(String(e?.message ?? e));
// 빠진 파라미터는 undefined 대신 null (D1 bind 는 undefined 를 거부한다).
const def = (name, fn) => rpc(name, (ctx, p) => fn(ctx, new Proxy(p ?? {}, { get: (t, k) => t[k] ?? null })));
const routes = [];
const route = (method, path, handler) => routes.push([method, path, handler]);

// ---------- 행 → 원본(PG to_jsonb) 모양 ----------
const catOut = (r) => ({ ...r, is_active: bool(r.is_active) });
const tplOut = (r) => ({ ...r, settings: J(r.settings, {}), is_active: bool(r.is_active) });
const verOut = (r) => ({ ...r, form_schema: J(r.form_schema), line_schema: J(r.line_schema), settings_snapshot: J(r.settings_snapshot, {}) });
const docOut = (r) => ({ ...r, draft_line_schema: J(r.draft_line_schema, []) });
const revOut = (r) => ({ ...r, body_json: J(r.body_json), form_data: J(r.form_data), drafter_snapshot: J(r.drafter_snapshot) });
const lineOut = (r) => ({ ...r, is_blocking: bool(r.is_blocking) });
const asgOut = (r) => ({ ...r, assignee_snapshot: J(r.assignee_snapshot), assignee_user_id: r.assigned_user_id });
const actOut = (r) => ({ ...r, actor_snapshot: J(r.actor_snapshot), credential_snapshot: J(r.credential_snapshot) });
const cmtOut = (r) => ({ ...r, is_internal: bool(r.is_internal), author_snapshot: J(r.author_snapshot) });
const VER_COLS = ['id', 'template_id', 'version_number', 'form_schema', 'line_schema', 'settings_snapshot', 'status', 'published_by', 'published_at', 'created_at'];
const VER_SELECT = VER_COLS.map((c) => `v.${c} AS v_${c}`).join(',');
const splitVersion = (row) => {
  const v = {}; const t = {};
  for (const [k, val] of Object.entries(row)) { if (k.startsWith('v_')) v[k.slice(2)] = val; else t[k] = val; }
  return { ...tplOut(t), version: v.id ? verOut(v) : null };
};

// ---------- 접근 ----------
async function member(ctx) {
  const user = await requireUser(ctx);
  const ok = await first(ctx.env, "SELECT 1 AS ok FROM profiles WHERE id=? AND membership_status='approved' AND employment_status<>'resigned'", user.id);
  if (!ok) fail(403, 'approved_member_required', '42501');
  return user;
}
async function actor(ctx) {
  const user = await member(ctx);
  const role = await getEffectiveRole(ctx.env, user.id);
  return { user, role, isAdmin: roleAtLeast(role, 'admin'), isSuper: role === 'super_admin' };
}
async function adminOnly(ctx) {
  const a = await actor(ctx);
  if (!a.isAdmin) fail(403, 'membership_admin_required', '42501');
  return a;
}

const profileSnap = (env, id) => first(env,
  `SELECT p.id, p.department_id, ${NAME} AS name, dep.name AS department_name, po.name AS position_name, jt.name AS job_title_name
     FROM profiles p LEFT JOIN departments dep ON dep.id=p.department_id LEFT JOIN positions po ON po.id=p.position_id
     LEFT JOIN job_titles jt ON jt.id=p.job_title_id WHERE p.id=?`, id);

async function profilesByIds(env, ids) {
  const S = mk(env);
  const parts = chunk([...new Set(ids)], 90);
  if (!parts.length) return new Map();
  const res = await many(env, parts.map((c) => S(
    `SELECT p.id, ${NAME} AS name, dep.name AS department_name, po.name AS position_name, jt.name AS job_title_name
       FROM profiles p LEFT JOIN departments dep ON dep.id=p.department_id LEFT JOIN positions po ON po.id=p.position_id
       LEFT JOIN job_titles jt ON jt.id=p.job_title_id
      WHERE p.membership_status='approved' AND p.id IN (${c.map(() => '?').join(',')})`, ...c)));
  return new Map(res.flat().map((r) => [r.id, r]));
}

// 열람 가능 문서 조건(SQL). 관리자는 전부.
const DELEG = (a, d) => `EXISTS (SELECT 1 FROM approval_delegations dg WHERE dg.delegator_user_id=${a}.assigned_user_id AND dg.delegate_user_id=?
  AND dg.status IN ('scheduled','active') AND dg.starts_at<=? AND dg.ends_at>?
  AND (dg.scope_type='all' OR (dg.scope_type='template' AND dg.template_id=${d}.template_id) OR (dg.scope_type='department' AND dg.department_id=${d}.drafter_department_id)))`;
function visible(d, userId, isAdmin, now) {
  if (isAdmin) return { sql: '1=1', args: [] };
  return {
    sql: `(${d}.drafter_user_id=? OR EXISTS (SELECT 1 FROM approval_lines l JOIN approval_line_assignees a ON a.line_id=l.id WHERE l.document_id=${d}.id
      AND (a.assigned_user_id=? OR a.delegated_from_user_id=? OR ${DELEG('a', d)}))
      OR EXISTS (SELECT 1 FROM approval_references r WHERE r.document_id=${d}.id AND r.user_id=?))`,
    args: [userId, userId, userId, userId, now, now, userId],
  };
}

const INBOX_SQL = `SELECT d.id AS document_id, d.document_number, d.title, d.status AS document_status, t.name AS template_name, d.drafter_user_id,
    COALESCE(NULLIF(p.preferred_name,''),NULLIF(p.full_name,''),p.name,'알 수 없음') AS drafter_name, d.submitted_at,
    l.id AS active_line_id, l.step_order, l.step_kind, l.line_mode, a.id AS assignee_id, a.status AS assignee_status, (a.assigned_user_id<>?) AS is_delegated
  FROM approval_line_assignees a JOIN approval_lines l ON l.id=a.line_id JOIN approval_documents d ON d.id=l.document_id
  JOIN approval_templates t ON t.id=d.template_id LEFT JOIN profiles p ON p.id=d.drafter_user_id
  WHERE d.status IN ('in_progress','held') AND l.status IN ('active','held') AND a.status IN ('pending','held')
    AND (a.assigned_user_id=? OR ${DELEG('a', 'd')})`;
const inboxArgs = (uid, now) => [uid, uid, uid, now, now];

// 한 문서의 사실 묶음. 열람 판단·가능한 작업·상세 조회가 모두 이것을 쓴다.
async function loadFacts(env, userId, docId, { isAdmin, isSuper }) {
  const S = mk(env);
  const now = nowIso();
  const [docs, lines, asg, refs, dels, blocking, tpl] = await many(env, [
    S('SELECT * FROM approval_documents WHERE id=?', docId),
    S('SELECT * FROM approval_lines WHERE document_id=? ORDER BY step_order, created_at', docId),
    S('SELECT a.* FROM approval_line_assignees a JOIN approval_lines l ON l.id=a.line_id WHERE l.document_id=? ORDER BY a.assignee_order, a.id', docId),
    S('SELECT * FROM approval_references WHERE document_id=?', docId),
    S("SELECT * FROM approval_delegations WHERE delegate_user_id=? AND status IN ('scheduled','active')", userId),
    S(`SELECT 1 AS x FROM approval_actions WHERE document_id=? AND action_type IN (${F.RECALL_BLOCKING_ACTIONS.map(() => '?').join(',')}) LIMIT 1`, docId, ...F.RECALL_BLOCKING_ACTIONS),
    S('SELECT t.* FROM approval_templates t WHERE t.id=(SELECT template_id FROM approval_documents WHERE id=?)', docId),
  ]);
  const doc = docs[0] ? docOut(docs[0]) : null;
  const byLine = new Map();
  for (const a of asg) { if (!byLine.has(a.line_id)) byLine.set(a.line_id, []); byLine.get(a.line_id).push(a); }
  return {
    userId, isApproved: true, isAdmin, isSuperAdmin: isSuper, now, doc,
    lines: lines.map((l) => ({ ...l, assignees: byLine.get(l.id) ?? [] })),
    assignees: asg, referenceRows: refs, referenceUserIds: refs.map((r) => r.user_id), delegationsToMe: dels,
    hasBlockingAction: blocking.length > 0, templateRow: tpl[0] ?? null, templateSettings: J(tpl[0]?.settings, {}),
  };
}

// 다른 사용자(서명 URL 소유자)에 대한 열람 확인.
async function canViewAs(env, uid, docId) {
  const ok = await first(env, "SELECT 1 AS ok FROM profiles WHERE id=? AND membership_status='approved' AND employment_status<>'resigned'", uid);
  if (!ok) return false;
  const role = await getEffectiveRole(env, uid);
  return F.canViewDocument(await loadFacts(env, uid, docId, { isAdmin: roleAtLeast(role, 'admin'), isSuper: role === 'super_admin' }));
}

// ---------- 쓰기 보조 ----------
// 여러 행을 한 구문으로(바인딩 100개 제한 때문에 나눈다). guard 가 있으면 그 조건일 때만 들어간다.
function insertRows(S, table, cols, rows, guard = null) {
  const g = guard ?? { sql: '1', args: [] };
  const per = Math.max(1, Math.floor((95 - g.args.length) / cols.length));
  return chunk(rows, per).map((part) => S(
    `INSERT INTO ${table} (${cols.join(',')}) SELECT * FROM (VALUES ${part.map(() => `(${cols.map(() => '?').join(',')})`).join(',')}) WHERE ${g.sql}`,
    ...part.flat(), ...g.args));
}
const nonceGuard = (nonce) => ({ sql: 'EXISTS (SELECT 1 FROM approval_actions WHERE id=?)', args: [nonce] });
const audit = (S, actorId, action, targetType, targetId, metadata, guard = 'changes()>0') => S(
  `INSERT INTO audit_logs (id,actor_user_id,action,target_type,target_id,metadata) SELECT ?,?,?,?,?,? WHERE ${guard}`,
  uuid(), actorId, action, targetType, targetId, JSON.stringify(metadata));

const NOTICE_COLS = ['id', 'user_id', 'notification_type', 'title', 'message', 'route', 'related_entity_type', 'related_entity_id', 'created_at'];
function notices(userIds, spec, docId, now, entityType = 'approval_document') {
  return [...new Set(userIds)].map((user_id) => ({
    id: uuid(), user_id, notification_type: spec.type, title: spec.title, message: spec.message, route: spec.route,
    related_entity_type: entityType, related_entity_id: docId, read_at: null, created_at: now,
  }));
}
const noticeStmts = (S, rows, guard) => insertRows(S, 'groupware_notifications', NOTICE_COLS, rows.map((r) => NOTICE_COLS.map((c) => r[c])), guard);
function pushNotices(ctx, rows) {
  if (!ctx.env.PRESENCE_HUB || !rows.length) return;
  const p = Promise.all(rows.map((r) => notify(ctx.env, r.user_id, r)));
  if (ctx.execCtx?.waitUntil) ctx.execCtx.waitUntil(p); else p.catch(() => {});
}

// ================= 카탈로그 / 양식 관리 =================
async function authoringCatalog(env) {
  const S = mk(env);
  const [cats, tpls, users] = await many(env, [
    S('SELECT * FROM approval_categories WHERE is_active=1 AND archived_at IS NULL ORDER BY sort_order, name'),
    S(`SELECT t.*, c.name AS category_name, ${VER_SELECT} FROM approval_templates t JOIN approval_categories c ON c.id=t.category_id
        JOIN approval_template_versions v ON v.id=t.current_version_id
       WHERE t.is_active=1 AND t.archived_at IS NULL AND v.status='published' ORDER BY c.sort_order, t.name`),
    S(`SELECT p.id, ${NAME} AS name, d.name AS department_name, po.name AS position_name FROM profiles p
        LEFT JOIN departments d ON d.id=p.department_id LEFT JOIN positions po ON po.id=p.position_id
       WHERE p.membership_status='approved' ORDER BY d.sort_order IS NULL, d.sort_order, p.name`),
  ]);
  return { categories: cats.map(catOut), templates: tpls.map(splitVersion), users };
}

def('get_approval_authoring_catalog', async (ctx) => { await member(ctx); return authoringCatalog(ctx.env); });

def('get_approval_admin_catalog', async (ctx) => {
  await adminOnly(ctx);
  const S = mk(ctx.env);
  const [cats, tpls] = await many(ctx.env, [
    S('SELECT * FROM approval_categories ORDER BY sort_order, name'),
    S(`SELECT t.*, c.name AS category_name, ${VER_SELECT} FROM approval_templates t LEFT JOIN approval_categories c ON c.id=t.category_id
        LEFT JOIN approval_template_versions v ON v.id=t.current_version_id ORDER BY c.sort_order, t.name`),
  ]);
  return { categories: cats.map(catOut), templates: tpls.map(splitVersion), users: (await authoringCatalog(ctx.env)).users };
});

def('manage_approval_category', async (ctx, p) => {
  const { user } = await adminOnly(ctx);
  const c = F.parseCategoryInput(p.p_category);
  const S = mk(ctx.env);
  const now = nowIso();
  const id = c.id || uuid();
  if (c.id && !(await first(ctx.env, 'SELECT 1 AS x FROM approval_categories WHERE id=?', c.id))) fail(404, 'approval_category_not_found', 'P0002');
  try {
    await batch(ctx.env, [
      c.id
        ? S('UPDATE approval_categories SET name=?,code=?,description=?,sort_order=?,is_active=?,archived_at=CASE WHEN ? THEN COALESCE(archived_at,?) ELSE NULL END,updated_at=? WHERE id=?',
          c.name, c.code, c.description, c.sort_order, c.is_active ? 1 : 0, c.archived ? 1 : 0, now, now, id)
        : S('INSERT INTO approval_categories (id,name,code,description,sort_order,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
          id, c.name, c.code, c.description, c.sort_order, c.is_active ? 1 : 0, user.id, now, now),
      audit(S, user.id, 'approval.category.saved', 'approval_category', id, { code: c.code }, '1'),
    ]);
  } catch (e) { if (conflictMsg(e)) fail(409, 'duplicate_approval_category_code', '23505'); throw e; }
  return id;
});

def('manage_approval_template', async (ctx, p) => {
  const { user } = await adminOnly(ctx);
  const t = F.parseTemplateInput(p.p_template, p.p_form_schema, p.p_line_schema);
  const { env } = ctx;
  const S = mk(env);
  const now = nowIso();
  if (t.category_id && !(await first(env, 'SELECT 1 AS x FROM approval_categories WHERE id=?', t.category_id))) fail(422, 'invalid_approval_template', '22023');
  if (t.id && !(await first(env, 'SELECT 1 AS x FROM approval_templates WHERE id=?', t.id))) fail(404, 'approval_template_not_found', 'P0002');
  const id = t.id || uuid();
  const versionId = uuid();
  const next = (await first(env, 'SELECT COALESCE(MAX(version_number),0)+1 AS n FROM approval_template_versions WHERE template_id=?', id)).n;
  const settings = JSON.stringify(t.settings);
  try {
    await batch(env, [
      t.id
        ? S('UPDATE approval_templates SET category_id=?,name=?,code=?,description=?,document_prefix=?,settings=?,is_active=?,archived_at=CASE WHEN ? THEN COALESCE(archived_at,?) ELSE NULL END,updated_at=? WHERE id=?',
          t.category_id, t.name, t.code, t.description, t.prefix, settings, t.is_active ? 1 : 0, t.archived ? 1 : 0, now, now, id)
        : S('INSERT INTO approval_templates (id,category_id,name,code,description,document_prefix,settings,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          id, t.category_id, t.name, t.code, t.description, t.prefix, settings, t.is_active ? 1 : 0, user.id, now, now),
      S("UPDATE approval_template_versions SET status='retired' WHERE template_id=? AND status='published'", id),
      S("INSERT INTO approval_template_versions (id,template_id,version_number,form_schema,line_schema,settings_snapshot,status,published_by,published_at,created_at) VALUES (?,?,?,?,?,?,'published',?,?,?)",
        versionId, id, next, JSON.stringify(t.form_schema), JSON.stringify(t.line_schema), settings, user.id, now, now),
      S('UPDATE approval_templates SET current_version_id=? WHERE id=?', versionId, id),
      audit(S, user.id, 'approval.template.published', 'approval_template', id, { version: next }, '1'),
    ]);
  } catch (e) { if (conflictMsg(e)) fail(409, 'duplicate_approval_template_code', '23505'); throw e; }
  return id;
});

// ================= 기안 저장 =================
function lineLookup(env) {
  const ids = async (sql, ...a) => (await all(env, sql, ...a)).map((r) => r.id);
  const approved = "p.membership_status='approved'";
  const withRole = (cond) => `SELECT p.id FROM profiles p WHERE ${approved} AND EXISTS (SELECT 1 FROM user_role_assignments ura WHERE ura.user_id=p.id AND ${cond} AND ura.is_active=1 AND ura.revoked_at IS NULL) ORDER BY p.name, p.id`;
  return {
    async approvedAmong(list) {
      const have = new Set();
      for (const c of chunk(list, 90)) (await all(env, `SELECT id FROM profiles WHERE membership_status='approved' AND id IN (${c.map(() => '?').join(',')})`, ...c)).forEach((r) => have.add(r.id));
      return list.filter((id) => have.has(id));
    },
    byDepartment: (id) => ids(`SELECT p.id FROM profiles p WHERE ${approved} AND p.department_id=? ORDER BY p.name, p.id`, id),
    byRole: (code) => ids(withRole('ura.role_code=?'), code),
    management: () => ids(withRole("ura.role_code IN ('admin','super_admin')")),
    departmentHeadOf: (uid) => ids(`SELECT p.id FROM profiles p WHERE ${approved} AND p.id=(SELECT head_user_id FROM departments WHERE id=(SELECT department_id FROM profiles WHERE id=?))`, uid),
  };
}

async function resolveVersion(env, templateId, versionId) {
  if (versionId) { const v = await first(env, 'SELECT * FROM approval_template_versions WHERE id=?', versionId); if (v) return v; }
  return (await first(env,
    `SELECT v.* FROM approval_templates t JOIN approval_template_versions v ON v.id=t.current_version_id
      WHERE t.id=? AND t.is_active=1 AND t.archived_at IS NULL AND v.status='published'`, templateId))
    ?? (await first(env, "SELECT * FROM approval_template_versions WHERE template_id=? AND status='published' ORDER BY version_number DESC LIMIT 1", templateId));
}

def('save_approval_draft', async (ctx, p) => {
  const user = await member(ctx);
  const { env } = ctx;
  const S = mk(env);
  const title = F.validateTitle(p.p_title);
  let doc = null;
  if (p.p_document_id) {
    doc = await first(env, 'SELECT * FROM approval_documents WHERE id=?', p.p_document_id);
    if (!doc || doc.drafter_user_id !== user.id || !F.EDITABLE.includes(doc.status)) fail(403, 'approval_draft_update_denied', '42501');
  }
  const version = doc ? await resolveVersion(env, doc.template_id, doc.template_version_id) : await resolveVersion(env, p.p_template_id, null);
  if (!version) fail(422, 'approval_template_unavailable', '22023');
  const settings = J(version.settings_snapshot, {});
  const schema = p.p_line_schema_override ?? J(version.line_schema);
  const resolved = await F.resolveLineSchema({ schema, allowSelf: settings.allow_self_approval ?? true, drafterId: user.id, lookup: lineLookup(env) });

  const me = await profileSnap(env, user.id);
  const now = nowIso();
  const docId = doc ? doc.id : uuid();
  const revId = uuid();
  const editable = `EXISTS (SELECT 1 FROM approval_documents WHERE id=? AND drafter_user_id=? AND status IN ('draft','recalled','rejected'))`;
  const stmts = [];
  if (!doc) stmts.push(S("INSERT INTO approval_documents (id,template_id,template_version_id,title,drafter_user_id,drafter_department_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?,'draft',?,?)",
    docId, p.p_template_id, version.id, title, user.id, me?.department_id, now, now));
  stmts.push(S(
    `INSERT INTO approval_document_revisions (id,document_id,revision_number,title,body_json,form_data,drafter_snapshot,change_reason,created_by,created_at)
     SELECT ?,?,(SELECT COALESCE(MAX(revision_number),0)+1 FROM approval_document_revisions WHERE document_id=?),?,?,?,?,
       CASE WHEN EXISTS (SELECT 1 FROM approval_document_revisions WHERE document_id=?) THEN 'draft_updated' ELSE 'draft_created' END,?,?
     WHERE ${editable}`,
    revId, docId, docId, title, JSON.stringify(p.p_body_json ?? {}), JSON.stringify(p.p_form_data ?? {}),
    JSON.stringify({ user_id: user.id, name: me?.name || '기안자', department_id: me?.department_id, department_name: me?.department_name, position_name: me?.position_name, job_title_name: me?.job_title_name }),
    docId, user.id, now, docId, user.id));
  stmts.push(S(
    `UPDATE approval_documents SET title=?, template_version_id=?, current_revision_id=?, status='draft', draft_line_schema=?, updated_at=?
      WHERE id=? AND drafter_user_id=? AND status IN ('draft','recalled','rejected')`,
    title, version.id, revId, JSON.stringify(resolved), now, docId, user.id));
  const res = await batch(env, stmts);
  if (res[res.length - 1].meta.changes === 0) fail(403, 'approval_draft_update_denied', '42501');
  return docId;
});

// ================= 상신 =================
def('submit_approval_document_v2', async (ctx, p) => {
  const user = await member(ctx);
  const { env } = ctx;
  const S = mk(env);
  const docRow = await first(env, 'SELECT * FROM approval_documents WHERE id=?', p.p_document_id);
  const doc = docRow ? docOut(docRow) : null;
  if (!doc || doc.drafter_user_id !== user.id) fail(403, 'approval_submit_denied', '42501');
  const [revs, refs, prefix] = await many(env, [
    S('SELECT id FROM approval_document_revisions WHERE id=? AND document_id=?', doc.current_revision_id, doc.id),
    S('SELECT user_id FROM approval_references WHERE document_id=?', doc.id),
    S('SELECT document_prefix FROM approval_templates WHERE id=?', doc.template_id),
  ]);
  const ids = (Array.isArray(doc.draft_line_schema) ? doc.draft_line_schema : []).flatMap((s) => (Array.isArray(s?.assignees) ? s.assignees.map((a) => a?.user_id) : [])).filter(Boolean);
  const snaps = await profilesByIds(env, ids);
  const plan = F.planSubmit({ doc, revision: revs[0] ?? null, userId: user.id, approvedIds: new Set(snaps.keys()) });
  const needNumber = !doc.document_number;
  if (needNumber && !prefix[0]?.document_prefix?.trim()) fail(422, 'approval_template_prefix_required', '22023');

  const me = await profileSnap(env, user.id);
  const now = nowIso();
  const nonce = uuid();
  const g = nonceGuard(nonce);
  const year = new Date(now).getUTCFullYear();
  const lineRows = []; const asgRows = [];
  for (const s of plan.steps) {
    const lineId = uuid();
    lineRows.push([lineId, doc.id, doc.current_revision_id, s.step_order, s.step_kind, s.line_mode, s.required_count, s.is_blocking ? 1 : 0, s.status, s.status === 'active' ? now : null, now]);
    for (const a of s.assignees) {
      const sp = snaps.get(a.user_id);
      asgRows.push([uuid(), lineId, a.user_id, a.source, JSON.stringify({ user_id: sp.id, name: sp.name, department_name: sp.department_name, position_name: sp.position_name, job_title_name: sp.job_title_name }), a.order, a.status, now]);
    }
  }
  const stmts = [
    S(`UPDATE approval_documents SET status='in_progress', current_step_order=1, submitted_at=?, completed_at=NULL, recalled_at=NULL, updated_at=?
        WHERE id=? AND drafter_user_id=? AND status=? AND current_revision_id=?`, now, now, doc.id, user.id, doc.status, doc.current_revision_id),
    S(`INSERT INTO approval_actions (id,document_id,revision_id,actor_user_id,action_type,actor_snapshot,created_at) SELECT ?,?,?,?,?,?,? WHERE changes()>0`,
      nonce, doc.id, doc.current_revision_id, user.id, plan.actionType, JSON.stringify({ name: me?.name, department_name: me?.department_name }), now),
    S('DELETE FROM approval_lines WHERE document_id=? AND revision_id=? AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)', doc.id, doc.current_revision_id, nonce),
    ...insertRows(S, 'approval_lines', ['id', 'document_id', 'revision_id', 'step_order', 'step_kind', 'line_mode', 'required_count', 'is_blocking', 'status', 'activated_at', 'created_at'], lineRows, g),
    ...insertRows(S, 'approval_line_assignees', ['id', 'line_id', 'assigned_user_id', 'assignment_source', 'assignee_snapshot', 'assignee_order', 'status', 'created_at'], asgRows, g),
  ];
  if (needNumber) {
    stmts.push(
      S(`INSERT INTO approval_number_sequences (id,template_id,sequence_year,sequence_month,last_number,updated_at)
         SELECT ?,?,?,0,1,? WHERE EXISTS (SELECT 1 FROM approval_actions WHERE id=?) AND EXISTS (SELECT 1 FROM approval_documents WHERE id=? AND document_number IS NULL)
         ON CONFLICT(template_id,sequence_year,sequence_month) DO UPDATE SET last_number=last_number+1, updated_at=excluded.updated_at`,
        uuid(), doc.template_id, year, now, nonce, doc.id),
      S(`UPDATE approval_documents SET document_number=(SELECT t.document_prefix||'-'||?||'-'||printf('%06d',s.last_number) FROM approval_templates t
           JOIN approval_number_sequences s ON s.template_id=t.id AND s.sequence_year=? AND s.sequence_month=0 WHERE t.id=approval_documents.template_id)
         WHERE id=? AND document_number IS NULL AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)`, String(year), year, doc.id, nonce));
  }
  const noticeRows = [
    ...notices(plan.notifyFirstLine, F.NOTICE.requested(doc), doc.id, now),
    ...(plan.notifyReferences ? notices(refs.map((r) => r.user_id), F.NOTICE.referenced(doc), doc.id, now) : []),
    ...notices(plan.notifyUpcoming ?? [], F.NOTICE.upcoming(doc), doc.id, now),
  ];
  stmts.push(...noticeStmts(S, noticeRows, g));
  let res;
  try { res = await batch(env, stmts); } catch (e) { if (conflictMsg(e)) fail(409, 'approval_number_conflict', '23505'); throw e; }
  if (res[0].meta.changes === 0) fail(422, 'approval_document_not_submittable', '22023');
  pushNotices(ctx, noticeRows);
  // 휴대폰 알림톡: 결재자(첫 단계=결재 요청, 뒤 단계=결재 예정)와 참조자. 실패해도 기안은 그대로 둔다.
  const kinds = new Map();
  for (const id of plan.notifyFirstLine) kinds.set(id, '결재 요청');
  for (const id of plan.notifyUpcoming ?? []) if (!kinds.has(id)) kinds.set(id, '결재 예정');
  for (const r of refs) if (r.user_id !== user.id && !kinds.has(r.user_id)) kinds.set(r.user_id, '참조');
  const talk = notifyAlimtalk(ctx, kinds, { id: doc.id, title: doc.title, drafter_name: me?.name, submitted_at: now }, user.id);
  if (ctx.execCtx?.waitUntil) ctx.execCtx.waitUntil(talk); else talk.catch(() => {});
  return null;
});

const APPROVAL_GUIDE = {
  '결재 요청': '결재 요청 문서가 등록되었습니다.',
  '결재 예정': '결재 예정 문서가 등록되었습니다. 지금 미리 볼 수 있습니다.',
  '참조': '참조 문서가 등록되었습니다.',
};
async function notifyAlimtalk(ctx, kinds, doc, actorId) {
  const guides = new Map([...kinds].map(([id, k]) => [id, APPROVAL_GUIDE[k]]));
  await alimtalkNotify(ctx.env, {
    userIds: [...kinds.keys()], guides, kind: '전자결재', guide: APPROVAL_GUIDE['결재 요청'], title: doc.title,
    sender: doc.drafter_name, path: `approval/documents/${doc.id}`, channel: 'approval', ref: doc.id, actorId,
  });
}

// ================= 결재 처리 =================
async function processAction(ctx, { documentId, assigneeId, action, opinion, credentialId = null, signed = false }) {
  if (!F.ACTIONS.includes(action)) fail(422, 'invalid_approval_action', '22023');
  const user = await member(ctx);
  const { env } = ctx;
  const S = mk(env);
  let credential = null;
  if (signed && action === 'approve') {
    credential = await first(env, 'SELECT * FROM approval_credentials WHERE id=? AND user_id=? AND archived_at IS NULL', credentialId, user.id);
    if (!credential) fail(422, 'active_signature_or_stamp_required', '22023');
  }
  const doc = await first(env, 'SELECT * FROM approval_documents WHERE id=?', documentId);
  if (!doc) fail(404, 'approval_document_not_found', 'P0002');
  const assignee = await first(env,
    'SELECT a.* FROM approval_line_assignees a JOIN approval_lines l ON l.id=a.line_id WHERE a.id=? AND l.document_id=? AND l.revision_id=?',
    assigneeId, doc.id, doc.current_revision_id);
  if (!assignee) fail(404, 'approval_assignment_not_found', 'P0002');
  const [lines, lineAsg, nexts, dels, nextUsers] = await many(env, [
    S('SELECT * FROM approval_lines WHERE id=?', assignee.line_id),
    S('SELECT id,status FROM approval_line_assignees WHERE line_id=?', assignee.line_id),
    S("SELECT id,step_order FROM approval_lines WHERE document_id=? AND revision_id=? AND status='waiting' AND step_order>(SELECT step_order FROM approval_lines WHERE id=?) ORDER BY step_order LIMIT 1", doc.id, doc.current_revision_id, assignee.line_id),
    S("SELECT * FROM approval_delegations WHERE delegator_user_id=? AND delegate_user_id=? AND status IN ('scheduled','active')", assignee.assigned_user_id, user.id),
    S('SELECT DISTINCT assigned_user_id FROM approval_line_assignees WHERE line_id=(SELECT id FROM approval_lines WHERE document_id=? AND revision_id=? AND status=\'waiting\' AND step_order>(SELECT step_order FROM approval_lines WHERE id=?) ORDER BY step_order LIMIT 1)',
      doc.id, doc.current_revision_id, assignee.line_id),
  ]);
  const line = lines[0];
  const now = nowIso();
  let delegationId = null;
  if (assignee.assigned_user_id !== user.id) {
    const dg = F.findDelegation(dels, { assignedUserId: assignee.assigned_user_id, actorId: user.id, doc, now });
    if (!dg) fail(403, 'approval_action_denied', '42501');
    delegationId = dg.id;
  }
  const plan = F.planAction({ action, doc, line, assignee, lineAssignees: lineAsg, nextLine: nexts[0] ?? null });
  const me = await profileSnap(env, user.id);
  const nonce = uuid();
  const g = nonceGuard(nonce);
  const rev = doc.current_revision_id;
  const stmts = [
    // 읽었던 상태 그대로일 때만 바뀐다(동시 처리 방지).
    S(`UPDATE approval_line_assignees SET status=?, acted_at=? WHERE id=? AND status=?
         AND (SELECT status FROM approval_lines WHERE id=?)=? AND (SELECT status FROM approval_documents WHERE id=?)=? AND (SELECT current_revision_id FROM approval_documents WHERE id=?)=?
         AND (SELECT COUNT(*) FROM approval_line_assignees WHERE line_id=? AND status='approved')=? AND (SELECT COUNT(*) FROM approval_line_assignees WHERE line_id=? AND status='pending')=?`,
      plan.assigneeStatus, plan.actedAt === 'set' ? now : null, assignee.id, assignee.status, line.id, line.status, doc.id, doc.status, doc.id, rev,
      line.id, lineAsg.filter((a) => a.status === 'approved').length, line.id, lineAsg.filter((a) => a.status === 'pending').length),
    S(`INSERT INTO approval_actions (id,document_id,revision_id,line_id,assignee_id,actor_user_id,action_type,opinion,actor_snapshot,delegation_id,credential_snapshot,created_at)
       SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE changes()>0`,
      nonce, doc.id, rev, line.id, assignee.id, user.id, action, String(opinion ?? '').trim() || null,
      JSON.stringify({ name: me?.name, department_id: me?.department_id }), delegationId,
      credential ? JSON.stringify({ credential_id: credential.id, credential_type: credential.credential_type, label: credential.label, storage_path: credential.storage_path, signed_at: now }) : null, now),
  ];
  const docUpdate = (sets, ...args) => S(`UPDATE approval_documents SET ${sets} WHERE id=? AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)`, ...args, doc.id, nonce);
  if (plan.cascadeReject) {
    stmts.push(
      S("UPDATE approval_line_assignees SET status='skipped' WHERE line_id IN (SELECT id FROM approval_lines WHERE document_id=? AND revision_id=?) AND status IN ('waiting','pending','held') AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", doc.id, rev, nonce),
      S("UPDATE approval_lines SET status=CASE WHEN id=? THEN 'rejected' ELSE 'canceled' END, completed_at=? WHERE document_id=? AND revision_id=? AND status IN ('waiting','active','held') AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", line.id, now, doc.id, rev, nonce),
      docUpdate("status='rejected', completed_at=?, updated_at=?", now, now));
  } else if (action === 'hold' || action === 'release_hold') {
    stmts.push(S('UPDATE approval_lines SET status=? WHERE id=? AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)', plan.lineStatus, line.id, nonce),
      docUpdate('status=?, updated_at=?', plan.docStatus, now));
  } else if (plan.lineStatus) {
    stmts.push(
      S("UPDATE approval_line_assignees SET status='skipped' WHERE line_id=? AND status='pending' AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", line.id, nonce),
      S("UPDATE approval_lines SET status='approved', completed_at=? WHERE id=? AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", now, line.id, nonce));
    if (plan.finalApprove) {
      stmts.push(docUpdate("status='approved', completed_at=?, updated_at=?", now, now),
        S("INSERT INTO approval_actions (id,document_id,revision_id,line_id,actor_user_id,action_type,actor_snapshot,created_at) SELECT ?,?,?,?,?,'final_approve',?,? WHERE EXISTS (SELECT 1 FROM approval_actions WHERE id=?)",
          uuid(), doc.id, rev, line.id, user.id, JSON.stringify({ name: me?.name }), now, nonce));
    } else {
      stmts.push(
        S("UPDATE approval_lines SET status='active', activated_at=? WHERE id=? AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", now, plan.next.id, nonce),
        S("UPDATE approval_line_assignees SET status='pending' WHERE line_id=? AND status='waiting' AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", plan.next.id, nonce),
        docUpdate("current_step_order=?, status='in_progress', updated_at=?", plan.next.step_order, now));
    }
  }
  const noticeRows = [];
  if (plan.notifyNextLine) noticeRows.push(...notices(nextUsers.map((r) => r.assigned_user_id).filter((id) => id !== user.id), F.NOTICE.requested(doc), doc.id, now));
  if (plan.notifyDrafter) noticeRows.push(...notices([doc.drafter_user_id], F.NOTICE.result(plan.notifyDrafter, doc), doc.id, now));
  stmts.push(...noticeStmts(S, noticeRows, g));
  const res = await batch(env, stmts);
  if (res[0].meta.changes === 0) fail(409, 'approval_action_state_conflict', '40001');
  pushNotices(ctx, noticeRows);
  // 휴대폰 알림톡: 다음 결재자에게 "차례", 기안자에게 승인·반려·보류 결과. 내용·의견은 넣지 않는다.
  const path = `approval/documents/${doc.id}`;
  const nextIds = plan.notifyNextLine ? nextUsers.map((r) => r.assigned_user_id).filter((id) => id !== user.id) : [];
  const jobs = [];
  if (nextIds.length) jobs.push(alimtalkNotify(env, { userIds: nextIds, kind: '전자결재', guide: '결재하실 차례입니다. 앞 단계 결재가 끝났습니다.',
    title: doc.title, sender: me?.name, path, channel: 'approval', ref: doc.id, actorId: user.id }));
  if (plan.notifyDrafter && doc.drafter_user_id !== user.id) jobs.push(alimtalkNotify(env, { userIds: [doc.drafter_user_id], kind: '전자결재',
    guide: { approved: '기안하신 문서가 최종 승인되었습니다.', rejected: '기안하신 문서가 반려되었습니다. 사유를 확인해 주세요.', held: '기안하신 문서가 보류되었습니다. 사유를 확인해 주세요.' }[plan.notifyDrafter] ?? '결재 결과가 등록되었습니다.',
    title: doc.title, sender: me?.name, path, channel: 'approval', ref: doc.id, actorId: user.id }));
  if (jobs.length) { const all2 = Promise.all(jobs); if (ctx.execCtx?.waitUntil) ctx.execCtx.waitUntil(all2); else all2.catch(() => {}); }
  return { status: plan.resultStatus, document_id: doc.id };
}

def('process_approval_action_v2', (ctx, p) => processAction(ctx, { documentId: p.p_document_id, assigneeId: p.p_assignee_id, action: p.p_action, opinion: p.p_opinion }));
def('process_signed_approval_action_v2', async (ctx, p) => (await processAction(ctx, {
  documentId: p.p_document_id, assigneeId: p.p_assignee_id, action: p.p_action, opinion: p.p_opinion, credentialId: p.p_credential_id, signed: true,
})).status);

def('recall_approval_document_v2', async (ctx, p) => {
  const user = await member(ctx);
  const { env } = ctx;
  const S = mk(env);
  const f = await loadFacts(env, user.id, p.p_document_id, { isAdmin: false, isSuper: false });
  F.assertRecallable({ doc: f.doc, userId: user.id, templateSettings: f.templateSettings, hasBlockingAction: f.hasBlockingAction });
  const me = await profileSnap(env, user.id);
  const now = nowIso();
  const nonce = uuid();
  const rev = f.doc.current_revision_id;
  const blocking = F.RECALL_BLOCKING_ACTIONS;
  const res = await batch(env, [
    S(`UPDATE approval_documents SET status='recalled', recalled_at=?, completed_at=?, updated_at=? WHERE id=? AND drafter_user_id=? AND status=?
         AND NOT EXISTS (SELECT 1 FROM approval_actions WHERE document_id=? AND action_type IN (${blocking.map(() => '?').join(',')}))`,
      now, now, now, f.doc.id, user.id, f.doc.status, f.doc.id, ...blocking),
    S("INSERT INTO approval_actions (id,document_id,revision_id,actor_user_id,action_type,opinion,actor_snapshot,created_at) SELECT ?,?,?,?,'recall',?,?,? WHERE changes()>0",
      nonce, f.doc.id, rev, user.id, String(p.p_opinion ?? '').trim() || null, JSON.stringify({ name: me?.name }), now),
    S("UPDATE approval_line_assignees SET status='skipped' WHERE line_id IN (SELECT id FROM approval_lines WHERE document_id=? AND revision_id=?) AND status IN ('waiting','pending','held') AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", f.doc.id, rev, nonce),
    S("UPDATE approval_lines SET status='canceled', completed_at=? WHERE document_id=? AND revision_id=? AND status IN ('waiting','active','held') AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", now, f.doc.id, rev, nonce),
  ]);
  if (res[0].meta.changes === 0) fail(422, 'approval_document_not_recallable', '22023');
  return null;
});

def('admin_cancel_approval_document', async (ctx, p) => {
  const { user, isSuper } = await actor(ctx);
  const { env } = ctx;
  const S = mk(env);
  const docRow = await first(env, 'SELECT * FROM approval_documents WHERE id=?', p.p_document_id);
  F.assertAdminCancel({ doc: docRow, isSuperAdmin: isSuper, reason: p.p_reason });
  const me = await profileSnap(env, user.id);
  const now = nowIso();
  const nonce = uuid();
  const g = nonceGuard(nonce);
  const rev = docRow.current_revision_id;
  const rows = notices([docRow.drafter_user_id], F.NOTICE.canceled(docRow), docRow.id, now);
  const res = await batch(env, [
    S("UPDATE approval_documents SET status='canceled', canceled_at=?, completed_at=?, updated_at=? WHERE id=? AND status=?", now, now, now, docRow.id, docRow.status),
    S("INSERT INTO approval_actions (id,document_id,revision_id,actor_user_id,action_type,opinion,actor_snapshot,created_at) SELECT ?,?,?,?,'admin_override',?,?,? WHERE changes()>0",
      nonce, docRow.id, rev, user.id, String(p.p_reason).trim(), JSON.stringify({ name: me?.name }), now),
    S("UPDATE approval_lines SET status='canceled', completed_at=? WHERE document_id=? AND revision_id=? AND status IN ('waiting','active','held') AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", now, docRow.id, rev, nonce),
    S("UPDATE approval_line_assignees SET status='skipped' WHERE line_id IN (SELECT id FROM approval_lines WHERE document_id=? AND revision_id=?) AND status IN ('waiting','pending','held') AND EXISTS (SELECT 1 FROM approval_actions WHERE id=?)", docRow.id, rev, nonce),
    ...noticeStmts(S, rows, g),
  ]);
  if (res[0].meta.changes === 0) fail(422, 'document_cannot_be_canceled', '22023');
  pushNotices(ctx, rows);
  return null;
});

def('archive_approval_document', async (ctx, p) => {
  const { user, isAdmin } = await actor(ctx);
  const S = mk(ctx.env);
  const doc = await first(ctx.env, 'SELECT * FROM approval_documents WHERE id=?', p.p_document_id);
  F.assertArchivable({ doc, userId: user.id, isAdmin, reason: p.p_reason });
  const now = nowIso();
  const res = await batch(ctx.env, [
    S("UPDATE approval_documents SET status='archived', archived_at=? WHERE id=? AND status=?", now, doc.id, doc.status),
    audit(S, user.id, 'approval.document.archived', 'approval_document', doc.id, { previous_status: doc.status, reason: [...String(p.p_reason).trim()].slice(0, 500).join('') }),
  ]);
  if (res[0].meta.changes === 0) fail(403, 'archive_not_allowed', '42501');
  return null;
});

// ================= 조회 =================
def('get_available_approval_actions', async (ctx, p) => {
  const a = await actor(ctx);
  return F.availableActions(await loadFacts(ctx.env, a.user.id, p.p_document_id, a));
});

// 아직 차례가 오지 않은 결재(뒤 단계·최종결재자)도 미리 볼 수 있게 목록을 준다.
def('get_my_approval_upcoming', async (ctx) => {
  const user = await member(ctx);
  return all(ctx.env, `SELECT DISTINCT d.id AS document_id, d.document_number, d.title, d.status AS document_status, t.name AS template_name, d.drafter_user_id,
      COALESCE(NULLIF(p.preferred_name,''),NULLIF(p.full_name,''),p.name,'알 수 없음') AS drafter_name, d.submitted_at, l.step_order, d.current_step_order
    FROM approval_line_assignees a JOIN approval_lines l ON l.id=a.line_id JOIN approval_documents d ON d.id=l.document_id
    JOIN approval_templates t ON t.id=d.template_id LEFT JOIN profiles p ON p.id=d.drafter_user_id
    WHERE d.status IN ('in_progress','held') AND l.revision_id=d.current_revision_id AND l.status='waiting' AND a.status='waiting' AND a.assigned_user_id=?
    ORDER BY d.submitted_at DESC`, user.id);
});

def('get_my_approval_inbox', async (ctx) => {
  const user = await member(ctx);
  const rows = await all(ctx.env, `${INBOX_SQL} ORDER BY d.submitted_at IS NULL, d.submitted_at, l.step_order`, ...inboxArgs(user.id, nowIso()));
  return rows.map((r) => ({ ...r, is_delegated: !!r.is_delegated }));
});

def('get_approval_home_summary', async (ctx) => {
  const a = await actor(ctx);
  const S = mk(ctx.env);
  const now = nowIso();
  const v = visible('d', a.user.id, a.isAdmin, now);
  const [inbox, drafts, outbox, done, recent] = await many(ctx.env, [
    S(`SELECT COUNT(*) AS n FROM (${INBOX_SQL})`, ...inboxArgs(a.user.id, now)),
    S("SELECT COUNT(*) AS n FROM approval_documents WHERE drafter_user_id=? AND status='draft'", a.user.id),
    S("SELECT COUNT(*) AS n FROM approval_documents WHERE drafter_user_id=? AND status IN ('submitted','in_progress','held','rejected','recalled')", a.user.id),
    S(`SELECT COUNT(*) AS n FROM approval_documents d WHERE d.status='approved' AND ${v.sql}`, ...v.args),
    S(`SELECT d.id,d.document_number,d.title,d.status,d.updated_at FROM approval_documents d WHERE ${v.sql} ORDER BY d.updated_at DESC LIMIT 5`, ...v.args),
  ]);
  return { inbox: inbox[0].n, drafts: drafts[0].n, outbox: outbox[0].n, completed: done[0].n, recent };
});

def('get_groupware_header_state', async (ctx) => {
  const user = await member(ctx);
  const S = mk(ctx.env);
  const [pending, unread, list] = await many(ctx.env, [
    S(`SELECT COUNT(*) AS n FROM (${INBOX_SQL})`, ...inboxArgs(user.id, nowIso())),
    S('SELECT COUNT(*) AS n FROM groupware_notifications WHERE user_id=? AND read_at IS NULL', user.id),
    S('SELECT id,notification_type,title,message,route,read_at,created_at FROM groupware_notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 20', user.id),
  ]);
  return { approval_pending: pending[0].n, unread_count: unread[0].n, notifications: list };
});

def('mark_groupware_notification_read', async (ctx, p) => {
  const user = await requireUser(ctx);
  const id = p.p_notification_id ?? null;
  await run(ctx.env, 'UPDATE groupware_notifications SET read_at=COALESCE(read_at,?) WHERE user_id=? AND (? IS NULL OR id=?)', nowIso(), user.id, id, id);
  return null;
});

def('get_my_approval_references', async (ctx) => {
  const user = await member(ctx);
  return all(ctx.env,
    `SELECT r.id AS reference_id, r.reference_type, r.read_at, r.created_at, d.id, d.document_number, d.title, d.status, d.submitted_at, t.name AS template_name, ${NAME} AS drafter_name
       FROM approval_references r JOIN approval_documents d ON d.id=r.document_id JOIN approval_templates t ON t.id=d.template_id JOIN profiles p ON p.id=d.drafter_user_id
      WHERE r.user_id=? ORDER BY r.created_at DESC`, user.id);
});

def('mark_approval_reference_read', async (ctx, p) => {
  const a = await actor(ctx);
  const ref = await first(ctx.env, 'SELECT * FROM approval_references WHERE id=? AND user_id=?', p.p_reference_id, a.user.id);
  if (!ref || !F.canViewDocument(await loadFacts(ctx.env, a.user.id, ref.document_id, a))) fail(403, 'reference_not_found', '42501');
  await run(ctx.env, 'UPDATE approval_references SET read_at=COALESCE(read_at,?) WHERE id=? AND user_id=?', nowIso(), ref.id, a.user.id);
  return null;
});

// 목록(기안함/임시/완료 등). 원본은 프론트가 approval_documents 를 직접 조회했다(RLS = 열람 가능 문서).
route('GET', '/api/gw/approval/documents', async (ctx) => {
  const a = await actor(ctx);
  const now = nowIso();
  const v = visible('d', a.user.id, a.isAdmin, now);
  const type = ctx.query.type;
  const cond = type === 'drafts' ? ["d.drafter_user_id=? AND d.status='draft'", [a.user.id]]
    : type === 'outbox' ? ["d.drafter_user_id=? AND d.status IN ('submitted','in_progress','held','rejected','recalled')", [a.user.id]]
      : type === 'completed' ? ["d.status='approved'", []] : ['1=1', []];
  const rows = await all(ctx.env,
    `SELECT d.*, t.name AS template_name_, ${NAME} AS drafter_name_ FROM approval_documents d LEFT JOIN approval_templates t ON t.id=d.template_id
       LEFT JOIN profiles p ON p.id=d.drafter_user_id WHERE ${cond[0]} AND ${v.sql} ORDER BY d.created_at DESC LIMIT 500`, ...cond[1], ...v.args);
  return rows.map(({ template_name_, drafter_name_, ...d }) => ({ ...docOut(d), template: { name: template_name_ }, template_name: template_name_, drafter_name: drafter_name_ || '알 수 없음' }));
});

route('GET', '/api/gw/approval/documents/:id', async (ctx) => {
  const a = await actor(ctx);
  const { env } = ctx;
  const S = mk(env);
  const f = await loadFacts(env, a.user.id, ctx.params.id, a);
  if (!F.canViewDocument(f)) fail(404, '문서를 찾을 수 없거나 접근 권한이 없습니다.', 'PGRST116');
  const { doc } = f;
  const [version, revision, actions, atts, comments, refs] = await many(env, [
    S('SELECT * FROM approval_template_versions WHERE id=?', doc.template_version_id),
    S('SELECT * FROM approval_document_revisions WHERE id=?', doc.current_revision_id),
    S('SELECT * FROM approval_actions WHERE document_id=? ORDER BY created_at, id', doc.id),
    S('SELECT * FROM approval_attachments WHERE document_id=? AND deleted_at IS NULL ORDER BY created_at, id', doc.id),
    S('SELECT * FROM approval_comments WHERE document_id=? AND deleted_at IS NULL ORDER BY created_at, id', doc.id),
    S(`SELECT r.*, ${NAME} AS user_name, po.name AS position_name, dep.name AS department_name FROM approval_references r LEFT JOIN profiles p ON p.id=r.user_id
        LEFT JOIN positions po ON po.id=p.position_id LEFT JOIN departments dep ON dep.id=p.department_id WHERE r.document_id=? ORDER BY r.created_at, r.id`, doc.id),
  ]);
  const url = async (kind, id) => fileUrl(await signFileToken(env, { kind, id, uid: a.user.id }));
  const credIds = new Map();
  for (const x of actions) { const cs = J(x.credential_snapshot); if (cs?.credential_id) credIds.set(x.id, cs.credential_id); }
  return {
    ...doc,
    template: f.templateRow ? tplOut(f.templateRow) : null,
    template_version: version[0] ? verOut(version[0]) : null,
    revision: revision[0] ? revOut(revision[0]) : null,
    lines: f.lines.map(({ assignees, ...l }) => ({ ...lineOut(l), assignees: assignees.map(asgOut) })),
    actions: await Promise.all(actions.map(async (x) => {
      const o = actOut(x);
      return o.credential_snapshot?.credential_id ? { ...o, credential_snapshot: { ...o.credential_snapshot, preview_url: await url('cred', o.credential_snapshot.credential_id) } } : o;
    })),
    attachments: await Promise.all(atts.map(async (x) => ({ ...x, download_url: await url('att', x.id) }))),
    comments: comments.map(cmtOut),
    references: refs,
    availableActions: F.availableActions(f),
  };
});

// ================= 의견 / 참조 =================
def('add_approval_comment', async (ctx, p) => {
  const a = await actor(ctx);
  const content = F.validateComment(p.p_content);
  const f = await loadFacts(ctx.env, a.user.id, p.p_document_id, a);
  if (!F.canViewDocument(f)) fail(422, 'invalid_approval_comment', '22023');
  const me = await profileSnap(ctx.env, a.user.id);
  const id = uuid();
  const now = nowIso();
  await run(ctx.env, 'INSERT INTO approval_comments (id,document_id,revision_id,author_user_id,content,author_snapshot,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    id, f.doc.id, f.doc.current_revision_id, a.user.id, content, JSON.stringify({ name: me?.name, department_name: me?.department_name }), now, now);
  // 의견 알림: 결재자가 쓰면 기안자에게, 기안자가 쓰면 지금 결재할 차례인 사람에게(그룹웨어 알림 + 알림톡, 의견 내용은 알림톡에 넣지 않는다).
  const isDrafter = f.doc.drafter_user_id === a.user.id;
  const activeIds = f.lines.filter((l) => l.revision_id === f.doc.current_revision_id && ['active', 'held'].includes(l.status))
    .flatMap((l) => l.assignees.filter((x) => ['pending', 'held'].includes(x.status)).map((x) => x.assigned_user_id));
  const to = [...new Set(isDrafter ? activeIds : [f.doc.drafter_user_id])].filter((id) => id && id !== a.user.id);
  if (to.length) {
    const rows = notices(to, { type: 'approval.comment', title: `결재 의견 · ${me?.name ?? ''}`, message: f.doc.title, route: F.documentRoute(f.doc.id) }, f.doc.id, now);
    await batch(ctx.env, noticeStmts(mk(ctx.env), rows, { sql: '1=1', args: [] }));
    pushNotices(ctx, rows);
    const job = alimtalkNotify(ctx.env, { userIds: to, kind: '전자결재', guide: '결재 문서에 의견이 등록되었습니다.', title: f.doc.title, sender: me?.name,
      path: `approval/documents/${f.doc.id}`, channel: 'approval_comment', ref: f.doc.id, throttleMin: 10, actorId: a.user.id });
    if (ctx.execCtx?.waitUntil) ctx.execCtx.waitUntil(job); else job.catch(() => {});
  }
  return id;
});

def('delete_approval_comment', async (ctx, p) => {
  const user = await requireUser(ctx);
  const now = nowIso();
  const r = await run(ctx.env, "UPDATE approval_comments SET deleted_at=?, content='삭제된 의견입니다.', updated_at=? WHERE id=? AND author_user_id=? AND deleted_at IS NULL", now, now, p.p_comment_id, user.id);
  if (!r.meta.changes) fail(403, 'comment_delete_denied', '42501');
  return null;
});

def('set_approval_references', async (ctx, p) => {
  const user = await requireUser(ctx);
  const { env } = ctx;
  const S = mk(env);
  const doc = await first(env, 'SELECT * FROM approval_documents WHERE id=?', p.p_document_id);
  const wanted = (Array.isArray(p.p_references) ? p.p_references : []).map((r) => r?.user_id).filter(Boolean);
  const snaps = await profilesByIds(env, wanted);
  const refs = F.validateReferences({ doc, userId: user.id, references: p.p_references ?? [], approvedIds: new Set(snaps.keys()) });
  const now = nowIso();
  const own = "EXISTS (SELECT 1 FROM approval_documents WHERE id=? AND drafter_user_id=? AND status='draft')";
  await batch(env, [
    S(`DELETE FROM approval_references WHERE document_id=? AND ${own}`, doc.id, doc.id, user.id),
    ...insertRows(S, 'approval_references', ['id', 'document_id', 'user_id', 'reference_type', 'added_by', 'created_at'],
      refs.map((r) => [uuid(), doc.id, r.user_id, r.reference_type, user.id, now]), { sql: own, args: [doc.id, user.id] }),
  ]);
  return null;
});

// ================= 위임 =================
def('get_my_approval_delegations', async (ctx) => {
  const user = await member(ctx);
  return all(ctx.env,
    `SELECT d.id,d.delegator_user_id,d.delegate_user_id,d.scope_type,d.template_id,d.starts_at,d.ends_at,d.reason,d.status,d.created_at, ${NAME} AS delegate_name, t.name AS template_name
       FROM approval_delegations d JOIN profiles p ON p.id=d.delegate_user_id LEFT JOIN approval_templates t ON t.id=d.template_id
      WHERE d.delegator_user_id=? ORDER BY d.created_at DESC`, user.id);
});

def('create_approval_delegation', async (ctx, p) => {
  const user = await member(ctx);
  const { env } = ctx;
  const S = mk(env);
  const input = F.parseDelegationInput(p);
  const now = nowIso();
  const [dlg, tpl, dep, chain, existing] = await many(env, [
    S("SELECT 1 AS x FROM profiles WHERE id=? AND membership_status='approved'", input.delegate_user_id),
    S('SELECT 1 AS x FROM approval_templates WHERE id=? AND is_active=1 AND archived_at IS NULL', input.template_id),
    S('SELECT 1 AS x FROM departments WHERE id=? AND is_active=1 AND archived_at IS NULL', input.department_id),
    S(`WITH RECURSIVE chain(user_id) AS (SELECT ? UNION SELECT d.delegate_user_id FROM approval_delegations d JOIN chain c ON d.delegator_user_id=c.user_id
         WHERE d.status IN ('scheduled','active') AND d.ends_at>?) SELECT 1 AS x FROM chain WHERE user_id=? LIMIT 1`, input.delegate_user_id, now, user.id),
    S("SELECT * FROM approval_delegations WHERE delegator_user_id=? AND status IN ('scheduled','active') AND ends_at>?", user.id, now),
  ]);
  const v = F.validateDelegation(input, { userId: user.id, now, delegateApproved: dlg.length > 0, templateOk: tpl.length > 0, departmentOk: dep.length > 0, chainReachesUser: chain.length > 0, existing });
  const id = uuid();
  const rows = notices([v.delegate_user_id], F.NOTICE.delegation(), id, now, 'approval_delegation');
  await batch(env, [
    S('INSERT INTO approval_delegations (id,delegator_user_id,delegate_user_id,scope_type,template_id,department_id,starts_at,ends_at,reason,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      id, user.id, v.delegate_user_id, v.scope_type, v.template_id, v.department_id, v.starts_at, v.ends_at, v.reason, v.status, user.id, now),
    audit(S, user.id, 'approval.delegation.created', 'approval_delegation', id, { scope_type: v.scope_type, starts_at: v.starts_at, ends_at: v.ends_at }, '1'),
    ...noticeStmts(S, rows, null),
  ]);
  pushNotices(ctx, rows);
  return id;
});

def('revoke_approval_delegation', async (ctx, p) => {
  const user = await requireUser(ctx);
  const S = mk(ctx.env);
  if (F.strLen(p.p_reason) < 2) fail(422, 'revocation_reason_required', '22023');
  const res = await batch(ctx.env, [
    S("UPDATE approval_delegations SET status='revoked', revoked_at=? WHERE id=? AND delegator_user_id=? AND status IN ('scheduled','active')", nowIso(), p.p_delegation_id, user.id),
    audit(S, user.id, 'approval.delegation.revoked', 'approval_delegation', p.p_delegation_id, { reason: [...String(p.p_reason).trim()].slice(0, 500).join('') }),
  ]);
  if (res[0].meta.changes === 0) fail(404, 'delegation_not_found', 'P0002');
  return null;
});

// ================= 서명/도장 =================
def('archive_approval_credential', async (ctx, p) => {
  const user = await requireUser(ctx);
  const now = nowIso();
  const r = await run(ctx.env, 'UPDATE approval_credentials SET archived_at=?, is_default=0, updated_at=? WHERE id=? AND user_id=? AND archived_at IS NULL', now, now, p.p_credential_id, user.id);
  if (!r.meta.changes) fail(404, 'credential_not_found', 'P0002');
  return null;
});

// ================= 파일(R2) =================
// 업로드: 본문 바이트를 그대로 PUT(Content-Type=MIME, ?name=파일명) 하는 방식을 권장한다(워커 CPU 절약). multipart(file 필드)도 받는다.
async function readUpload(ctx, maxBytes) {
  const type = ctx.request.headers.get('Content-Type') || '';
  if (type.startsWith('multipart/form-data')) {
    const file = (await ctx.request.formData()).get('file');
    if (!file || typeof file === 'string') fail(422, 'invalid_approval_attachment', '22023');
    return { name: file.name || ctx.query.name || '', mime: file.type || 'application/octet-stream', size: file.size, body: file.stream() };
  }
  const size = Number(ctx.request.headers.get('Content-Length'));
  if (!Number.isFinite(size) || size < 1) fail(411, 'invalid_approval_attachment', '22023');
  if (size > maxBytes) fail(413, 'invalid_approval_attachment', '22023');
  return { name: ctx.query.name || '', mime: type.split(';')[0].trim() || 'application/octet-stream', size, body: ctx.request.body };
}

route('PUT', '/api/gw/approval/documents/:id/attachments', async (ctx) => {
  const user = await member(ctx);
  const { env } = ctx;
  const S = mk(env);
  const doc = await first(env, 'SELECT id, drafter_user_id, status, current_revision_id FROM approval_documents WHERE id=?', ctx.params.id);
  const up = await readUpload(ctx, F.ATTACH.MAX_FILE);
  const agg = await first(env, 'SELECT COUNT(*) AS n, COALESCE(SUM(file_size),0) AS s FROM approval_attachments WHERE document_id=? AND deleted_at IS NULL', ctx.params.id);
  F.checkAttachmentUpload({ doc, userId: user.id, name: up.name, size: up.size, count: agg.n, total: agg.s });
  const path = `${doc.id}/${user.id}/${uuid()}-${F.safeFileName(up.name)}`;
  const mime = up.mime.trim() || 'application/octet-stream';
  const stored = await env.FILES.put(attachmentKey(path), up.body, { httpMetadata: { contentType: mime } });
  if (stored && stored.size !== up.size) { await env.FILES.delete(attachmentKey(path)); fail(422, 'invalid_approval_attachment', '22023'); }
  const id = uuid();
  const res = await run(env,
    `INSERT INTO approval_attachments (id,document_id,revision_id,storage_path,original_name,mime_type,file_size,uploaded_by,created_at)
     SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM approval_documents WHERE id=? AND drafter_user_id=? AND status='draft')
       AND (SELECT COUNT(*) FROM approval_attachments WHERE document_id=? AND deleted_at IS NULL)<? AND (SELECT COALESCE(SUM(file_size),0) FROM approval_attachments WHERE document_id=? AND deleted_at IS NULL)+?<=?`,
    id, doc.id, doc.current_revision_id, path, [...up.name.trim()].slice(0, 240).join(''), mime, up.size, user.id, nowIso(),
    doc.id, user.id, doc.id, F.ATTACH.MAX_COUNT, doc.id, up.size, F.ATTACH.MAX_TOTAL);
  if (!res.meta.changes) { await env.FILES.delete(attachmentKey(path)); fail(422, 'approval_attachment_limit', '22023'); }
  return id;
});

def('delete_approval_attachment', async (ctx, p) => {
  const user = await requireUser(ctx);
  const row = await first(ctx.env,
    `UPDATE approval_attachments SET deleted_at=? WHERE id=? AND deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM approval_documents d WHERE d.id=approval_attachments.document_id AND d.drafter_user_id=? AND d.status='draft') RETURNING storage_path`,
    nowIso(), p.p_attachment_id, user.id);
  if (!row) fail(403, 'attachment_delete_denied', '42501');
  await ctx.env.FILES.delete(attachmentKey(row.storage_path));
  return row.storage_path;
});

route('GET', '/api/gw/approval/credentials', async (ctx) => {
  const user = await member(ctx);
  const rows = await all(ctx.env, 'SELECT * FROM approval_credentials WHERE user_id=? AND archived_at IS NULL ORDER BY is_default DESC, created_at DESC', user.id);
  return Promise.all(rows.map(async (r) => ({ ...r, is_default: !!r.is_default, preview_url: fileUrl(await signFileToken(ctx.env, { kind: 'cred', id: r.id, uid: user.id })) })));
});

route('PUT', '/api/gw/approval/credentials', async (ctx) => {
  const user = await member(ctx);
  const { env } = ctx;
  const S = mk(env);
  const mime = (ctx.request.headers.get('Content-Type') || '').split(';')[0].trim();
  const declared = Number(ctx.request.headers.get('Content-Length'));
  if (declared > F.CRED.MAX) fail(413, 'invalid_approval_credential', '22023');
  const bytes = new Uint8Array(await ctx.request.arrayBuffer());
  const label = String(ctx.query.label ?? '').trim();
  F.checkCredentialUpload({ type: ctx.query.type, label, mime, size: bytes.length });
  if (F.sniffImage(bytes) !== mime) fail(422, 'invalid_approval_credential', '22023');
  const isDefault = ctx.query.is_default === '1' || ctx.query.is_default === 'true';
  const id = uuid();
  const path = `${user.id}/${uuid()}.${{ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime]}`;
  await env.FILES.put(credentialKey(path), bytes, { httpMetadata: { contentType: mime } });
  const now = nowIso();
  try {
    await batch(env, [
      ...(isDefault ? [S('UPDATE approval_credentials SET is_default=0, updated_at=? WHERE user_id=? AND archived_at IS NULL', now, user.id)] : []),
      S('INSERT INTO approval_credentials (id,user_id,credential_type,label,storage_path,mime_type,file_size,is_default,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, user.id, ctx.query.type, label, path, mime, bytes.length, isDefault ? 1 : 0, now, now),
      audit(S, user.id, 'approval.credential.registered', 'approval_credential', id, { credential_type: ctx.query.type }, '1'),
    ]);
  } catch (e) { await env.FILES.delete(credentialKey(path)); throw e; }
  return id;
});

// 서명 URL 로 내려받기. 토큰의 소유자가 지금도 볼 수 있는지 다시 확인한다.
route('GET', '/api/gw/approval/files/:token', async (ctx) => {
  const { env } = ctx;
  const t = await verifyFileToken(env, ctx.params.token);
  if (!t) fail(403, 'invalid_or_expired_file_link', 'forbidden');
  let key; let name; let mime;
  if (t.kind === 'att') {
    const r = await first(env, 'SELECT * FROM approval_attachments WHERE id=? AND deleted_at IS NULL', t.id);
    if (!r || !(await canViewAs(env, t.uid, r.document_id))) fail(404, 'file_not_found', 'not_found');
    key = attachmentKey(r.storage_path); name = r.original_name; mime = r.mime_type;
  } else if (t.kind === 'cred') {
    const r = await first(env, 'SELECT * FROM approval_credentials WHERE id=?', t.id);
    if (!r) fail(404, 'file_not_found', 'not_found');
    if (r.user_id !== t.uid) {
      const acts = await all(env, "SELECT document_id FROM approval_actions WHERE json_extract(credential_snapshot,'$.credential_id')=?", r.id);
      let ok = false;
      for (const a of acts) if (await canViewAs(env, t.uid, a.document_id)) { ok = true; break; }
      if (!ok) fail(404, 'file_not_found', 'not_found');
    }
    key = credentialKey(r.storage_path); name = `${r.label}`; mime = r.mime_type;
  } else fail(403, 'invalid_or_expired_file_link', 'forbidden');
  const obj = await env.FILES.get(key);
  if (!obj) fail(404, 'file_not_found', 'not_found');
  return new Response(obj.body, { headers: F.fileHeaders(name, mime) });
});

export function register(router) {
  for (const [method, path, handler] of routes) router.add(method, path, handler);
}
