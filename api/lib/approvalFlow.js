// 전자결재 상태 기계 + 권한 규칙(순수 함수). DB·네트워크를 만지지 않는다 — api/routes/approval.js 가 사실(facts)을 읽어 와서
// 여기로 판단을 맡기고, 여기서 나온 계획(plan)만 쓴다. 원본: source/supabase/migrations/*approval* 의 최종 함수들.
// 오류는 원본 PG 예외와 같은 message(코드 문자열)·errcode 로 던진다(프론트가 message 를 비교한다).
import { fail } from './http.js';

const forbidden = (m) => fail(403, m, '42501');
const invalid = (m) => fail(422, m, '22023');
const notFound = (m) => fail(404, m, 'P0002');
const conflict = (m) => fail(409, m, '40001');

export const EDITABLE = ['draft', 'recalled', 'rejected'];
export const ARCHIVABLE = ['approved', 'rejected', 'recalled', 'canceled'];
export const NOT_CANCELABLE = ['approved', 'canceled', 'archived'];
export const RECALL_BLOCKING_ACTIONS = ['approve', 'reject', 'hold', 'release_hold', 'delegate'];
export const ACTIONS = ['approve', 'reject', 'hold', 'release_hold'];
export const STEP_KINDS = ['approval', 'agreement', 'cooperation'];
export const LINE_MODES = ['sequential', 'parallel_all', 'parallel_required_count'];
export const ATTACH = { MAX_FILE: 20971520, MAX_COUNT: 10, MAX_TOTAL: 104857600 };
export const CRED = { MAX: 2097152, TYPES: ['signature', 'stamp'], MIME: ['image/png', 'image/jpeg', 'image/webp'] };

export const strLen = (s) => [...String(s ?? '').trim()].length;
const trimOrNull = (s, max) => { const t = String(s ?? '').trim(); return t ? [...t].slice(0, max).join('') : null; };
const toBool = (v, dflt) => (v === undefined || v === null || v === '' ? dflt : v === true || v === 1 || v === 'true' || v === '1');
const toInt = (v, dflt) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? n : dflt; };
export const documentRoute = (id) => `/approval/documents/${id}`;
export const formatDocumentNumber = (prefix, year, n) => `${prefix}-${year}-${String(n).padStart(6, '0')}`;

// ---------- 분류/양식 관리 입력 ----------
export function parseCategoryInput(c) {
  const name = String(c?.name ?? '').trim();
  const code = String(c?.code ?? '').trim().toLowerCase();
  if (strLen(name) < 1 || strLen(name) > 120 || !/^[a-z0-9][a-z0-9_-]{1,59}$/.test(code)) invalid('invalid_approval_category');
  return {
    id: c?.id || null, name, code, description: trimOrNull(c?.description, 500),
    sort_order: toInt(c?.sort_order, 100), is_active: toBool(c?.is_active, true), archived: toBool(c?.archived, false),
  };
}

export function parseTemplateInput(t, formSchema, lineSchema) {
  const name = String(t?.name ?? '').trim();
  const code = String(t?.code ?? '').trim().toUpperCase();
  const prefix = String(t?.document_prefix ?? '').trim().toUpperCase();
  if (strLen(name) < 1 || strLen(name) > 120 || !/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code) || !/^[A-Z0-9-]{1,20}$/.test(prefix)) invalid('invalid_approval_template');
  const form = formSchema ?? [];
  const lines = lineSchema ?? [];
  if (!Array.isArray(form) || !Array.isArray(lines) || lines.length === 0) invalid('invalid_approval_template_schema');
  for (const step of lines) {
    if (!STEP_KINDS.includes(step?.step_kind) || !LINE_MODES.includes(step?.line_mode)) invalid('invalid_approval_line_schema');
  }
  // 원본: (value - 'key') || {field_key: value->>'key'}
  const fields = form.map((f) => { const { key, ...rest } = f ?? {}; return { ...rest, field_key: key == null ? null : String(key) }; });
  const settings = { ...(t?.settings && typeof t.settings === 'object' ? t.settings : {}), line_editable: true };
  return {
    id: t?.id || null, category_id: t?.category_id || null, name, code, prefix, description: trimOrNull(t?.description, 500),
    settings, is_active: toBool(t?.is_active, true), archived: toBool(t?.archived, false),
    form_schema: { fields }, line_schema: lines,
  };
}

// ---------- 기안 저장: 결재선 해석 ----------
export function validateTitle(title) {
  const t = String(title ?? '').trim();
  if (strLen(t) < 1 || strLen(t) > 240) invalid('invalid_approval_title');
  return t;
}

function normalizeStep(step) {
  const step_kind = step?.step_kind ?? 'approval';
  const line_mode = step?.line_mode ?? 'sequential';
  if (!STEP_KINDS.includes(step_kind) || !LINE_MODES.includes(line_mode)) invalid('invalid_approval_line_schema');
  return { step_kind, line_mode, rawRequired: toInt(step?.required_count, 1), is_blocking: toBool(step?.is_blocking, true) };
}

const uniq = (arr) => [...new Set(arr)];

// lookup: { approvedAmong(ids)→ids(입력 순서 유지), byDepartment(id), byRole(code), management(), departmentHeadOf(userId) } — 전부 승인된 직원 id 배열.
// 반환: submit 이 읽는 draft_line_schema [{step_kind,line_mode,required_count,is_blocking,assignees:[{source,user_id}]}]
export async function resolveLineSchema({ schema, allowSelf, drafterId, lookup }) {
  if (!Array.isArray(schema) || schema.length === 0) invalid('approval_line_required');
  const ordered = schema.map((s, i) => ({ s, i }))
    .sort((a, b) => (toInt(a.s?.step_order, 1) - toInt(b.s?.step_order, 1)) || a.i - b.i).map((x) => x.s);
  const resolved = [];
  for (const step of ordered) {
    const meta = normalizeStep(step);
    let assignees;
    const notSelf = (ids) => ids.filter((id) => allowSelf || id !== drafterId);
    if (Array.isArray(step.assignee_user_ids)) {
      const ids = notSelf(await lookup.approvedAmong(uniq(step.assignee_user_ids.filter((x) => typeof x === 'string'))));
      assignees = ids.map((user_id) => ({ source: 'selected_user', user_id }));
    } else if (Array.isArray(step.assignees)) {
      assignees = step.assignees.map((a) => ({ source: a?.source || 'selected_user', user_id: a?.user_id }));
    } else {
      let ids;
      switch (step.target_type) {
        case 'user': ids = await lookup.approvedAmong([String(step.target_id ?? '')]); break;
        case 'department': ids = await lookup.byDepartment(String(step.target_id ?? '')); break;
        case 'role': ids = await lookup.byRole(String(step.target_id ?? '')); break;
        case 'management': ids = await lookup.management(); break;
        case 'drafter_department_head': ids = await lookup.departmentHeadOf(drafterId); break;
        default: invalid('invalid_approval_target_type');
      }
      assignees = notSelf(uniq(ids)).map((user_id) => ({ source: 'selected_user', user_id }));
    }
    // 원본(202608060007): 해석된 결재자가 없으면 기안자 본인으로 대체한다.
    if (assignees.length === 0) assignees = (await lookup.approvedAmong([drafterId])).map((user_id) => ({ source: 'selected_user', user_id }));
    if (assignees.length === 0) invalid('approval_line_has_no_assignee');
    if (meta.line_mode === 'parallel_required_count' && meta.rawRequired > assignees.length) invalid('approval_required_count_exceeds_assignees');
    resolved.push({ step_kind: meta.step_kind, line_mode: meta.line_mode, required_count: Math.max(meta.rawRequired, 1), is_blocking: meta.is_blocking, assignees });
  }
  return resolved;
}

// ---------- 상신 ----------
// doc: approval_documents 행(draft_line_schema 는 파싱됨), approvedIds: Set(승인된 직원 id)
export function planSubmit({ doc, revision, userId, approvedIds }) {
  if (!doc || doc.drafter_user_id !== userId) forbidden('approval_submit_denied');
  if (!EDITABLE.includes(doc.status)) invalid('approval_document_not_submittable');
  const schema = doc.draft_line_schema;
  if (!doc.current_revision_id || !Array.isArray(schema) || schema.length === 0) invalid('approval_line_required');
  if (!revision) notFound('approval_revision_not_found');
  const steps = schema.map((step, i) => {
    const assignees = Array.isArray(step?.assignees) ? step.assignees : [];
    if (assignees.length === 0) invalid('approval_line_has_no_assignee');
    const line_mode = step.line_mode ?? 'sequential';
    const step_kind = step.step_kind ?? 'approval';
    if (!LINE_MODES.includes(line_mode) || !STEP_KINDS.includes(step_kind)) invalid('invalid_approval_line_schema');
    const required_count = Math.max(toInt(step.required_count, 1), 1);
    if (line_mode === 'parallel_required_count' && required_count > assignees.length) invalid('approval_required_count_exceeds_assignees');
    const first = i === 0;
    return {
      step_order: i + 1, step_kind, line_mode, required_count, is_blocking: toBool(step.is_blocking, true),
      status: first ? 'active' : 'waiting',
      assignees: assignees.map((a, j) => {
        if (!approvedIds.has(a?.user_id)) invalid('approval_assignee_unavailable');
        return { user_id: a.user_id, source: a.source || 'user_selected', order: j + 1, status: first ? 'pending' : 'waiting' };
      }),
    };
  });
  return {
    steps,
    actionType: doc.status === 'draft' ? 'submit' : 'resubmit',
    notifyFirstLine: uniq(steps[0].assignees.map((a) => a.user_id)).filter((id) => id !== userId),
    // 뒤 단계 결재자(최종결재자 포함)도 기안 즉시 미리 볼 수 있게 알린다.
    notifyUpcoming: uniq(steps.slice(1).flatMap((s) => s.assignees.map((a) => a.user_id)))
      .filter((id) => id !== userId && !steps[0].assignees.some((a) => a.user_id === id)),
    notifyReferences: doc.status === 'draft', // 원본 트리거: draft -> in_progress 일 때만
  };
}

// ---------- 위임 ----------
export function delegationApplies(dg, doc, now) {
  if (!dg || !['scheduled', 'active'].includes(dg.status)) return false;
  if (!(dg.starts_at <= now && dg.ends_at > now)) return false;
  return dg.scope_type === 'all'
    || (dg.scope_type === 'template' && dg.template_id === doc.template_id)
    || (dg.scope_type === 'department' && dg.department_id === doc.drafter_department_id);
}

// 결재자 assignedUserId 의 일을 actorId 가 대신할 수 있는 위임(가장 최근 것). 없으면 null.
export function findDelegation(delegations, { assignedUserId, actorId, doc, now }) {
  return delegations
    .filter((d) => d.delegator_user_id === assignedUserId && d.delegate_user_id === actorId && delegationApplies(d, doc, now))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] ?? null;
}

export function parseDelegationInput(p) {
  const iso = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
  return {
    delegate_user_id: p?.p_delegate_user_id ?? null, scope_type: p?.p_scope_type,
    template_id: p?.p_template_id || null, department_id: p?.p_department_id || null,
    starts_at: iso(p?.p_starts_at), ends_at: iso(p?.p_ends_at), reason: String(p?.p_reason ?? '').trim(),
  };
}

// facts: { userId, now(ISO), delegateApproved, templateOk, departmentOk, chainReachesUser, existing[내 위임 행들] }
export function validateDelegation(input, facts) {
  const { now } = facts;
  const limit = new Date(now); limit.setFullYear(limit.getFullYear() + 1);
  if (!facts.delegateApproved || input.delegate_user_id === facts.userId || !['all', 'template', 'department'].includes(input.scope_type)
    || !input.starts_at || !input.ends_at || input.starts_at >= input.ends_at || input.ends_at <= now
    || input.ends_at > limit.toISOString() || strLen(input.reason) < 2) invalid('invalid_delegation');
  if (input.scope_type === 'template' && (!input.template_id || !facts.templateOk)) invalid('invalid_delegation_template');
  if (input.scope_type === 'department' && (!input.department_id || !facts.departmentOk)) invalid('invalid_delegation_department');
  if (facts.chainReachesUser) invalid('delegation_cycle_not_allowed');
  const target = input.scope_type === 'template' ? input.template_id : input.scope_type === 'department' ? input.department_id : null;
  const overlap = facts.existing.some((ex) => ['scheduled', 'active'].includes(ex.status) && ex.ends_at > now
    && ex.starts_at < input.ends_at && input.starts_at < ex.ends_at
    && (ex.scope_type === 'all' || input.scope_type === 'all'
      || (ex.scope_type === input.scope_type && (ex.template_id ?? ex.department_id) === target)));
  if (overlap) invalid('delegation_period_overlap');
  return {
    ...input,
    template_id: input.scope_type === 'template' ? input.template_id : null,
    department_id: input.scope_type === 'department' ? input.department_id : null,
    status: input.starts_at <= now ? 'active' : 'scheduled',
  };
}

// ---------- 열람 권한 / 가능한 작업 ----------
// facts: { userId, isApproved, isAdmin, doc, assignees:[{assigned_user_id,delegated_from_user_id}], referenceUserIds[], delegationsToMe[], now }
export function canViewDocument(f) {
  if (!f.isApproved || !f.doc) return false;
  if (f.doc.drafter_user_id === f.userId || f.isAdmin) return true;
  if (f.referenceUserIds.includes(f.userId)) return true;
  return f.assignees.some((a) => a.assigned_user_id === f.userId || a.delegated_from_user_id === f.userId
    || findDelegation(f.delegationsToMe, { assignedUserId: a.assigned_user_id, actorId: f.userId, doc: f.doc, now: f.now }));
}

// facts: canViewDocument 의 것 + { templateSettings, isSuperAdmin, lines:[{...line, assignees:[...]}], hasBlockingAction }
export function availableActions(f) {
  if (!f.doc) return null;
  if (!canViewDocument(f)) return {};
  const { doc } = f;
  const isDrafter = doc.drafter_user_id === f.userId;
  const policy = f.templateSettings?.recall_policy ?? 'before_first_action';
  const assignments = [];
  for (const line of [...f.lines].sort((a, b) => a.step_order - b.step_order)) {
    if (line.revision_id !== doc.current_revision_id || !['active', 'held'].includes(line.status)) continue;
    const mine = [...line.assignees].sort((a, b) => (a.assignee_order ?? 1) - (b.assignee_order ?? 1) || String(a.id).localeCompare(String(b.id)));
    for (const a of mine) {
      if (!['pending', 'held'].includes(a.status)) continue;
      const own = a.assigned_user_id === f.userId;
      if (!own && !findDelegation(f.delegationsToMe, { assignedUserId: a.assigned_user_id, actorId: f.userId, doc, now: f.now })) continue;
      const live = doc.status === 'in_progress' && a.status === 'pending';
      assignments.push({
        assignee_id: a.id, line_id: line.id, step_order: line.step_order, step_kind: line.step_kind, line_mode: line.line_mode,
        assignment_status: a.status, is_delegated: a.assigned_user_id !== f.userId, original_user_id: a.assigned_user_id,
        can_approve: live, can_reject: live, can_hold: live, can_release_hold: doc.status === 'held' && a.status === 'held',
      });
    }
  }
  return {
    can_edit: isDrafter && EDITABLE.includes(doc.status),
    can_submit: isDrafter && doc.status === 'draft',
    can_recall: isDrafter && ['submitted', 'in_progress'].includes(doc.status) && policy !== 'disabled' && !f.hasBlockingAction,
    can_archive: (isDrafter || f.isAdmin) && ARCHIVABLE.includes(doc.status),
    can_admin_cancel: !!f.isSuperAdmin && !NOT_CANCELABLE.includes(doc.status),
    assignments,
  };
}

// ---------- 결재 처리(승인/반려/보류/보류해제) ----------
export function assertActionAllowed({ action, doc, line, assignee }) {
  if (!ACTIONS.includes(action)) invalid('invalid_approval_action');
  if (action === 'release_hold') {
    if (doc.status !== 'held' || line.status !== 'held' || assignee.status !== 'held') conflict('approval_action_state_conflict');
  } else if (doc.status !== 'in_progress' || line.status !== 'active' || assignee.status !== 'pending') {
    conflict('approval_action_state_conflict');
  }
}

// 계획: 라우트가 이 값대로 SQL 을 만든다. lineAssignees 는 현재 줄의 모든 결재자 행, nextLine 은 step_order 가 더 크고 status='waiting' 인 가장 앞 줄.
export function planAction({ action, doc, line, assignee, lineAssignees, nextLine }) {
  assertActionAllowed({ action, doc, line, assignee });
  const base = { action, skipPendingInLine: false, next: null, finalApprove: false, notifyDrafter: null, notifyNextLine: false, cascadeReject: false };
  switch (action) {
    case 'reject':
      return { ...base, resultStatus: 'rejected', assigneeStatus: 'rejected', actedAt: 'set', lineStatus: 'rejected', docStatus: 'rejected', cascadeReject: true, notifyDrafter: 'rejected' };
    case 'hold':
      return { ...base, resultStatus: 'held', assigneeStatus: 'held', actedAt: 'set', lineStatus: 'held', docStatus: 'held', notifyDrafter: 'held' };
    case 'release_hold':
      return { ...base, resultStatus: 'in_progress', assigneeStatus: 'pending', actedAt: 'clear', lineStatus: 'active', docStatus: 'in_progress' };
    default: {
      const approved = lineAssignees.filter((a) => a.id !== assignee.id && a.status === 'approved').length + 1;
      const pending = lineAssignees.filter((a) => a.id !== assignee.id && a.status === 'pending').length;
      const complete = line.line_mode === 'parallel_required_count' ? approved >= (line.required_count ?? 1) : pending === 0;
      const out = { ...base, resultStatus: 'in_progress', assigneeStatus: 'approved', actedAt: 'set', lineStatus: null, docStatus: null };
      if (!complete) return out;
      out.lineStatus = 'approved';
      out.skipPendingInLine = true;
      if (!nextLine) return { ...out, resultStatus: 'approved', docStatus: 'approved', finalApprove: true, notifyDrafter: 'approved' };
      return { ...out, docStatus: 'in_progress', next: { id: nextLine.id, step_order: nextLine.step_order }, notifyNextLine: true };
    }
  }
}

// ---------- 회수 / 관리자 취소 / 보관 ----------
export function assertRecallable({ doc, userId, templateSettings, hasBlockingAction }) {
  if (!doc || doc.drafter_user_id !== userId) forbidden('approval_recall_denied');
  if (!['submitted', 'in_progress', 'held'].includes(doc.status)
    || (templateSettings?.recall_policy ?? 'before_first_action') === 'disabled' || hasBlockingAction) invalid('approval_document_not_recallable');
}

export function assertAdminCancel({ doc, isSuperAdmin, reason }) {
  if (!isSuperAdmin || strLen(reason) < 2) forbidden('admin_cancel_denied');
  if (!doc) invalid('document_cannot_be_canceled');
  if (NOT_CANCELABLE.includes(doc.status)) invalid('document_cannot_be_canceled');
}

export function assertArchivable({ doc, userId, isAdmin, reason }) {
  if (strLen(reason) < 2) invalid('archive_reason_required');
  if (!doc || !ARCHIVABLE.includes(doc.status) || !(doc.drafter_user_id === userId || isAdmin)) forbidden('archive_not_allowed');
}

// ---------- 참조 / 의견 ----------
export function validateReferences({ doc, userId, references, approvedIds }) {
  if (!doc || doc.drafter_user_id !== userId || doc.status !== 'draft' || !Array.isArray(references ?? [])) forbidden('reference_update_denied');
  const out = [];
  for (const item of references ?? []) {
    const type = item?.reference_type ?? 'reference';
    if (item?.user_id === userId || !['reference', 'reader'].includes(type) || !approvedIds.has(item?.user_id)) invalid('invalid_approval_reference');
    if (!out.some((o) => o.user_id === item.user_id && o.reference_type === type)) out.push({ user_id: item.user_id, reference_type: type });
  }
  return out;
}

export function validateComment(content) {
  const c = String(content ?? '').trim();
  if (strLen(c) < 1 || strLen(c) > 2000) invalid('invalid_approval_comment');
  return c;
}

// ---------- 파일 ----------
export function checkAttachmentUpload({ doc, userId, name, size, count, total }) {
  if (!doc || doc.drafter_user_id !== userId || doc.status !== 'draft' || strLen(name) < 1 || strLen(name) > 240
    || !(size >= 1 && size <= ATTACH.MAX_FILE)) invalid('invalid_approval_attachment');
  if (count >= ATTACH.MAX_COUNT) invalid('approval_attachment_limit');
  if (total + size > ATTACH.MAX_TOTAL) invalid('approval_attachment_total_limit');
}

// R2 키에 한글/공백이 있어도 되지만 경로·헤더 문제를 피하려고 원본 클라이언트와 같은 규칙으로 ASCII 이름을 만든다.
export function safeFileName(name) {
  const s = String(name ?? '');
  const dot = s.lastIndexOf('.');
  const ext = dot !== -1 ? s.slice(dot).toLowerCase().replace(/[^a-z0-9.]/g, '') : '';
  const base = (dot !== -1 ? s.slice(0, dot) : s).replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'attachment';
  return `${base}${ext && ext !== '.' ? (ext.startsWith('.') ? ext : `.${ext}`) : ''}`;
}

export function checkCredentialUpload({ type, label, mime, size }) {
  if (!CRED.TYPES.includes(type) || strLen(label) < 1 || strLen(label) > 40 || !CRED.MIME.includes(mime) || !(size >= 1 && size <= CRED.MAX)) invalid('invalid_approval_credential');
}

// 선언된 MIME 이 실제 파일 머리와 맞는지(이미지 위장 방지).
export function sniffImage(bytes) {
  const b = bytes;
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

// 브라우저가 문서로 해석할 수 있는 형식(HTML/SVG 등)은 인라인으로 내보내지 않는다.
const INLINE = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/plain']);
export function fileHeaders(name, mime) {
  const inline = INLINE.has(mime);
  const encoded = encodeURIComponent(name ?? 'file').replace(/['()]/g, escape).replace(/\*/g, '%2A');
  return {
    'Content-Type': inline ? mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=300',
  };
}

// ---------- 알림 문구 ----------
export const NOTICE = {
  requested: (doc) => ({ type: 'approval.requested', title: '새 결재 요청', message: doc.title, route: documentRoute(doc.id) }),
  referenced: (doc) => ({ type: 'approval.referenced', title: '결재 문서 참조 요청', message: doc.title, route: documentRoute(doc.id) }),
  upcoming: (doc) => ({ type: 'approval.upcoming', title: '결재 예정 문서(미리 보기)', message: doc.title, route: documentRoute(doc.id) }),
  result: (status, doc) => ({
    type: `approval.${status}`,
    title: { approved: '결재가 완료되었습니다', rejected: '결재가 반려되었습니다', held: '결재가 보류되었습니다' }[status],
    message: doc.title, route: documentRoute(doc.id),
  }),
  canceled: (doc) => ({ type: 'approval.canceled', title: '결재 문서 관리자 취소', message: doc.title, route: documentRoute(doc.id) }),
  delegation: () => ({ type: 'approval.delegation.started', title: '결재 위임이 등록되었습니다', message: '전자결재 위임 범위를 확인해 주세요.', route: '/approval/delegations' }),
};
