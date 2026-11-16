// 권한 행렬(순수 함수). 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAccess, canEditPost, canDeletePost, canEditComment, canSeeDraft } from '../lib/boardAccess.js';

const board = { id: 'b1', is_active: 1, archived_at: null };
const actor = (over) => ({ approved: true, role: 'employee', department_id: 'd1', position_id: null, job_title_id: null, managedBoardIds: new Set(), ...over });
const people = {
  author: actor({ id: 'u-author' }),
  manager: actor({ id: 'u-manager', managedBoardIds: new Set(['b1']) }),
  deptHead: actor({ id: 'u-head', role: 'department_head', department_id: 'd1' }),
  outsider: actor({ id: 'u-out', department_id: 'd9' }),
  admin: actor({ id: 'u-admin', role: 'admin' }),
  superAdmin: actor({ id: 'u-super', role: 'super_admin' }),
  pending: actor({ id: 'u-pending', approved: false, role: null }),
};
const allow = (action, target_type = 'all', target_id = null) => ({ action, target_type, target_id, effect: 'allow' });
const deny = (action, target_type, target_id = null) => ({ action, target_type, target_id, effect: 'deny' });

const rules = [
  allow('list_read'), allow('detail_read'), allow('post_create'), allow('comment_create'), allow('attachment_view'),
  allow('own_post_update', 'author'), allow('own_post_delete', 'author'), allow('own_comment_update', 'author'),
  allow('other_post_update', 'board_manager'), allow('other_post_delete', 'role', 'department_head'),
  allow('pin_manage', 'department', 'd1'), allow('notice_manage', 'user', 'u-admin'),
  deny('list_read', 'department', 'd9'),
];
const can = (who, action, r = rules) => evaluateAccess(people[who], board, r, action);
const post = (over = {}) => ({ id: 'p1', board_id: 'b1', author_user_id: 'u-author', status: 'published', deleted_at: null, ...over });

test('읽기: 허용 규칙 + deny 규칙이 allow 를 이긴다', () => {
  assert.equal(can('author', 'list_read'), true);
  assert.equal(can('outsider', 'list_read'), false, '부서 d9 deny');
  assert.equal(can('outsider', 'detail_read'), true, 'deny 는 list_read 에만 건다');
});

test('최고 관리자는 규칙·게시판 상태와 무관하게 통과, 미승인은 전부 거부', () => {
  assert.equal(evaluateAccess(people.superAdmin, { ...board, is_active: 0 }, [], 'board_delete'), true);
  assert.equal(evaluateAccess(people.pending, board, rules, 'list_read'), false);
  assert.equal(evaluateAccess(people.admin, { ...board, archived_at: 'x' }, rules, 'list_read'), false, '보관된 게시판');
  assert.equal(evaluateAccess(people.admin, board, [], 'list_read'), false, '규칙이 없으면 관리자도 거부(최고 관리자만 우회)');
});

test('대상 종류: user / role / department / board_manager', () => {
  assert.equal(can('admin', 'notice_manage'), true);
  assert.equal(can('author', 'notice_manage'), false);
  assert.equal(can('deptHead', 'pin_manage'), true, '부서 d1');
  assert.equal(can('outsider', 'pin_manage'), false);
  assert.equal(can('manager', 'other_post_update'), true);
  assert.equal(can('author', 'other_post_update'), false);
  assert.equal(can('deptHead', 'other_post_delete'), true, '역할 department_head');
  assert.equal(can('admin', 'other_post_delete'), false, '역할은 유효 역할 한 개와 정확히 일치해야 한다');
});

test('글 수정·삭제: 작성자(own_*) 또는 other_* 권한자', () => {
  const p = post();
  const edit = (who, r = rules) => canEditPost(people[who], board, r, p);
  assert.equal(edit('author'), true);
  assert.equal(edit('manager'), true);
  assert.equal(edit('outsider'), false);
  assert.equal(edit('deptHead'), false);
  assert.equal(canDeletePost(people.author, board, rules, p), true);
  assert.equal(canDeletePost(people.deptHead, board, rules, p), true);
  assert.equal(canDeletePost(people.outsider, board, rules, p), false);
  assert.equal(canEditPost(people.author, board, rules, post({ status: 'deleted' })), false);
  assert.equal(canEditPost(people.author, board, rules, post({ deleted_at: 'x' })), false);
});

test('초안: own_post_update 가 없어도 작성자는 post_create 로 초안을 고친다', () => {
  const noOwnUpdate = rules.filter((r) => r.action !== 'own_post_update');
  assert.equal(canEditPost(people.author, board, noOwnUpdate, post({ status: 'published' })), false);
  assert.equal(canEditPost(people.author, board, noOwnUpdate, post({ status: 'draft' })), true);
  assert.equal(canSeeDraft(people.author, board, rules, post({ status: 'draft' })), true);
  assert.equal(canSeeDraft(people.outsider, board, rules, post({ status: 'draft' })), false);
  assert.equal(canSeeDraft(people.manager, board, rules, post({ status: 'draft' })), true, 'other_post_update 권한자');
});

test('댓글: 삭제된 댓글은 수정 불가, 남의 댓글은 other_* 가 있어야', () => {
  const c = { author_user_id: 'u-author', deleted_at: null };
  assert.equal(canEditComment(people.author, board, rules, c), true);
  assert.equal(canEditComment(people.outsider, board, rules, c), false);
  assert.equal(canEditComment(people.author, board, rules, { ...c, deleted_at: 'x' }), false);
});
