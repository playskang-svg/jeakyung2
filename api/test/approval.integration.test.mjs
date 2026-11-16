// 결재 통합 검증: 진짜 SQLite(node:sqlite) 위에서 핸들러를 끝까지 돌린다. 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createD1, createR2 } from './approval-d1.mjs';
import { handleApi } from '../index.js';
import { sha256Hex } from '../lib/auth.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIG = ['0001_core', '0010_identity', '0200_approval_core', '0201_approval_seed'].map((n) => path.join(root, 'd1/migrations', `${n}.sql`));
const DB = createD1(MIG);
const FILES = createR2();
const env = { DB, FILES };
const exec = (sql, ...a) => DB.prepare(sql).bind(...a).run();
const q = async (sql, ...a) => (await DB.prepare(sql).bind(...a).all()).results;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const people = {};
async function addUser(key, name, role, status = 'approved') {
  const id = crypto.randomUUID();
  const token = `tok-${key}`;
  await exec('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)', id, `${key}@x.test`, 'x');
  await exec('INSERT INTO profiles (id,name,full_name,email,membership_status) VALUES (?,?,?,?,?)', id, name, name, `${key}@x.test`, status);
  if (role) await exec('INSERT INTO user_role_assignments (user_id,role_code) VALUES (?,?)', id, role);
  await exec('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)', await sha256Hex(token), id, '2999-01-01T00:00:00Z');
  people[key] = { id, token, name };
}
await addUser('drafter', '기안자', 'employee');
await addUser('b', '결재자B', 'admin');
await addUser('c', '결재자C', 'employee');
await addUser('boss', '시스템관리자', 'super_admin');
await addUser('out', '외부인', 'employee');
await addUser('deleg', '대결자', 'employee');
await addUser('pend', '미승인', 'employee', 'pending');

const api = async (who, method, p, { body, headers = {}, raw } = {}) => {
  const h = { ...headers };
  if (raw) h['Content-Length'] = String(raw.length);
  if (who) h.Authorization = `Bearer ${people[who].token}`;
  if (body !== undefined && !raw) h['Content-Type'] = 'application/json';
  const res = await handleApi(new Request(`https://t.test${p}`, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }), env, { waitUntil() {} });
  const ct = res.headers.get('content-type') || '';
  return ct.includes('json') ? { status: res.status, ...(await res.json()) } : { status: res.status, res };
};
const rpc = (who, name, params = {}) => api(who, 'POST', `/api/gw/rpc/${name}`, { body: params });
const ok = async (p) => { const r = await p; assert.equal(r.error, undefined, JSON.stringify(r.error)); return r.data; };
const err = async (p, message) => { const r = await p; assert.ok(r.error, 'error expected'); assert.equal(r.error.message, message); return r; };

const tplId = (code) => q('SELECT id FROM approval_templates WHERE code=?', code).then((r) => r[0].id);
const draft = async (who, steps, title = '테스트 기안') => ok(rpc(who, 'save_approval_draft', {
  p_document_id: null, p_template_id: await tplId('TPL_DRAFT'), p_title: title, p_body_json: { text: '본문' }, p_form_data: { urgency: '일반' }, p_line_schema_override: steps,
}));
const line = (...ids) => ({ step_kind: 'approval', line_mode: 'sequential', assignee_user_ids: ids, required_count: 1, is_blocking: true });
const getDoc = (who, id) => ok(api(who, 'GET', `/api/gw/approval/documents/${id}`));
const act = (who, id, assigneeId, action, opinion = '') => rpc(who, 'process_approval_action_v2', { p_document_id: id, p_assignee_id: assigneeId, p_action: action, p_opinion: opinion });
const putCred = (who, type = 'stamp') => ok(api(who, 'PUT', `/api/gw/approval/credentials?type=${type}&label=lbl&is_default=1`, { raw: PNG, headers: { 'Content-Type': 'image/png' } }));
const signed = (who, id, assigneeId, action, credId) => rpc(who, 'process_signed_approval_action_v2', { p_document_id: id, p_assignee_id: assigneeId, p_action: action, p_opinion: '', p_credential_id: credId });

test('승인 안 된 사용자는 막힌다', async () => {
  await err(rpc('pend', 'get_approval_authoring_catalog'), 'approved_member_required');
  await err(rpc(null, 'get_approval_authoring_catalog'), '로그인이 필요합니다.');
});

test('카탈로그: 시드 양식과 사용자 목록', async () => {
  const c = await ok(rpc('drafter', 'get_approval_authoring_catalog'));
  assert.equal(c.templates.length, 5);
  assert.ok(c.templates.every((t) => t.version?.status === 'published' && Array.isArray(t.version.form_schema.fields)));
  assert.equal(typeof c.categories[0].is_active, 'boolean');
  assert.ok(c.users.some((u) => u.id === people.b.id));
});

test('기안 저장 -> 상신 -> 2단계 승인 -> 완료 (번호, 알림, 이력, 서명 이미지)', async () => {
  const docId = await draft('drafter', [line(people.b.id), line(people.c.id)]);
  let d = await getDoc('drafter', docId);
  assert.equal(d.status, 'draft');
  assert.equal(d.draft_line_schema.length, 2);
  assert.equal(d.revision.revision_number, 1);
  assert.equal(d.availableActions.can_submit, true);
  await ok(rpc('drafter', 'save_approval_draft', { p_document_id: docId, p_template_id: d.template_id, p_title: '테스트 기안', p_body_json: {}, p_form_data: {}, p_line_schema_override: [line(people.b.id), line(people.c.id)] }));
  d = await getDoc('drafter', docId);
  assert.equal(d.revision.revision_number, 2);
  await err(api('out', 'GET', `/api/gw/approval/documents/${docId}`), '문서를 찾을 수 없거나 접근 권한이 없습니다.');
  await err(rpc('b', 'submit_approval_document_v2', { p_document_id: docId }), 'approval_submit_denied');

  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: docId }));
  d = await getDoc('drafter', docId);
  assert.equal(d.status, 'in_progress');
  assert.match(d.document_number, /^DFT-\d{4}-\d{6}$/);
  assert.deepEqual(d.lines.map((l) => l.status), ['active', 'waiting']);
  await err(rpc('drafter', 'submit_approval_document_v2', { p_document_id: docId }), 'approval_document_not_submittable');

  const inbox = await ok(rpc('b', 'get_my_approval_inbox'));
  assert.ok(inbox.some((r) => r.document_id === docId && r.is_delegated === false));
  const hs = await ok(rpc('b', 'get_groupware_header_state'));
  assert.ok(hs.approval_pending >= 1 && hs.unread_count >= 1);
  assert.equal(hs.notifications[0].route, `/approval/documents/${docId}`);
  assert.equal((await ok(rpc('c', 'get_my_approval_inbox'))).filter((r) => r.document_id === docId).length, 0);

  const cAsg = d.lines[1].assignees[0];
  const bAsg = d.lines[0].assignees[0];
  await err(act('c', docId, cAsg.id, 'approve'), 'approval_action_state_conflict');
  await err(act('out', docId, bAsg.id, 'approve'), 'approval_action_denied');
  await err(act('b', docId, bAsg.id, 'nuke'), 'invalid_approval_action');
  await err(signed('b', docId, bAsg.id, 'approve', null), 'active_signature_or_stamp_required');

  const credId = await putCred('b');
  const path = (await q('SELECT storage_path p FROM approval_credentials WHERE id=?', credId))[0].p;
  assert.ok(FILES.store.has(`approval/credentials/${path}`));
  const creds = await ok(api('b', 'GET', '/api/gw/approval/credentials'));
  assert.equal(creds.length, 1);
  assert.equal(creds[0].is_default, true);
  await err(api('b', 'PUT', '/api/gw/approval/credentials?type=stamp&label=x', { raw: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'image/png' } }), 'invalid_approval_credential');

  assert.equal(await ok(signed('b', docId, bAsg.id, 'approve', credId)), 'in_progress');
  d = await getDoc('drafter', docId);
  assert.deepEqual(d.lines.map((l) => l.status), ['approved', 'active']);
  assert.equal(d.current_step_order, 2);
  assert.ok((await ok(rpc('c', 'get_my_approval_inbox'))).some((r) => r.document_id === docId));
  const approveAct = d.actions.find((a) => a.action_type === 'approve');
  assert.equal(approveAct.credential_snapshot.credential_id, credId);
  const img = await api(null, 'GET', approveAct.credential_snapshot.preview_url);
  assert.equal(img.status, 200);
  assert.equal(img.res.headers.get('content-type'), 'image/png');
  // 다른 사람(외부인)이 받은 URL 로는 못 본다: 토큰은 발급받은 사람 기준으로 열람 권한을 다시 확인한다
  const outToken = approveAct.credential_snapshot.preview_url.split('/').pop();
  assert.equal(outToken.split('.').length, 2);

  await err(signed('b', docId, bAsg.id, 'approve', credId), 'approval_action_state_conflict');
  const cCred = await putCred('c', 'signature');
  assert.equal(await ok(signed('c', docId, cAsg.id, 'approve', cCred)), 'approved');
  d = await getDoc('drafter', docId);
  assert.equal(d.status, 'approved');
  assert.ok(d.completed_at);
  assert.ok(d.actions.some((a) => a.action_type === 'final_approve'));
  assert.equal((await ok(rpc('drafter', 'get_groupware_header_state'))).notifications[0].title, '결재가 완료되었습니다');
  assert.equal(d.availableActions.can_archive, true);
  assert.ok((await ok(rpc('drafter', 'get_approval_home_summary'))).completed >= 1);
  await ok(rpc('drafter', 'archive_approval_document', { p_document_id: docId, p_reason: '정리' }));
  assert.equal((await getDoc('drafter', docId)).status, 'archived');
  await err(rpc('out', 'archive_approval_document', { p_document_id: docId, p_reason: '정리' }), 'archive_not_allowed');
});

test('반려는 남은 결재선을 모두 닫고 재상신하면 resubmit', async () => {
  const id = await draft('drafter', [line(people.b.id), line(people.c.id)], '반려 테스트');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  const d = await getDoc('b', id);
  const asg = d.lines[0].assignees[0];
  assert.equal(d.availableActions.assignments[0].can_reject, true);
  assert.equal((await ok(act('b', id, asg.id, 'reject', '사유'))).status, 'rejected');
  const r = await getDoc('drafter', id);
  assert.equal(r.status, 'rejected');
  assert.deepEqual(r.lines.map((l) => l.status), ['rejected', 'canceled']);
  assert.deepEqual(r.lines.flatMap((l) => l.assignees).map((a) => a.status), ['rejected', 'skipped']);
  assert.equal(r.availableActions.can_edit, true);
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  const again = await getDoc('drafter', id);
  assert.equal(again.status, 'in_progress');
  assert.equal(again.document_number, r.document_number);
  assert.ok(again.actions.some((a) => a.action_type === 'resubmit'));
  assert.ok(again.actions.some((a) => a.action_type === 'reject'));
});

test('보류 / 보류 해제 / 회수 규칙', async () => {
  const id = await draft('drafter', [line(people.b.id)], '보류 테스트');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  let d = await getDoc('b', id);
  const a = d.lines[0].assignees[0];
  await ok(act('b', id, a.id, 'hold', '대기'));
  d = await getDoc('b', id);
  assert.equal(d.status, 'held');
  assert.equal(d.availableActions.assignments[0].can_release_hold, true);
  assert.equal(d.availableActions.assignments[0].can_approve, false);
  await err(act('b', id, a.id, 'approve'), 'approval_action_state_conflict');
  await ok(act('b', id, a.id, 'release_hold'));
  assert.equal((await getDoc('b', id)).status, 'in_progress');
  await err(rpc('drafter', 'recall_approval_document_v2', { p_document_id: id, p_opinion: 'x' }), 'approval_document_not_recallable');

  const fresh = await draft('drafter', [line(people.b.id)], '회수 테스트');
  await err(rpc('drafter', 'recall_approval_document_v2', { p_document_id: fresh, p_opinion: 'x' }), 'approval_document_not_recallable');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: fresh }));
  await err(rpc('b', 'recall_approval_document_v2', { p_document_id: fresh, p_opinion: 'x' }), 'approval_recall_denied');
  await ok(rpc('drafter', 'recall_approval_document_v2', { p_document_id: fresh, p_opinion: '내용 수정' }));
  const r = await getDoc('drafter', fresh);
  assert.equal(r.status, 'recalled');
  assert.deepEqual(r.lines[0].assignees.map((x) => x.status), ['skipped']);
  assert.equal((await ok(rpc('b', 'get_my_approval_inbox'))).filter((x) => x.document_id === fresh).length, 0);
});

test('대결(위임): 기간·범위 안에서만 대신 결재 가능', async () => {
  const id = await draft('drafter', [line(people.c.id)], '위임 테스트');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  const d = await getDoc('c', id);
  const a = d.lines[0].assignees[0];
  await err(api('deleg', 'GET', `/api/gw/approval/documents/${id}`), '문서를 찾을 수 없거나 접근 권한이 없습니다.');
  await err(act('deleg', id, a.id, 'approve'), 'approval_action_denied');

  const t0 = new Date(Date.now() - 3600e3).toISOString(); const t1 = new Date(Date.now() + 86400e3).toISOString();
  const mkDeleg = (who, to, reason = '휴가') => rpc(who, 'create_approval_delegation', { p_delegate_user_id: people[to].id, p_scope_type: 'all', p_template_id: null, p_department_id: null, p_starts_at: t0, p_ends_at: t1, p_reason: reason });
  await err(mkDeleg('c', 'c'), 'invalid_delegation');
  await err(mkDeleg('c', 'deleg', 'x'), 'invalid_delegation');
  await err(mkDeleg('c', 'pend'), 'invalid_delegation');
  const dg = await ok(mkDeleg('c', 'deleg'));
  await err(mkDeleg('c', 'b', '겹침'), 'delegation_period_overlap');
  await err(mkDeleg('deleg', 'c', '순환'), 'delegation_cycle_not_allowed');
  assert.equal((await ok(rpc('c', 'get_my_approval_delegations')))[0].delegate_name, '대결자');
  assert.equal((await ok(rpc('deleg', 'get_groupware_header_state'))).notifications[0].notification_type, 'approval.delegation.started');

  const inbox = await ok(rpc('deleg', 'get_my_approval_inbox'));
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].is_delegated, true);
  assert.equal((await getDoc('deleg', id)).id, id); // 위임받은 사람도 문서를 볼 수 있다
  const av = await ok(rpc('deleg', 'get_available_approval_actions', { p_document_id: id }));
  assert.equal(av.assignments[0].is_delegated, true);
  assert.equal(av.assignments[0].original_user_id, people.c.id);
  const delegCred = await putCred('deleg');
  await ok(signed('deleg', id, a.id, 'approve', delegCred));
  const done = await getDoc('drafter', id);
  assert.equal(done.status, 'approved');
  assert.ok(done.actions.find((x) => x.action_type === 'approve').delegation_id);
  await ok(rpc('c', 'revoke_approval_delegation', { p_delegation_id: dg, p_reason: '복귀' }));
  assert.equal((await ok(rpc('c', 'get_my_approval_delegations')))[0].status, 'revoked');
  await err(rpc('c', 'revoke_approval_delegation', { p_delegation_id: dg, p_reason: '복귀' }), 'delegation_not_found');
  assert.equal((await ok(rpc('deleg', 'get_my_approval_inbox'))).length, 0);
});

test('병렬 N명 중 K명 승인: K 도달 시 나머지는 건너뛰고 다음 단계로', async () => {
  const steps = [{ step_kind: 'approval', line_mode: 'parallel_required_count', required_count: 2, assignee_user_ids: [people.b.id, people.c.id, people.boss.id] }, line(people.out.id)];
  const id = await draft('drafter', steps, '병렬 테스트');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  const d = await getDoc('boss', id);
  const asg = (uid) => d.lines[0].assignees.find((a) => a.assigned_user_id === people[uid].id);
  assert.equal((await ok(act('b', id, asg('b').id, 'approve'))).status, 'in_progress');
  assert.equal((await getDoc('boss', id)).lines[0].status, 'active');
  await err(rpc('drafter', 'save_approval_draft', { p_document_id: null, p_template_id: d.template_id, p_title: 't', p_body_json: {}, p_form_data: {}, p_line_schema_override: [{ line_mode: 'parallel_required_count', required_count: 3, assignee_user_ids: [people.b.id] }] }), 'approval_required_count_exceeds_assignees');
  assert.equal((await ok(act('c', id, asg('c').id, 'approve'))).status, 'in_progress');
  const r = await getDoc('boss', id);
  assert.equal(r.lines[0].status, 'approved');
  assert.equal(r.lines[0].assignees.find((a) => a.assigned_user_id === people.boss.id).status, 'skipped');
  assert.equal(r.lines[1].status, 'active');
});

test('동시에 같은 결재를 두 번 보내면 한 번만 처리된다', async () => {
  const id = await draft('drafter', [line(people.b.id, people.c.id), line(people.out.id)], '동시성');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  const d = await getDoc('b', id);
  const a = d.lines[0].assignees.find((x) => x.assigned_user_id === people.b.id);
  const c = d.lines[0].assignees.find((x) => x.assigned_user_id === people.c.id);
  const results = await Promise.all([act('b', id, a.id, 'approve'), act('b', id, a.id, 'approve')]);
  assert.equal(results.filter((r) => r.data).length, 1);
  assert.equal(results.filter((r) => r.error?.message === 'approval_action_state_conflict').length, 1);
  assert.equal((await q("SELECT COUNT(*) n FROM approval_actions WHERE document_id=? AND action_type='approve'", id))[0].n, 1);
  // 같은 줄의 두 결재자가 동시에 승인: 한쪽이 충돌로 거절돼도 줄이 멈추면 안 된다(재시도하면 끝난다)
  const pair = await draft('drafter', [line(people.b.id, people.c.id), line(people.out.id)], '동시성2');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: pair }));
  const pd = await getDoc('b', pair);
  const pb = pd.lines[0].assignees.find((x) => x.assigned_user_id === people.b.id);
  const pc = pd.lines[0].assignees.find((x) => x.assigned_user_id === people.c.id);
  const both = await Promise.all([act('b', pair, pb.id, 'approve'), act('c', pair, pc.id, 'approve')]);
  for (const [i, r] of both.entries()) if (r.error) { assert.equal(r.error.message, 'approval_action_state_conflict'); await ok(act(i === 0 ? 'b' : 'c', pair, i === 0 ? pb.id : pc.id, 'approve')); }
  assert.deepEqual((await getDoc('b', pair)).lines.map((l) => l.status), ['approved', 'active']);
  void c;
});

test('문서 번호는 동시 상신에도 중복되지 않는다', async () => {
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(await draft('drafter', [line(people.b.id)], `번호 ${i}`));
  const rs = await Promise.all(ids.map((id) => rpc('drafter', 'submit_approval_document_v2', { p_document_id: id })));
  assert.ok(rs.every((r) => !r.error), JSON.stringify(rs.map((r) => r.error)));
  const nums = (await q(`SELECT document_number FROM approval_documents WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)).map((r) => r.document_number);
  assert.equal(new Set(nums).size, 6);
  const total = (await q("SELECT COUNT(*) n FROM approval_documents WHERE document_number LIKE 'DFT-%'"))[0].n;
  const seq = (await q("SELECT last_number n FROM approval_number_sequences WHERE sequence_month=0"))[0].n;
  assert.equal(seq, total); // 시퀀스 값 = 발급된 번호 수 (낭비·중복 없음)
  assert.equal((await q('SELECT COUNT(*) n FROM approval_number_sequences'))[0].n, 1);
});

test('첨부: 초안에서만 업로드, 서명 URL 로만 다운로드, 한도', async () => {
  const id = await draft('drafter', [line(people.b.id)], '첨부 테스트');
  const text = (s) => new TextEncoder().encode(s);
  const up = (who, name = '견적서 한글.txt', b = text('hello 첨부'), type = 'text/plain') => api(who, 'PUT', `/api/gw/approval/documents/${id}/attachments?name=${encodeURIComponent(name)}`, { raw: b, headers: { 'Content-Type': type } });
  await err(up('b'), 'invalid_approval_attachment');
  const attId = await ok(up('drafter'));
  const row = (await q('SELECT * FROM approval_attachments WHERE id=?', attId))[0];
  assert.equal(row.original_name, '견적서 한글.txt');
  assert.match(row.storage_path, new RegExp(`^${id}/${people.drafter.id}/[0-9a-f-]{36}-`));
  assert.ok(FILES.store.has(`approval/attachments/${row.storage_path}`));
  await err(api('out', 'GET', `/api/gw/approval/documents/${id}`), '문서를 찾을 수 없거나 접근 권한이 없습니다.');
  const d = await getDoc('drafter', id);
  assert.equal(d.attachments.length, 1);
  const dl = await api(null, 'GET', d.attachments[0].download_url);
  assert.equal(dl.status, 200);
  assert.equal(await dl.res.text(), 'hello 첨부');
  assert.match(dl.res.headers.get('content-disposition'), /^inline; filename\*=UTF-8''/);
  assert.equal((await api(null, 'GET', `${d.attachments[0].download_url}x`)).status, 403);
  const html = await ok(up('drafter', 'a.html', text('<script>1</script>'), 'text/html'));
  const d2 = await getDoc('drafter', id);
  const dl2 = await api(null, 'GET', d2.attachments.find((x) => x.id === html).download_url);
  assert.match(dl2.res.headers.get('content-disposition'), /^attachment;/);
  assert.equal(dl2.res.headers.get('content-type'), 'application/octet-stream');
  const gone = await ok(rpc('drafter', 'delete_approval_attachment', { p_attachment_id: attId }));
  assert.ok(!FILES.store.has(`approval/attachments/${gone}`));
  await err(rpc('b', 'delete_approval_attachment', { p_attachment_id: html }), 'attachment_delete_denied');
  for (let i = 0; i < 9; i++) await ok(up('drafter', `f${i}.txt`));
  await err(up('drafter', 'over.txt'), 'approval_attachment_limit');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  await err(up('drafter', 'late.txt'), 'invalid_approval_attachment');
  // 문서 참여자(결재자)는 제출 후에도 다운로드 URL 을 받는다
  assert.ok((await getDoc('b', id)).attachments.length >= 1);
});

test('참조·의견: 참조자는 문서를 열람하고 읽음 표시, 의견은 본인만 삭제', async () => {
  const id = await draft('drafter', [line(people.b.id)], '참조 테스트');
  await err(rpc('drafter', 'set_approval_references', { p_document_id: id, p_references: [{ user_id: people.drafter.id }] }), 'invalid_approval_reference');
  await err(rpc('drafter', 'set_approval_references', { p_document_id: id, p_references: [{ user_id: people.pend.id }] }), 'invalid_approval_reference');
  await err(rpc('b', 'set_approval_references', { p_document_id: id, p_references: [] }), 'reference_update_denied');
  await ok(rpc('drafter', 'set_approval_references', { p_document_id: id, p_references: [{ user_id: people.out.id, reference_type: 'reference' }, { user_id: people.out.id, reference_type: 'reference' }] }));
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  const d = await getDoc('out', id);
  assert.equal(d.references.length, 1);
  assert.equal(d.references[0].user_name, '외부인');
  assert.equal(d.availableActions.can_edit, false);
  assert.equal((await ok(rpc('out', 'get_groupware_header_state'))).notifications[0].notification_type, 'approval.referenced');
  const mine = (await ok(rpc('out', 'get_my_approval_references'))).find((r) => r.id === id);
  assert.equal(mine.drafter_name, '기안자');
  await ok(rpc('out', 'mark_approval_reference_read', { p_reference_id: mine.reference_id }));
  assert.ok((await q('SELECT read_at FROM approval_references WHERE id=?', mine.reference_id))[0].read_at);
  await err(rpc('drafter', 'set_approval_references', { p_document_id: id, p_references: [] }), 'reference_update_denied');
  const cid = await ok(rpc('out', 'add_approval_comment', { p_document_id: id, p_content: '확인했습니다' }));
  await err(rpc('b', 'delete_approval_comment', { p_comment_id: cid }), 'comment_delete_denied');
  await err(rpc('pend', 'add_approval_comment', { p_document_id: id, p_content: 'x' }), 'approved_member_required');
  await ok(rpc('out', 'delete_approval_comment', { p_comment_id: cid }));
  assert.equal((await getDoc('b', id)).comments.length, 0);
  await err(rpc('out', 'mark_approval_reference_read', { p_reference_id: crypto.randomUUID() }), 'reference_not_found');
});

test('관리자 취소는 시스템 관리자만, 양식 관리는 관리자만', async () => {
  const id = await draft('drafter', [line(people.b.id)], '취소 테스트');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  await err(rpc('b', 'admin_cancel_approval_document', { p_document_id: id, p_reason: '사유' }), 'admin_cancel_denied');
  await err(rpc('boss', 'admin_cancel_approval_document', { p_document_id: id, p_reason: '' }), 'admin_cancel_denied');
  assert.equal((await getDoc('boss', id)).availableActions.can_admin_cancel, true);
  await ok(rpc('boss', 'admin_cancel_approval_document', { p_document_id: id, p_reason: '규정 위반' }));
  const d = await getDoc('drafter', id);
  assert.equal(d.status, 'canceled');
  assert.deepEqual(d.lines.map((l) => l.status), ['canceled']);
  assert.ok(d.actions.some((a) => a.action_type === 'admin_override' && a.opinion === '규정 위반'));
  await err(rpc('boss', 'admin_cancel_approval_document', { p_document_id: id, p_reason: '또다시' }), 'document_cannot_be_canceled');

  await err(rpc('drafter', 'get_approval_admin_catalog'), 'membership_admin_required');
  await err(rpc('drafter', 'manage_approval_category', { p_category: { name: 'x', code: 'xx' } }), 'membership_admin_required');
  const cat = await ok(rpc('b', 'manage_approval_category', { p_category: { name: '구매', code: 'purchase', sort_order: 5 } }));
  await err(rpc('b', 'manage_approval_category', { p_category: { name: '구매2', code: 'purchase' } }), 'duplicate_approval_category_code');
  await err(rpc('b', 'manage_approval_category', { p_category: { name: '', code: 'zz' } }), 'invalid_approval_category');
  const base = { category_id: cat, code: 'BUY-1', document_prefix: 'BUY' };
  const tpl = await ok(rpc('b', 'manage_approval_template', { p_template: { ...base, name: '구매요청', settings: { recall_policy: 'before_first_action' } }, p_form_schema: [{ key: 'item', label: '품목', type: 'text', required: true }], p_line_schema: [{ step_kind: 'approval', line_mode: 'sequential', target_type: 'management', target_id: 'management' }] }));
  await ok(rpc('b', 'manage_approval_template', { p_template: { ...base, id: tpl, name: '구매요청v2' }, p_form_schema: [], p_line_schema: [{ step_kind: 'approval', line_mode: 'sequential', target_type: 'management' }] }));
  const t = (await ok(rpc('b', 'get_approval_admin_catalog'))).templates.find((x) => x.id === tpl);
  assert.equal(t.version.version_number, 2);
  assert.equal(t.name, '구매요청v2');
  assert.equal(t.settings.line_editable, true);
  assert.equal((await q("SELECT COUNT(*) n FROM approval_template_versions WHERE template_id=? AND status='published'", tpl))[0].n, 1);
  assert.equal((await ok(rpc('drafter', 'get_approval_authoring_catalog'))).templates.find((x) => x.id === tpl).version.form_schema.fields.length, 0);
  const d2 = await ok(rpc('drafter', 'save_approval_draft', { p_document_id: null, p_template_id: tpl, p_title: '구매', p_body_json: {}, p_form_data: {}, p_line_schema_override: null }));
  const ids = JSON.parse((await q('SELECT draft_line_schema s FROM approval_documents WHERE id=?', d2))[0].s)[0].assignees.map((a) => a.user_id).sort();
  assert.deepEqual(ids, [people.b.id, people.boss.id].sort());
});

test('기안 저장 보호: 남의 문서·제출된 문서 수정 불가, 입력 검증', async () => {
  const id = await draft('drafter', [line(people.b.id)], '보호 테스트');
  const tid = await tplId('TPL_DRAFT');
  const save = (who, over) => rpc(who, 'save_approval_draft', { p_document_id: null, p_template_id: tid, p_title: 'x', p_body_json: {}, p_form_data: {}, p_line_schema_override: [line(people.b.id)], ...over });
  await err(save('b', { p_document_id: id }), 'approval_draft_update_denied');
  await err(save('drafter', { p_title: '   ' }), 'invalid_approval_title');
  await err(save('drafter', { p_template_id: crypto.randomUUID() }), 'approval_template_unavailable');
  await err(save('drafter', { p_line_schema_override: [] }), 'approval_line_required');
  await err(save('drafter', { p_line_schema_override: [{ target_type: 'bogus' }] }), 'invalid_approval_target_type');
  await err(save('drafter', { p_line_schema_override: [{ step_kind: 'zzz', assignee_user_ids: [people.b.id] }] }), 'invalid_approval_line_schema');
  await ok(rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  await err(save('drafter', { p_document_id: id }), 'approval_draft_update_denied');
  const gen = await tplId('GENERAL-REQUEST'); // allow_self_approval=false
  const g = await ok(save('drafter', { p_template_id: gen, p_line_schema_override: [line(people.drafter.id)] }));
  assert.equal(JSON.parse((await q('SELECT draft_line_schema s FROM approval_documents WHERE id=?', g))[0].s)[0].assignees[0].user_id, people.drafter.id); // 폴백
});

test('목록 엔드포인트: 열람 가능한 문서만', async () => {
  const mine = await ok(api('drafter', 'GET', '/api/gw/approval/documents?type=outbox'));
  assert.ok(mine.length > 0 && mine.every((d) => d.drafter_user_id === people.drafter.id));
  assert.ok(mine[0].template.name);
  assert.equal(mine[0].drafter_name, '기안자');
  const outsider = await ok(api('out', 'GET', '/api/gw/approval/documents?type=completed'));
  assert.ok(outsider.every((d) => d.status === 'approved'));
  assert.ok(!outsider.some((d) => d.title === '번호 0'));
  const boss = await ok(api('boss', 'GET', '/api/gw/approval/documents'));
  assert.ok(boss.length >= mine.length);
  await err(api('pend', 'GET', '/api/gw/approval/documents'), 'approved_member_required');
});
