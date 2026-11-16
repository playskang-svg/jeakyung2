#!/usr/bin/env node
// 전자결재 이관: Supabase(분류·양식·문서·결재선·이력·참조·의견·첨부·위임·서명/도장·알림) → D1 upsert SQL + R2 업로드 목록.
//
//   라이브:  SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/migrate/approval.mjs [--download-files] [--out DIR]
//   샘플:    node scripts/migrate/approval.mjs --from-dir scripts/migrate/sample/approval [--out DIR]
//
// 출력(기본 .wrangler/migrate-out):
//   approval.sql           D1 에 넣을 SQL.  npx wrangler d1 execute DB --remote --file .wrangler/migrate-out/approval.sql
//   approval.r2.json       R2 업로드 목록 [{key, file, contentType, size, bucket}]
//                          첨부   key = approval/attachments/<원본 storage_path>   (원본 버킷 groupware-approval-attachments)
//                          서명   key = approval/credentials/<원본 storage_path>   (원본 버킷 groupware-approval-credentials)
//   approval.r2.cmds.txt   wrangler r2 object put 명령 목록(파일을 받아 둔 경우)
//
// 실행 순서: identity.mjs(users/profiles/departments…) → approval.mjs. 문서·결재선이 users/departments 를 참조한다.
// 멱등: INSERT … ON CONFLICT DO UPDATE 만 쓴다(INSERT OR REPLACE 는 삭제 후 삽입이라 자식 행이 CASCADE 로 사라진다).
// 시드(0201)가 만든 기본 분류/양식은 이관할 분류·양식이 하나라도 있으면 먼저 지운다(code 가 UNIQUE 이고, 원본이 진실이다).
//   → 운영 문서가 생기기 전의 새 D1 에서 실행할 것.
// 순서: 부모 → 자식. 순환 참조(양식↔버전, 문서↔개정본)는 current_* 를 나중에 UPDATE 로 채운다.
// 문서 번호 시퀀스: 원본의 월(NULL/0)을 0 으로 모으고, 이미 발급된 문서 번호의 최대값보다 작지 않게 올린다(번호 중복 방지).
// 알림 route: 예전 '/groupware/…' 접두사를 떼어 라우터 basename 과 맞춘다.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUCKETS = { attachments: 'groupware-approval-attachments', credentials: 'groupware-approval-credentials' };
const R2_BUCKET = 'jeakyung2-files';
const PAGE = 1000;
const CHUNK_BYTES = 40_000;
export const SEED_ID_PREFIX = 'a0000000-0000-4000-8000-';

export const TABLES = {
  approval_categories: 'id', approval_templates: 'id', approval_template_versions: 'id', approval_number_sequences: 'id',
  approval_documents: 'id', approval_document_revisions: 'id', approval_lines: 'id', approval_line_assignees: 'id', approval_actions: 'id',
  approval_references: 'id', approval_comments: 'id', approval_attachments: 'id', approval_delegations: 'id', approval_authority_rules: 'id',
  approval_saved_lines: 'id', approval_credentials: 'id', groupware_notifications: 'id', profiles: 'id',
};

// ---- 변환 ----
export const toIso = (v) => {
  if (v == null || v === '') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const bool = (v) => (v === true || v === 't' || v === 1 || v === 'true' ? 1 : 0);
const boolOr = (v, d) => (v == null ? d : bool(v));
const jsonText = (v, fallback) => (v == null ? fallback : typeof v === 'string' ? v : JSON.stringify(v));
const num = (v) => (v == null || v === '' ? null : Number(v));

export function sqlValue(v) {
  if (v == null) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

export function chunkByBytes(text, maxBytes = CHUNK_BYTES) {
  const chunks = [];
  let current = '';
  let size = 0;
  for (const ch of String(text)) {
    const bytes = Buffer.byteLength(ch);
    if (size + bytes > maxBytes) { chunks.push(current); current = ''; size = 0; }
    current += ch; size += bytes;
  }
  chunks.push(current);
  return chunks;
}

// 행마다 한 문장. 큰 텍스트 칼럼(D1 은 문장 하나 100KB 제한)은 첫 조각만 넣고 나머지를 UPDATE … || '…' 로 이어 붙인다.
function upsert(table, rows, cols, keys) {
  const out = [];
  for (const row of rows) {
    const extra = [];
    const values = cols.map((c) => {
      const v = row[c];
      if (typeof v === 'string' && Buffer.byteLength(v) > CHUNK_BYTES) { const [head, ...rest] = chunkByBytes(v); extra.push([c, rest]); return head; }
      return v;
    });
    const updates = cols.filter((c) => !keys.includes(c)).map((c) => `${c}=excluded.${c}`);
    out.push(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${values.map(sqlValue).join(',')}) ON CONFLICT(${keys.join(',')}) DO ${updates.length ? `UPDATE SET ${updates.join(',')}` : 'NOTHING'};`);
    const where = keys.map((k) => `${k}=${sqlValue(row[k])}`).join(' AND ');
    for (const [c, rest] of extra) for (const piece of rest) out.push(`UPDATE ${table} SET ${c}=${c}||${sqlValue(piece)} WHERE ${where};`);
  }
  return out;
}

const DOC_NUMBER = /^(.+)-(\d{4})-(\d+)$/;

// 순수 변환: 원본 테이블 JSON → { sql, files, stats, warnings }
export function buildApprovalSql(data) {
  const warnings = [];
  const stats = {};
  const list = (name) => data[name] || [];
  const known = list('profiles').length ? new Set(list('profiles').map((p) => (typeof p === 'string' ? p : p.id))) : null;
  const user = (id) => (id == null || !known || known.has(id) ? id ?? null : null); // 선택 참조: 모르는 회원이면 비운다
  const userOk = (id) => !!id && (!known || known.has(id));                          // 필수 참조
  const skip = (table, row, why) => { warnings.push(`${table} ${row.id}: ${why} — 건너뜀`); stats[`${table}_skipped`] = (stats[`${table}_skipped`] || 0) + 1; };
  const count = (table, n) => { stats[table] = n; };
  const out = ['-- approval 이관 (자동 생성)'];

  const cats = list('approval_categories');
  const tpls = list('approval_templates');
  const vers = list('approval_template_versions');
  if (cats.length || tpls.length || vers.length) {
    out.push(`-- 시드(기본 분류/양식) 제거: 원본 데이터가 대신한다.`,
      `DELETE FROM approval_templates WHERE id LIKE '${SEED_ID_PREFIX}%';`, `DELETE FROM approval_categories WHERE id LIKE '${SEED_ID_PREFIX}%';`);
  }

  out.push(...upsert('approval_categories', cats.map((r) => ({
    id: r.id, name: r.name, code: r.code, description: r.description ?? null, sort_order: r.sort_order ?? 0, is_active: boolOr(r.is_active, 1),
    archived_at: toIso(r.archived_at), created_by: user(r.created_by), created_at: toIso(r.created_at), updated_at: toIso(r.updated_at),
  })), ['id', 'name', 'code', 'description', 'sort_order', 'is_active', 'archived_at', 'created_by', 'created_at', 'updated_at'], ['id']));
  count('approval_categories', cats.length);

  out.push(...upsert('approval_templates', tpls.map((r) => ({
    id: r.id, category_id: r.category_id ?? null, name: r.name, code: r.code, description: r.description ?? null, document_prefix: r.document_prefix,
    settings: jsonText(r.settings, '{}'), current_version_id: null, is_active: boolOr(r.is_active, 1), archived_at: toIso(r.archived_at),
    created_by: user(r.created_by), created_at: toIso(r.created_at), updated_at: toIso(r.updated_at),
  })), ['id', 'category_id', 'name', 'code', 'description', 'document_prefix', 'settings', 'current_version_id', 'is_active', 'archived_at', 'created_by', 'created_at', 'updated_at'], ['id']));
  count('approval_templates', tpls.length);

  out.push(...upsert('approval_template_versions', vers.map((r) => ({
    id: r.id, template_id: r.template_id ?? null, version_number: r.version_number, form_schema: jsonText(r.form_schema, '{"fields":[]}'),
    line_schema: jsonText(r.line_schema, '[]'), settings_snapshot: jsonText(r.settings_snapshot, '{}'), status: r.status ?? 'draft',
    published_by: user(r.published_by), published_at: toIso(r.published_at), created_at: toIso(r.created_at),
  })), ['id', 'template_id', 'version_number', 'form_schema', 'line_schema', 'settings_snapshot', 'status', 'published_by', 'published_at', 'created_at'], ['id']));
  count('approval_template_versions', vers.length);
  for (const t of tpls) if (t.current_version_id) out.push(`UPDATE approval_templates SET current_version_id=${sqlValue(t.current_version_id)} WHERE id=${sqlValue(t.id)};`);

  // 문서: 기안자가 모르는 회원이면 문서와 딸린 행을 모두 뺀다.
  const docs = [];
  const docIds = new Set();
  for (const r of list('approval_documents')) {
    if (!userOk(r.drafter_user_id)) { skip('approval_documents', r, `기안자 ${r.drafter_user_id} 가 회원 목록에 없음`); continue; }
    docs.push(r); docIds.add(r.id);
  }
  out.push(...upsert('approval_documents', docs.map((r) => ({
    id: r.id, template_id: r.template_id ?? null, template_version_id: r.template_version_id ?? null, document_number: r.document_number ?? null, title: r.title,
    drafter_user_id: r.drafter_user_id, drafter_department_id: r.drafter_department_id ?? null, current_revision_id: null, current_step_order: r.current_step_order ?? 0,
    status: r.status, submitted_at: toIso(r.submitted_at), completed_at: toIso(r.completed_at), recalled_at: toIso(r.recalled_at), canceled_at: toIso(r.canceled_at),
    archived_at: toIso(r.archived_at), draft_line_schema: jsonText(r.draft_line_schema, '[]'), created_at: toIso(r.created_at), updated_at: toIso(r.updated_at),
  })), ['id', 'template_id', 'template_version_id', 'document_number', 'title', 'drafter_user_id', 'drafter_department_id', 'current_revision_id', 'current_step_order', 'status',
    'submitted_at', 'completed_at', 'recalled_at', 'canceled_at', 'archived_at', 'draft_line_schema', 'created_at', 'updated_at'], ['id']));
  count('approval_documents', docs.length);

  const inDoc = (table, rows, build, cols) => {
    const kept = rows.filter((r) => (docIds.has(r.document_id) ? true : (skip(table, r, '문서가 이관 대상이 아님'), false)));
    out.push(...upsert(table, kept.map(build), cols, ['id']));
    count(table, kept.length);
    return kept;
  };

  const revs = inDoc('approval_document_revisions', list('approval_document_revisions'), (r) => ({
    id: r.id, document_id: r.document_id, revision_number: r.revision_number, title: r.title, body_json: jsonText(r.body_json, null), form_data: jsonText(r.form_data, null),
    drafter_snapshot: jsonText(r.drafter_snapshot, null), change_reason: r.change_reason ?? null, created_by: user(r.created_by), created_at: toIso(r.created_at),
  }), ['id', 'document_id', 'revision_number', 'title', 'body_json', 'form_data', 'drafter_snapshot', 'change_reason', 'created_by', 'created_at']);
  const revIds = new Set(revs.map((r) => r.id));
  for (const d of docs) if (d.current_revision_id && revIds.has(d.current_revision_id)) out.push(`UPDATE approval_documents SET current_revision_id=${sqlValue(d.current_revision_id)} WHERE id=${sqlValue(d.id)};`);

  const lines = inDoc('approval_lines', list('approval_lines'), (r) => ({
    id: r.id, document_id: r.document_id, revision_id: r.revision_id ?? null, step_order: r.step_order, step_kind: r.step_kind, line_mode: r.line_mode,
    required_count: r.required_count ?? 1, is_blocking: boolOr(r.is_blocking, 1), status: r.status ?? 'waiting', activated_at: toIso(r.activated_at),
    completed_at: toIso(r.completed_at), created_at: toIso(r.created_at),
  }), ['id', 'document_id', 'revision_id', 'step_order', 'step_kind', 'line_mode', 'required_count', 'is_blocking', 'status', 'activated_at', 'completed_at', 'created_at']);
  const lineIds = new Set(lines.map((r) => r.id));

  const asg = list('approval_line_assignees').filter((r) => (lineIds.has(r.line_id) ? true : (skip('approval_line_assignees', r, '결재선이 이관 대상이 아님'), false)));
  out.push(...upsert('approval_line_assignees', asg.map((r) => ({
    id: r.id, line_id: r.line_id, assigned_user_id: user(r.assigned_user_id), assignment_source: r.assignment_source ?? 'user_selected', assigned_role_code: r.assigned_role_code ?? null,
    assigned_department_id: r.assigned_department_id ?? null, assignee_snapshot: jsonText(r.assignee_snapshot, null), assignee_order: r.assignee_order ?? 1,
    status: r.status ?? 'waiting', acted_at: toIso(r.acted_at), delegated_from_user_id: user(r.delegated_from_user_id), created_at: toIso(r.created_at),
  })), ['id', 'line_id', 'assigned_user_id', 'assignment_source', 'assigned_role_code', 'assigned_department_id', 'assignee_snapshot', 'assignee_order', 'status', 'acted_at',
    'delegated_from_user_id', 'created_at'], ['id']));
  count('approval_line_assignees', asg.length);
  const asgIds = new Set(asg.map((r) => r.id));

  inDoc('approval_actions', list('approval_actions').filter((r) => userOk(r.actor_user_id) || (skip('approval_actions', r, `수행자 ${r.actor_user_id} 가 회원 목록에 없음`), false)), (r) => ({
    id: r.id, document_id: r.document_id, revision_id: revIds.has(r.revision_id) ? r.revision_id : null, line_id: lineIds.has(r.line_id) ? r.line_id : null,
    assignee_id: asgIds.has(r.assignee_id) ? r.assignee_id : null, actor_user_id: r.actor_user_id, action_type: r.action_type, opinion: r.opinion ?? null,
    actor_snapshot: jsonText(r.actor_snapshot, null), delegation_id: r.delegation_id ?? null, credential_snapshot: jsonText(r.credential_snapshot, null), created_at: toIso(r.created_at),
  }), ['id', 'document_id', 'revision_id', 'line_id', 'assignee_id', 'actor_user_id', 'action_type', 'opinion', 'actor_snapshot', 'delegation_id', 'credential_snapshot', 'created_at']);

  inDoc('approval_references', list('approval_references').filter((r) => userOk(r.user_id) || (skip('approval_references', r, `참조자 ${r.user_id} 가 회원 목록에 없음`), false)), (r) => ({
    id: r.id, document_id: r.document_id, user_id: r.user_id, reference_type: r.reference_type, added_by: user(r.added_by), read_at: toIso(r.read_at), created_at: toIso(r.created_at),
  }), ['id', 'document_id', 'user_id', 'reference_type', 'added_by', 'read_at', 'created_at']);

  inDoc('approval_comments', list('approval_comments').filter((r) => userOk(r.author_user_id) || (skip('approval_comments', r, `작성자 ${r.author_user_id} 가 회원 목록에 없음`), false)), (r) => ({
    id: r.id, document_id: r.document_id, revision_id: revIds.has(r.revision_id) ? r.revision_id : null, author_user_id: r.author_user_id, content: r.content,
    is_internal: boolOr(r.is_internal, 0), author_snapshot: jsonText(r.author_snapshot, null), deleted_at: toIso(r.deleted_at), created_at: toIso(r.created_at), updated_at: toIso(r.updated_at),
  }), ['id', 'document_id', 'revision_id', 'author_user_id', 'content', 'is_internal', 'author_snapshot', 'deleted_at', 'created_at', 'updated_at']);

  const atts = inDoc('approval_attachments', list('approval_attachments').filter((r) => userOk(r.uploaded_by) || (skip('approval_attachments', r, `업로더 ${r.uploaded_by} 가 회원 목록에 없음`), false)), (r) => ({
    id: r.id, document_id: r.document_id, revision_id: revIds.has(r.revision_id) ? r.revision_id : null, storage_path: r.storage_path, original_name: r.original_name,
    mime_type: r.mime_type || 'application/octet-stream', file_size: num(r.file_size) ?? 0, uploaded_by: r.uploaded_by, attachment_type: r.attachment_type ?? 'general',
    created_at: toIso(r.created_at), deleted_at: toIso(r.deleted_at),
  }), ['id', 'document_id', 'revision_id', 'storage_path', 'original_name', 'mime_type', 'file_size', 'uploaded_by', 'attachment_type', 'created_at', 'deleted_at']);

  const dels = list('approval_delegations').filter((r) => (userOk(r.delegator_user_id) && userOk(r.delegate_user_id)) || (skip('approval_delegations', r, '위임자/대결자가 회원 목록에 없음'), false));
  out.push(...upsert('approval_delegations', dels.map((r) => ({
    id: r.id, delegator_user_id: r.delegator_user_id, delegate_user_id: r.delegate_user_id, scope_type: r.scope_type ?? 'all', template_id: r.template_id ?? null,
    department_id: r.department_id ?? null, starts_at: toIso(r.starts_at), ends_at: toIso(r.ends_at), reason: r.reason ?? null, status: r.status ?? 'scheduled',
    created_by: user(r.created_by), created_at: toIso(r.created_at), revoked_at: toIso(r.revoked_at),
  })), ['id', 'delegator_user_id', 'delegate_user_id', 'scope_type', 'template_id', 'department_id', 'starts_at', 'ends_at', 'reason', 'status', 'created_by', 'created_at', 'revoked_at'], ['id']));
  count('approval_delegations', dels.length);

  const rules = list('approval_authority_rules');
  out.push(...upsert('approval_authority_rules', rules.map((r) => ({
    id: r.id, name: r.name, template_id: r.template_id ?? null, department_id: r.department_id ?? null, role_code: r.role_code ?? null, amount_field_key: r.amount_field_key ?? null,
    minimum_amount: num(r.minimum_amount), maximum_amount: num(r.maximum_amount), can_final_approve: boolOr(r.can_final_approve, 0), priority: r.priority ?? 0,
    is_active: boolOr(r.is_active, 1), created_by: user(r.created_by), created_at: toIso(r.created_at), updated_at: toIso(r.updated_at),
  })), ['id', 'name', 'template_id', 'department_id', 'role_code', 'amount_field_key', 'minimum_amount', 'maximum_amount', 'can_final_approve', 'priority', 'is_active', 'created_by', 'created_at', 'updated_at'], ['id']));
  count('approval_authority_rules', rules.length);

  const saved = list('approval_saved_lines').filter((r) => userOk(r.user_id) || (skip('approval_saved_lines', r, `회원 ${r.user_id} 가 목록에 없음`), false));
  out.push(...upsert('approval_saved_lines', saved.map((r) => ({
    id: r.id, user_id: r.user_id, name: r.name, line_schema: jsonText(r.line_schema, '[]'), is_default: boolOr(r.is_default, 0), created_at: toIso(r.created_at), updated_at: toIso(r.updated_at),
  })), ['id', 'user_id', 'name', 'line_schema', 'is_default', 'created_at', 'updated_at'], ['id']));
  count('approval_saved_lines', saved.length);

  const creds = list('approval_credentials').filter((r) => userOk(r.user_id) || (skip('approval_credentials', r, `소유자 ${r.user_id} 가 회원 목록에 없음`), false));
  out.push(...upsert('approval_credentials', creds.map((r) => ({
    id: r.id, user_id: r.user_id, credential_type: r.credential_type, label: r.label, storage_path: r.storage_path, mime_type: r.mime_type, file_size: num(r.file_size),
    is_default: boolOr(r.is_default, 0), archived_at: toIso(r.archived_at), created_at: toIso(r.created_at), updated_at: toIso(r.updated_at),
  })), ['id', 'user_id', 'credential_type', 'label', 'storage_path', 'mime_type', 'file_size', 'is_default', 'archived_at', 'created_at', 'updated_at'], ['id']));
  count('approval_credentials', creds.length);

  // 번호 시퀀스: (양식, 연도) 마다 월 0 한 줄. 원본 값과 발급된 문서 번호 최대값 중 큰 쪽.
  const prefixOf = new Map(tpls.map((t) => [t.id, t.document_prefix]));
  const seq = new Map();
  const bump = (templateId, year, n) => { const k = `${templateId}|${year}`; seq.set(k, Math.max(seq.get(k) ?? 0, n)); };
  for (const s of list('approval_number_sequences')) bump(s.template_id, s.sequence_year, s.last_number ?? 0);
  for (const d of docs) {
    const m = DOC_NUMBER.exec(d.document_number ?? '');
    if (m && d.template_id && prefixOf.get(d.template_id) === m[1]) bump(d.template_id, Number(m[2]), Number(m[3]));
  }
  const seqRows = [...seq].map(([k, last]) => { const [template_id, year] = k.split('|'); return { id: `seq-${template_id}-${year}`, template_id, sequence_year: Number(year), sequence_month: 0, last_number: last, updated_at: new Date().toISOString() }; });
  out.push(...upsert('approval_number_sequences', seqRows, ['id', 'template_id', 'sequence_year', 'sequence_month', 'last_number', 'updated_at'], ['template_id', 'sequence_year', 'sequence_month']));
  count('approval_number_sequences', seqRows.length);

  const notes = list('groupware_notifications').filter((r) => userOk(r.user_id) || (skip('groupware_notifications', r, `수신자 ${r.user_id} 가 회원 목록에 없음`), false));
  out.push(...upsert('groupware_notifications', notes.map((r) => ({
    id: r.id, user_id: r.user_id, notification_type: r.notification_type, title: r.title, message: r.message ?? '',
    route: r.route == null ? null : String(r.route).replace(/^\/groupware(\/|$)/, '/'), related_entity_type: r.related_entity_type ?? null, related_entity_id: r.related_entity_id ?? null,
    read_at: toIso(r.read_at), created_at: toIso(r.created_at),
  })), ['id', 'user_id', 'notification_type', 'title', 'message', 'route', 'related_entity_type', 'related_entity_id', 'read_at', 'created_at'], ['id']));
  count('groupware_notifications', notes.length);

  // R2: 삭제 처리가 끝나지 않은 첨부 + 모든 서명/도장(이력의 서명 이미지가 계속 참조한다).
  const files = [
    ...atts.filter((r) => !r.deleted_at && r.storage_path).map((r) => ({ kind: 'attachments', key: `approval/attachments/${r.storage_path}`, path: r.storage_path, contentType: r.mime_type || 'application/octet-stream', size: num(r.file_size) })),
    ...creds.filter((r) => r.storage_path).map((r) => ({ kind: 'credentials', key: `approval/credentials/${r.storage_path}`, path: r.storage_path, contentType: r.mime_type, size: num(r.file_size) })),
  ];
  return { sql: `${out.join('\n')}\n`, files, stats, warnings };
}

// ---- 입력 ----
function fileSource(dir) {
  return {
    table: async (name) => {
      const file = path.join(dir, `${name}.json`);
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    },
    file: async (kind, storagePath) => fs.readFileSync(path.join(dir, 'files', kind, storagePath)),
  };
}

function liveSource(url, key) {
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const get = async (u) => {
    const res = await fetch(u, { headers });
    if (!res.ok) throw new Error(`${res.status} ${u.split('?')[0]}: ${(await res.text()).slice(0, 200)}`);
    return res;
  };
  return {
    async table(name) {
      const all = [];
      const select = name === 'profiles' ? 'id' : '*';
      for (let offset = 0; ; offset += PAGE) {
        const rows = await (await get(`${url}/rest/v1/${name}?select=${select}&order=${TABLES[name]}&limit=${PAGE}&offset=${offset}`)).json();
        all.push(...rows);
        if (rows.length < PAGE) return all;
      }
    },
    async file(kind, storagePath) {
      return Buffer.from(await (await get(`${url}/storage/v1/object/${BUCKETS[kind]}/${storagePath.split('/').map(encodeURIComponent).join('/')}`)).arrayBuffer());
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const outDir = opt('out') || '.wrangler/migrate-out';
  const fromDir = opt('from-dir');
  const download = args.includes('--download-files');
  if (!fromDir && !(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)) {
    console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 환경변수를 설정하거나 --from-dir 로 샘플 JSON 폴더를 지정하세요.');
    process.exit(1);
  }
  const source = fromDir ? fileSource(fromDir) : liveSource(process.env.SUPABASE_URL.replace(/\/$/, ''), process.env.SUPABASE_SERVICE_ROLE_KEY);
  const data = {};
  for (const name of Object.keys(TABLES)) data[name] = await source.table(name);

  const { sql, files, stats, warnings } = buildApprovalSql(data);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'approval.sql'), sql);

  const manifest = [];
  const cmds = [];
  for (const item of files) {
    const file = path.join(outDir, 'r2', ...item.key.split('/'));
    let size = item.size;
    if (download || fromDir) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        const bytes = await source.file(item.kind, item.path);
        fs.writeFileSync(file, bytes); size = bytes.length;
      } catch (e) { warnings.push(`파일 ${item.key} 을(를) 가져오지 못했습니다: ${e.message}`); continue; }
      cmds.push(`npx wrangler r2 object put ${R2_BUCKET}/${item.key} --file "${file}" --content-type "${item.contentType}" --remote`);
    }
    manifest.push({ key: item.key, bucket: BUCKETS[item.kind], file: download || fromDir ? file : null, contentType: item.contentType, size });
  }
  fs.writeFileSync(path.join(outDir, 'approval.r2.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(outDir, 'approval.r2.cmds.txt'), cmds.join('\n') + (cmds.length ? '\n' : ''));

  console.log(Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(', '));
  console.log(`파일 ${manifest.length}개`);
  warnings.forEach((w) => console.warn('경고:', w));
  console.log(`→ ${path.join(outDir, 'approval.sql')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch((e) => { console.error(e); process.exit(1); });
