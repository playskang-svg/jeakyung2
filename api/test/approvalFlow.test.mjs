// api/lib/approvalFlow.js 순수 규칙 단위 검증. 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../lib/approvalFlow.js';

const throwsMsg = (fn, message) => assert.throws(fn, (e) => e.message === message);
const doc = (o = {}) => ({ id: 'd1', status: 'in_progress', drafter_user_id: 'u-drafter', template_id: 't1', drafter_department_id: 'dep1', current_revision_id: 'r1', ...o });
const asg = (id, status, user = id) => ({ id, status, assigned_user_id: user });

test('planAction: 승인 - 순차 줄은 모두 끝나야 완료, 마지막 줄이면 최종 승인', () => {
  const line = { id: 'l1', status: 'active', line_mode: 'sequential', required_count: 1, step_order: 1 };
  const a1 = asg('a1', 'pending'); const a2 = asg('a2', 'pending');
  let p = F.planAction({ action: 'approve', doc: doc(), line, assignee: a1, lineAssignees: [a1, a2], nextLine: null });
  assert.equal(p.resultStatus, 'in_progress');
  assert.equal(p.lineStatus, null);
  p = F.planAction({ action: 'approve', doc: doc(), line, assignee: a2, lineAssignees: [{ ...a1, status: 'approved' }, a2], nextLine: null });
  assert.deepEqual([p.resultStatus, p.finalApprove, p.notifyDrafter, p.lineStatus], ['approved', true, 'approved', 'approved']);
  p = F.planAction({ action: 'approve', doc: doc(), line, assignee: a2, lineAssignees: [{ ...a1, status: 'approved' }, a2], nextLine: { id: 'l2', step_order: 2 } });
  assert.deepEqual([p.resultStatus, p.next.id, p.notifyNextLine, p.finalApprove], ['in_progress', 'l2', true, false]);
});

test('planAction: required_count 병렬은 K명 승인 시 완료하고 남은 결재자를 건너뛴다', () => {
  const line = { id: 'l1', status: 'active', line_mode: 'parallel_required_count', required_count: 2, step_order: 1 };
  const [a, b, c] = [asg('a', 'pending'), asg('b', 'pending'), asg('c', 'pending')];
  assert.equal(F.planAction({ action: 'approve', doc: doc(), line, assignee: a, lineAssignees: [a, b, c], nextLine: null }).lineStatus, null);
  const p = F.planAction({ action: 'approve', doc: doc(), line, assignee: b, lineAssignees: [{ ...a, status: 'approved' }, b, c], nextLine: null });
  assert.deepEqual([p.lineStatus, p.skipPendingInLine, p.finalApprove], ['approved', true, true]);
});

test('planAction: 반려는 전체를 닫고, 보류/해제는 줄·문서 상태를 맞바꾼다', () => {
  const line = { id: 'l1', status: 'active', line_mode: 'sequential', step_order: 1 };
  const a = asg('a', 'pending');
  const rej = F.planAction({ action: 'reject', doc: doc(), line, assignee: a, lineAssignees: [a], nextLine: null });
  assert.deepEqual([rej.cascadeReject, rej.docStatus, rej.notifyDrafter], [true, 'rejected', 'rejected']);
  const hold = F.planAction({ action: 'hold', doc: doc(), line, assignee: a, lineAssignees: [a], nextLine: null });
  assert.deepEqual([hold.docStatus, hold.lineStatus, hold.assigneeStatus], ['held', 'held', 'held']);
  const rel = F.planAction({ action: 'release_hold', doc: doc({ status: 'held' }), line: { ...line, status: 'held' }, assignee: { ...a, status: 'held' }, lineAssignees: [], nextLine: null });
  assert.deepEqual([rel.docStatus, rel.lineStatus, rel.assigneeStatus, rel.actedAt], ['in_progress', 'active', 'pending', 'clear']);
});

test('assertActionAllowed: 상태가 맞지 않으면 충돌, 알 수 없는 동작은 거절', () => {
  const line = { status: 'active' }; const a = { status: 'pending' };
  throwsMsg(() => F.assertActionAllowed({ action: 'x', doc: doc(), line, assignee: a }), 'invalid_approval_action');
  throwsMsg(() => F.assertActionAllowed({ action: 'approve', doc: doc({ status: 'held' }), line, assignee: a }), 'approval_action_state_conflict');
  throwsMsg(() => F.assertActionAllowed({ action: 'approve', doc: doc(), line: { status: 'waiting' }, assignee: a }), 'approval_action_state_conflict');
  throwsMsg(() => F.assertActionAllowed({ action: 'approve', doc: doc(), line, assignee: { status: 'approved' } }), 'approval_action_state_conflict');
  throwsMsg(() => F.assertActionAllowed({ action: 'release_hold', doc: doc(), line, assignee: a }), 'approval_action_state_conflict');
});

const now = '2026-11-16T00:00:00.000Z';
const dg = (o = {}) => ({ id: 'g1', delegator_user_id: 'boss', delegate_user_id: 'me', scope_type: 'all', status: 'active', starts_at: '2026-11-01T00:00:00.000Z', ends_at: '2026-12-01T00:00:00.000Z', created_at: '2026-11-01T00:00:00.000Z', ...o });

test('위임 범위: 기간, 상태, 양식/부서 범위', () => {
  assert.ok(F.delegationApplies(dg(), doc(), now));
  assert.ok(!F.delegationApplies(dg({ status: 'revoked' }), doc(), now));
  assert.ok(!F.delegationApplies(dg({ ends_at: '2026-11-10T00:00:00.000Z' }), doc(), now));
  assert.ok(!F.delegationApplies(dg({ starts_at: '2026-11-20T00:00:00.000Z' }), doc(), now));
  assert.ok(F.delegationApplies(dg({ scope_type: 'template', template_id: 't1' }), doc(), now));
  assert.ok(!F.delegationApplies(dg({ scope_type: 'template', template_id: 'zz' }), doc(), now));
  assert.ok(F.delegationApplies(dg({ scope_type: 'department', department_id: 'dep1' }), doc(), now));
  assert.ok(!F.delegationApplies(dg({ scope_type: 'department', department_id: 'dep9' }), doc(), now));
  assert.equal(F.findDelegation([dg(), dg({ id: 'g2', created_at: '2026-11-05T00:00:00.000Z' })], { assignedUserId: 'boss', actorId: 'me', doc: doc(), now }).id, 'g2');
  assert.equal(F.findDelegation([dg()], { assignedUserId: 'other', actorId: 'me', doc: doc(), now }), null);
});

test('canViewDocument: 기안자·결재자·참조자·위임받은 사람·관리자만', () => {
  const base = { isApproved: true, isAdmin: false, doc: doc(), assignees: [{ assigned_user_id: 'u-b', delegated_from_user_id: null }], referenceUserIds: ['u-ref'], delegationsToMe: [], now };
  assert.ok(F.canViewDocument({ ...base, userId: 'u-drafter' }));
  assert.ok(F.canViewDocument({ ...base, userId: 'u-b' }));
  assert.ok(F.canViewDocument({ ...base, userId: 'u-ref' }));
  assert.ok(!F.canViewDocument({ ...base, userId: 'stranger' }));
  assert.ok(F.canViewDocument({ ...base, userId: 'stranger', isAdmin: true }));
  assert.ok(!F.canViewDocument({ ...base, userId: 'u-drafter', isApproved: false }));
  assert.ok(F.canViewDocument({ ...base, userId: 'me', delegationsToMe: [dg({ delegator_user_id: 'u-b' })] }));
  assert.ok(!F.canViewDocument({ ...base, userId: 'me', delegationsToMe: [dg({ delegator_user_id: 'u-nobody' })] }));
});

test('availableActions: 기안자 / 결재자 / 시스템 관리자 구분', () => {
  const line = { id: 'l1', revision_id: 'r1', status: 'active', step_order: 1, step_kind: 'approval', line_mode: 'sequential', assignees: [{ id: 'a1', status: 'pending', assigned_user_id: 'u-b', assignee_order: 1 }] };
  const base = { isApproved: true, isAdmin: false, isSuperAdmin: false, doc: doc(), lines: [line], assignees: [{ assigned_user_id: 'u-b' }], referenceUserIds: [], delegationsToMe: [], templateSettings: {}, hasBlockingAction: false, now };
  const drafter = F.availableActions({ ...base, userId: 'u-drafter' });
  assert.deepEqual([drafter.can_edit, drafter.can_submit, drafter.can_recall, drafter.assignments.length], [false, false, true, 0]);
  assert.equal(F.availableActions({ ...base, userId: 'u-drafter', hasBlockingAction: true }).can_recall, false);
  assert.equal(F.availableActions({ ...base, userId: 'u-drafter', templateSettings: { recall_policy: 'disabled' } }).can_recall, false);
  const b = F.availableActions({ ...base, userId: 'u-b' });
  assert.deepEqual([b.assignments[0].can_approve, b.assignments[0].is_delegated, b.can_recall, b.can_archive], [true, false, false, false]);
  assert.equal(F.availableActions({ ...base, userId: 'x', isSuperAdmin: true, isAdmin: true }).can_admin_cancel, true);
  assert.equal(F.availableActions({ ...base, doc: doc({ status: 'approved' }), userId: 'x', isSuperAdmin: true, isAdmin: true }).can_admin_cancel, false);
  assert.deepEqual(F.availableActions({ ...base, userId: 'stranger' }), {});
  assert.equal(F.availableActions({ ...base, doc: null, userId: 'u-b' }), null);
  assert.equal(F.availableActions({ ...base, doc: doc({ status: 'held' }), userId: 'u-b', lines: [{ ...line, status: 'held', assignees: [{ ...line.assignees[0], status: 'held' }] }] }).assignments[0].can_release_hold, true);
});

test('resolveLineSchema: 대상 해석, 본인 제외, 폴백, 검증', async () => {
  const lookup = {
    approvedAmong: async (ids) => ids.filter((i) => ['u1', 'u2', 'me'].includes(i)),
    byDepartment: async () => ['u1', 'me'], byRole: async () => ['u2'], management: async () => ['u1', 'u1', 'u2'], departmentHeadOf: async () => [],
  };
  const run = (schema, allowSelf = false) => F.resolveLineSchema({ schema, allowSelf, drafterId: 'me', lookup });
  const ids = (r) => r.map((s) => s.assignees.map((a) => a.user_id));
  assert.deepEqual(ids(await run([{ step_order: 2, assignee_user_ids: ['u2', 'zz', 'u2'] }, { step_order: 1, target_type: 'management' }])), [['u1', 'u2'], ['u2']]);
  assert.deepEqual(ids(await run([{ target_type: 'department', target_id: 'd' }])), [['u1']]);
  assert.deepEqual(ids(await run([{ target_type: 'department', target_id: 'd' }], true)), [['u1', 'me']]);
  assert.deepEqual(ids(await run([{ target_type: 'drafter_department_head' }])), [['me']]); // 아무도 없으면 기안자 본인
  assert.deepEqual(ids(await run([{ assignees: [{ user_id: 'u1' }] }])), [['u1']]);
  const r = await run([{ line_mode: 'parallel_required_count', required_count: 2, assignee_user_ids: ['u1', 'u2'], is_blocking: 'false' }]);
  assert.deepEqual([r[0].required_count, r[0].is_blocking, r[0].step_kind], [2, false, 'approval']);
  await assert.rejects(() => run([]), (e) => e.message === 'approval_line_required');
  await assert.rejects(() => run([{ target_type: 'nope' }]), (e) => e.message === 'invalid_approval_target_type');
  await assert.rejects(() => run([{ step_kind: 'x', assignee_user_ids: ['u1'] }]), (e) => e.message === 'invalid_approval_line_schema');
  await assert.rejects(() => run([{ line_mode: 'parallel_required_count', required_count: 3, assignee_user_ids: ['u1', 'u2'] }]), (e) => e.message === 'approval_required_count_exceeds_assignees');
});

test('planSubmit: 권한·상태·결재선 검증과 계획', () => {
  const schema = [{ step_kind: 'approval', line_mode: 'sequential', required_count: 1, assignees: [{ user_id: 'u1' }, { user_id: 'u2', source: 'selected_user' }] }, { assignees: [{ user_id: 'u3' }] }];
  const d = doc({ status: 'draft', draft_line_schema: schema });
  const ok = { doc: d, revision: { id: 'r1' }, userId: 'u-drafter', approvedIds: new Set(['u1', 'u2', 'u3']) };
  const p = F.planSubmit(ok);
  assert.deepEqual(p.steps.map((s) => [s.status, s.assignees.map((a) => a.status)]), [['active', ['pending', 'pending']], ['waiting', ['waiting']]]);
  assert.deepEqual([p.actionType, p.notifyReferences, p.notifyFirstLine], ['submit', true, ['u1', 'u2']]);
  assert.deepEqual([F.planSubmit({ ...ok, doc: { ...d, status: 'rejected' } }).actionType, F.planSubmit({ ...ok, doc: { ...d, status: 'rejected' } }).notifyReferences], ['resubmit', false]);
  throwsMsg(() => F.planSubmit({ ...ok, userId: 'x' }), 'approval_submit_denied');
  throwsMsg(() => F.planSubmit({ ...ok, doc: { ...d, status: 'in_progress' } }), 'approval_document_not_submittable');
  throwsMsg(() => F.planSubmit({ ...ok, doc: { ...d, draft_line_schema: [] } }), 'approval_line_required');
  throwsMsg(() => F.planSubmit({ ...ok, revision: null }), 'approval_revision_not_found');
  throwsMsg(() => F.planSubmit({ ...ok, approvedIds: new Set(['u1']) }), 'approval_assignee_unavailable');
  throwsMsg(() => F.planSubmit({ ...ok, doc: { ...d, draft_line_schema: [{ assignees: [] }] } }), 'approval_line_has_no_assignee');
});

test('validateDelegation: 원본 규칙 그대로', () => {
  const input = F.parseDelegationInput({ p_delegate_user_id: 'x', p_scope_type: 'all', p_starts_at: '2026-11-15T00:00:00Z', p_ends_at: '2026-11-30T00:00:00Z', p_reason: '휴가' });
  const facts = { userId: 'me', now, delegateApproved: true, templateOk: false, departmentOk: false, chainReachesUser: false, existing: [] };
  assert.equal(F.validateDelegation(input, facts).status, 'active');
  assert.equal(F.validateDelegation({ ...input, starts_at: '2026-11-20T00:00:00.000Z' }, facts).status, 'scheduled');
  throwsMsg(() => F.validateDelegation({ ...input, delegate_user_id: 'me' }, facts), 'invalid_delegation');
  throwsMsg(() => F.validateDelegation({ ...input, ends_at: '2028-01-01T00:00:00.000Z' }, facts), 'invalid_delegation'); // 1년 초과
  throwsMsg(() => F.validateDelegation({ ...input, ends_at: '2026-11-10T00:00:00.000Z', starts_at: '2026-11-01T00:00:00.000Z' }, facts), 'invalid_delegation'); // 이미 끝남
  throwsMsg(() => F.validateDelegation({ ...input, reason: ' x ' }, facts), 'invalid_delegation');
  throwsMsg(() => F.validateDelegation({ ...input, scope_type: 'template', template_id: 't' }, facts), 'invalid_delegation_template');
  throwsMsg(() => F.validateDelegation({ ...input, scope_type: 'department', department_id: 'd' }, facts), 'invalid_delegation_department');
  throwsMsg(() => F.validateDelegation(input, { ...facts, chainReachesUser: true }), 'delegation_cycle_not_allowed');
  const ex = [{ status: 'active', starts_at: '2026-11-10T00:00:00.000Z', ends_at: '2026-11-20T00:00:00.000Z', scope_type: 'template', template_id: 'tt' }];
  throwsMsg(() => F.validateDelegation(input, { ...facts, existing: ex }), 'delegation_period_overlap'); // all 과 겹침
  assert.doesNotThrow(() => F.validateDelegation({ ...input, scope_type: 'template', template_id: 'other' }, { ...facts, templateOk: true, existing: ex }));
  throwsMsg(() => F.validateDelegation({ ...input, scope_type: 'template', template_id: 'tt' }, { ...facts, templateOk: true, existing: ex }), 'delegation_period_overlap');
});

test('복구 규칙: 회수/취소/보관/참조/의견 검증', () => {
  throwsMsg(() => F.assertRecallable({ doc: doc(), userId: 'x', templateSettings: {}, hasBlockingAction: false }), 'approval_recall_denied');
  throwsMsg(() => F.assertRecallable({ doc: doc({ status: 'approved' }), userId: 'u-drafter', templateSettings: {}, hasBlockingAction: false }), 'approval_document_not_recallable');
  assert.doesNotThrow(() => F.assertRecallable({ doc: doc({ status: 'held' }), userId: 'u-drafter', templateSettings: {}, hasBlockingAction: false }));
  throwsMsg(() => F.assertAdminCancel({ doc: doc(), isSuperAdmin: false, reason: 'ok ok' }), 'admin_cancel_denied');
  throwsMsg(() => F.assertAdminCancel({ doc: doc({ status: 'approved' }), isSuperAdmin: true, reason: 'ok ok' }), 'document_cannot_be_canceled');
  throwsMsg(() => F.assertArchivable({ doc: doc({ status: 'approved' }), userId: 'u-drafter', isAdmin: false, reason: '' }), 'archive_reason_required');
  throwsMsg(() => F.assertArchivable({ doc: doc({ status: 'in_progress' }), userId: 'u-drafter', isAdmin: false, reason: 'ok ok' }), 'archive_not_allowed');
  throwsMsg(() => F.assertArchivable({ doc: doc({ status: 'approved' }), userId: 'zz', isAdmin: false, reason: 'ok ok' }), 'archive_not_allowed');
  assert.doesNotThrow(() => F.assertArchivable({ doc: doc({ status: 'approved' }), userId: 'zz', isAdmin: true, reason: 'ok ok' }));
  const d = doc({ status: 'draft' });
  assert.deepEqual(F.validateReferences({ doc: d, userId: 'u-drafter', references: [{ user_id: 'a' }, { user_id: 'a' }, { user_id: 'a', reference_type: 'reader' }], approvedIds: new Set(['a']) }), [{ user_id: 'a', reference_type: 'reference' }, { user_id: 'a', reference_type: 'reader' }]);
  throwsMsg(() => F.validateReferences({ doc: doc(), userId: 'u-drafter', references: [], approvedIds: new Set() }), 'reference_update_denied');
  throwsMsg(() => F.validateReferences({ doc: d, userId: 'u-drafter', references: [{ user_id: 'u-drafter' }], approvedIds: new Set(['u-drafter']) }), 'invalid_approval_reference');
  throwsMsg(() => F.validateComment('   '), 'invalid_approval_comment');
  throwsMsg(() => F.validateComment('가'.repeat(2001)), 'invalid_approval_comment');
});

test('파일 규칙: 첨부 한도, 파일명, 이미지 판별, 응답 헤더', () => {
  const doc0 = doc({ status: 'draft' });
  const chk = (o) => F.checkAttachmentUpload({ doc: doc0, userId: 'u-drafter', name: 'a.pdf', size: 10, count: 0, total: 0, ...o });
  assert.doesNotThrow(() => chk({}));
  throwsMsg(() => chk({ userId: 'x' }), 'invalid_approval_attachment');
  throwsMsg(() => chk({ doc: doc({ status: 'in_progress' }) }), 'invalid_approval_attachment');
  throwsMsg(() => chk({ size: 0 }), 'invalid_approval_attachment');
  throwsMsg(() => chk({ size: F.ATTACH.MAX_FILE + 1 }), 'invalid_approval_attachment');
  throwsMsg(() => chk({ count: 10 }), 'approval_attachment_limit');
  throwsMsg(() => chk({ total: F.ATTACH.MAX_TOTAL }), 'approval_attachment_total_limit');
  assert.equal(F.safeFileName('자격증 모아.PNG'), 'attachment.png');
  assert.equal(F.safeFileName('my file (1).Pdf'), 'my_file_1.pdf');
  assert.equal(F.safeFileName('noext'), 'noext');
  assert.equal(F.sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6])), 'image/png');
  assert.equal(F.sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(F.sniffImage(new Uint8Array([1, 2, 3, 4])), null);
  assert.equal(F.fileHeaders('a.html', 'text/html')['Content-Type'], 'application/octet-stream');
  assert.match(F.fileHeaders('a b.pdf', 'application/pdf')['Content-Disposition'], /^inline; filename\*=UTF-8''a%20b\.pdf$/);
  throwsMsg(() => F.checkCredentialUpload({ type: 'stamp', label: 'x', mime: 'image/gif', size: 5 }), 'invalid_approval_credential');
  throwsMsg(() => F.checkCredentialUpload({ type: 'stamp', label: 'x', mime: 'image/png', size: F.CRED.MAX + 1 }), 'invalid_approval_credential');
  assert.equal(F.formatDocumentNumber('JR', 2026, 7), 'JR-2026-000007');
});

test('양식 관리 입력 검증', () => {
  assert.equal(F.parseCategoryInput({ name: '구매', code: ' Purchase_1 ' }).code, 'purchase_1');
  throwsMsg(() => F.parseCategoryInput({ name: '구매', code: 'A' }), 'invalid_approval_category');
  const t = F.parseTemplateInput({ name: 'n', code: 'abc-1', document_prefix: 'ab', settings: { x: 1 } }, [{ key: 'k', label: 'L' }], [{ step_kind: 'approval', line_mode: 'sequential' }]);
  assert.deepEqual([t.code, t.prefix, t.settings, t.form_schema.fields], ['ABC-1', 'AB', { x: 1, line_editable: true }, [{ label: 'L', field_key: 'k' }]]);
  throwsMsg(() => F.parseTemplateInput({ name: 'n', code: 'X', document_prefix: 'AB' }, [], [{ step_kind: 'approval', line_mode: 'sequential' }]), 'invalid_approval_template');
  throwsMsg(() => F.parseTemplateInput({ name: 'n', code: 'ABC', document_prefix: 'AB' }, [], []), 'invalid_approval_template_schema');
  throwsMsg(() => F.parseTemplateInput({ name: 'n', code: 'ABC', document_prefix: 'AB' }, [], [{ step_kind: 'x', line_mode: 'sequential' }]), 'invalid_approval_line_schema');
});
