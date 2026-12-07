// 실제 마이그레이션 SQL(node:sqlite) 위에서 rpc 핸들러를 끝까지 돌린다. 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv } from './d1shim.mjs';
import { getRpc } from '../lib/rpc.js';
import { uploadInlineBoardImage, uploadGeneralAttachment, runBoardAttachmentCleanup } from '../lib/boardFiles.js';
import '../routes/boards.js';

const root = new URL('../../d1/migrations/', import.meta.url);
const env = createEnv(['0001_core.sql', '0010_identity.sql', '0100_boards.sql', '0510_board_post_exclude_recent.sql'].map((f) => new URL(f, root)));
const exec = (sql, ...a) => env.sqlite.prepare(sql).run(...a);
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

const D1 = 'dddddddd-0000-4000-8000-000000000001';
const D9 = 'dddddddd-0000-4000-8000-000000000009';
const ids = {
  admin: 'a0000000-0000-4000-8000-000000000001', author: 'a0000000-0000-4000-8000-000000000002', manager: 'a0000000-0000-4000-8000-000000000003',
  head: 'a0000000-0000-4000-8000-000000000004', outsider: 'a0000000-0000-4000-8000-000000000005', pending: 'a0000000-0000-4000-8000-000000000006',
  sup: 'a0000000-0000-4000-8000-000000000007',
};
const roleOf = { admin: 'admin', author: 'employee', manager: 'employee', head: 'department_head', outsider: 'employee', sup: 'super_admin' };
exec('INSERT INTO departments (id,code,name) VALUES (?,?,?),(?,?,?)', D1, 'd1', '영업', D9, 'd9', '총무');
for (const [name, id] of Object.entries(ids)) {
  exec('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)', id, `${name}@x.kr`, 'x');
  exec('INSERT INTO profiles (id,name,email,membership_status,department_id) VALUES (?,?,?,?,?)', id, `이름-${name}`, `${name}@x.kr`,
    name === 'pending' ? 'pending' : 'approved', name === 'outsider' ? D9 : D1);
  if (roleOf[name]) exec('INSERT INTO user_role_assignments (user_id,role_code) VALUES (?,?)', id, roleOf[name]);
}

const ctxOf = (who, extra = {}) => ({
  env, params: {}, query: {}, _user: { id: ids[who], email: `${who}@x.kr` }, user: async () => ({ id: ids[who] }),
  request: new Request('http://x/', { method: 'POST' }), body: async () => ({}), ...extra,
});
const call = (who, name, params = {}) => getRpc(name)(ctxOf(who), params);
const fails = (promise, message) => assert.rejects(promise, (e) => e.message === message, `expected ${message}`);
const doc = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

let boardId;
let categoryId;
const rulesFor = () => [
  ...['sidebar_view', 'list_read', 'detail_read', 'post_create', 'comment_create', 'attachment_upload', 'attachment_view', 'attachment_download']
    .map((action) => ({ action, target_type: 'all', effect: 'allow' })),
  ...['own_post_update', 'own_post_delete', 'own_comment_update', 'own_comment_delete'].map((action) => ({ action, target_type: 'author', effect: 'allow' })),
  { action: 'other_post_update', target_type: 'board_manager', effect: 'allow' },
  { action: 'other_post_delete', target_type: 'role', target_id: 'department_head', effect: 'allow' },
  { action: 'list_read', target_type: 'department', target_id: D9, effect: 'deny' },
];

test('게시판 관리: 관리자만 만들 수 있고, 읽기 권한 규칙이 없으면 거부', async () => {
  const board = { name: '테스트', slug: 'test-board', board_type: 'free', settings: { allow_reactions: true, allow_images: true, allow_attachments: true } };
  await fails(call('author', 'manage_board', { p_board: board, p_rules: rulesFor(), p_categories: [], p_managers: [] }), 'membership_admin_required');
  await fails(call('admin', 'manage_board', { p_board: board, p_rules: [], p_categories: [], p_managers: [] }), 'board_read_permission_required');
  boardId = await call('admin', 'manage_board', { p_board: board, p_rules: rulesFor(), p_categories: [{ name: '일반', code: 'general' }], p_managers: [ids.manager] });
  assert.match(boardId, /^[0-9a-f-]{36}$/);
  const overview = await call('author', 'get_board_overview', { p_slug: 'test-board' });
  categoryId = overview.categories[0].id;
  assert.equal(overview.permissions.create, true);
  assert.equal(overview.permissions.pin, false);
  await fails(call('outsider', 'get_board_overview', { p_slug: 'test-board' }), 'board_access_denied'); // 부서 deny
  await fails(call('pending', 'get_board_overview', { p_slug: 'test-board' }), 'board_access_denied');
  assert.equal((await call('outsider', 'get_my_visible_boards')).some((b) => b.slug === 'test-board'), false);
  assert.equal((await call('author', 'get_my_visible_boards')).some((b) => b.slug === 'test-board'), true);
  const adminCatalog = await call('admin', 'get_board_admin_catalog');
  assert.equal(adminCatalog.boards.length, 0, '관리자 역할이어도 설정 권한 규칙이 없으면 게시판 목록에서 빠진다');
  assert.equal((await call('sup', 'get_board_admin_catalog')).boards.some((b) => b.slug === 'test-board'), true);
  await fails(call('author', 'get_board_admin_catalog'), 'membership_admin_required');
});

let postId;
test('글: 임시 글 → 저장 → 목록·상세 → 작성자/관리자/외부인 권한', async () => {
  const draft = await call('author', 'create_board_post_draft', { p_board_id: boardId });
  await fails(call('pending', 'create_board_post_draft', { p_board_id: boardId }), 'post_create_denied');
  await fails(call('manager', 'get_board_post', { p_post_id: draft }).then(() => call('head', 'get_board_post', { p_post_id: draft })), 'post_access_denied');
  postId = await call('author', 'save_board_post', {
    p_post_id: draft, p_board_id: boardId, p_title: ' 첫 글 ', p_content_document: doc('안녕하세요 배차일보'), p_category_id: categoryId,
    p_post_prefix: null, p_is_anonymous: false, p_is_notice: false, p_is_important: false, p_is_pinned: false, p_status: 'published',
  });
  assert.equal(postId, draft);
  await fails(call('author', 'save_board_post', { p_post_id: null, p_board_id: boardId, p_title: 'x', p_content_document: doc('x'), p_is_pinned: true }), 'pin_manage_denied');
  await fails(call('author', 'save_board_post', { p_post_id: null, p_board_id: boardId, p_title: 'x', p_content_document: { type: 'doc', content: [{ type: 'script' }] } }), 'unsupported_board_document_node');
  const list = await call('author', 'get_board_posts', { p_slug: 'test-board', p_search: '배차', p_scope: 'all', p_page: 1 });
  assert.equal(list.total_count, 1);
  assert.equal(list.items[0].title, '첫 글');
  assert.equal(list.items[0].author_name, '이름-author');
  assert.equal(list.items[0].category, '일반');
  assert.equal((await call('author', 'get_board_posts', { p_slug: 'test-board', p_search: '이름-author', p_scope: 'author' })).total_count, 1);

  const detail = await call('author', 'get_board_post', { p_post_id: postId });
  assert.equal(detail.post.can_edit, true);
  assert.equal(detail.post.can_delete, true);
  assert.equal(detail.post.view_count, 2, "관리자가 먼저 본 초안 조회 1회 + 작성자 1회");
  const other = await call('head', 'get_board_post', { p_post_id: postId });
  assert.equal(other.post.can_edit, false);
  assert.equal(other.post.can_delete, true, '부서장 역할 규칙');
  assert.equal((await call('manager', 'get_board_post', { p_post_id: postId })).post.can_edit, true, '게시판 관리자');
  await fails(call('pending', 'get_board_post', { p_post_id: postId }), 'post_access_denied');
  assert.equal((await call('outsider', 'get_board_post', { p_post_id: postId })).post.can_edit, false, '부서 deny 는 list_read 에만 걸려 상세는 읽는다');

  await fails(call('head', 'save_board_post', { p_post_id: postId, p_board_id: boardId, p_title: '해킹', p_content_document: doc('x') }), 'post_update_denied');
  await call('manager', 'save_board_post', { p_post_id: postId, p_board_id: boardId, p_title: '관리자 수정', p_content_document: doc('수정 본문'), p_category_id: categoryId, p_status: 'published' });
  assert.equal(env.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='board.post.admin_updated'").get().n, 1);
});

test('분류·글 열람 제한: 목록에 사람이 있으면 그들만', async () => {
  exec('INSERT INTO board_post_access (post_id,user_id) VALUES (?,?)', postId, ids.manager);
  assert.equal((await call('author', 'get_board_posts', { p_slug: 'test-board' })).total_count, 0);
  assert.equal((await call('manager', 'get_board_posts', { p_slug: 'test-board' })).total_count, 1);
  await fails(call('author', 'get_board_post', { p_post_id: postId }), 'post_access_denied');
  await fails(call('author', 'save_board_comment', { p_post_id: postId, p_content: 'hi' }), 'comment_create_denied');
  assert.equal((await call('author', 'get_my_recent_board_posts', { p_limit: 5 })).length, 0);
  exec('DELETE FROM board_post_access WHERE post_id=?', postId);
  exec('INSERT INTO board_category_access (category_id,user_id) VALUES (?,?)', categoryId, ids.manager);
  assert.equal((await call('author', 'get_board_posts', { p_slug: 'test-board', p_category: categoryId })).category_locked, true);
  assert.equal((await call('manager', 'get_board_posts', { p_slug: 'test-board', p_category: categoryId })).category_locked, false);
  exec('DELETE FROM board_category_access WHERE category_id=?', categoryId);
});

test('댓글·반응·즐겨찾기·검색·피드', async () => {
  const c1 = await call('author', 'save_board_comment', { p_post_id: postId, p_content: ' 댓글 ', p_is_anonymous: false });
  await fails(call('author', 'save_board_comment', { p_post_id: postId, p_content: '익명', p_is_anonymous: true }), 'anonymous_not_allowed');
  await fails(call('manager', 'save_board_comment', { p_comment_id: c1, p_post_id: postId, p_content: '남의 댓글' }), 'comment_update_denied');
  await call('author', 'save_board_comment', { p_comment_id: c1, p_post_id: postId, p_content: '수정됨' });
  const reply = await call('head', 'save_board_comment', { p_post_id: postId, p_parent_comment_id: c1, p_content: '답글' });
  await fails(call('outsider', 'delete_board_comment', { p_comment_id: reply }), 'comment_delete_denied');
  assert.equal((await call('author', 'get_board_post', { p_post_id: postId })).comments.length, 2);
  await call('head', 'delete_board_comment', { p_comment_id: reply });
  const afterDelete = (await call('author', 'get_board_post', { p_post_id: postId })).comments.find((c) => c.id === reply);
  assert.equal(afterDelete.content, '삭제된 댓글입니다.');
  assert.deepEqual((await call('author', 'toggle_board_reaction', { p_post_id: postId })).counts, { like: 1 });
  assert.deepEqual((await call('author', 'toggle_board_reaction', { p_post_id: postId })).counts, {});
  await fails(call('author', 'toggle_board_reaction', { p_post_id: postId, p_reaction_type: 'bad' }), 'invalid_reaction');
  assert.equal(await call('author', 'toggle_board_favorite', { p_board_id: boardId }), true);
  assert.equal((await call('author', 'get_my_visible_boards')).find((b) => b.slug === 'test-board').is_favorite, true);
  assert.equal(await call('author', 'toggle_board_favorite', { p_board_id: boardId }), false);
  assert.equal((await call('author', 'search_board_posts', { p_query: '수정 본문' })).length, 1);
  assert.equal((await call('outsider', 'search_board_posts', { p_query: '수정 본문' })).length, 0);
  assert.equal((await call('author', 'get_my_recent_board_posts', {}))[0].board_slug, 'test-board');
  assert.equal((await call('author', 'get_board_posts', { p_slug: 'test-board' })).items[0].comment_count, 2);
  // 최근게시 미포함: 최근글 피드에서는 빠지고 게시판 목록·상세에는 그대로 남는다.
  const save = (ex) => call('manager', 'save_board_post', { p_post_id: postId, p_board_id: boardId, p_title: '관리자 수정', p_content_document: doc('수정 본문'), p_category_id: categoryId, p_status: 'published', p_exclude_from_recent: ex });
  await save(true);
  assert.equal((await call('author', 'get_my_recent_board_posts', {})).some((r) => r.id === postId), false);
  assert.equal((await call('author', 'get_board_posts', { p_slug: 'test-board' })).items.some((r) => r.id === postId), true);
  assert.equal((await call('author', 'get_board_post', { p_post_id: postId })).post.exclude_from_recent, true);
  await save(false);
  assert.equal((await call('author', 'get_my_recent_board_posts', {})).some((r) => r.id === postId), true);
});

const upload = (who, fn, fields, file) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  form.set('file', file, file.name);
  return fn({ ...ctxOf(who), request: new Request('http://x/', { method: 'POST', body: form }) });
};

test('본문 이미지: 업로드 → 본문 연결(reconcile) → 서명 URL → 정리', async () => {
  const png = new File([PNG], 'a.png', { type: 'image/png' });
  const bad = await upload('author', uploadInlineBoardImage, { board_id: boardId, post_id: postId }, new File([Uint8Array.from([1, 2, 3, 4])], 'a.png', { type: 'image/png' })).catch((e) => e);
  assert.equal(bad.status, 415);
  const att = (await (await upload('author', uploadInlineBoardImage, { board_id: boardId, post_id: postId }, png)).json()).attachment;
  assert.equal(att.image_width, 1);
  assert.equal(env.FILES.objects.size, 1);
  const denied = await upload('outsider', uploadInlineBoardImage, { board_id: boardId, post_id: postId }, png).catch((e) => e);
  assert.equal(denied.message, 'attachment_upload_denied');

  const withImage = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '사진' }] },
      { type: 'inlineImage', attrs: { attachmentId: att.id, alt: 'a', caption: '설명', alignment: 'center', size: 'full', flow: 'block' } },
    ],
  };
  await call('author', 'save_board_post', { p_post_id: postId, p_board_id: boardId, p_title: '사진 글', p_content_document: withImage, p_category_id: categoryId, p_status: 'published' });
  const row = env.sqlite.prepare('SELECT lifecycle_status,caption,display_size,sort_order FROM board_attachments WHERE id=?').get(att.id);
  assert.deepEqual({ ...row }, { lifecycle_status: 'active', caption: '설명', display_size: 'full', sort_order: 1 });
  assert.equal((await call('author', 'get_board_posts', { p_slug: 'test-board' })).items[0].inline_attachment_id, att.id);

  const meta = await call('author', 'get_board_attachment_path', { p_attachment_id: att.id });
  assert.match(meta.url, /\/api\/gw\/boards\/attachments\/.+\/file\?u=.+&e=\d+&s=[0-9a-f]{64}/);
  await fails(call('pending', 'get_board_attachment_path', { p_attachment_id: att.id }), 'attachment_access_denied');

  // 본문에서 빼면 정리 후보가 되고, 정리 실행은 파일과 기록을 같이 없앤다.
  await call('author', 'save_board_post', { p_post_id: postId, p_board_id: boardId, p_title: '사진 글', p_content_document: doc('사진 뺌'), p_category_id: categoryId, p_status: 'published' });
  assert.equal(env.sqlite.prepare('SELECT lifecycle_status s FROM board_attachments WHERE id=?').get(att.id).s, 'cleanup_candidate');
  assert.equal((await runBoardAttachmentCleanup(env, { dryRun: true })).attachments, 0, '유예 24시간 전');
  exec("UPDATE board_attachments SET cleanup_after='2000-01-01T00:00:00.000Z' WHERE id=?", att.id);
  assert.equal((await runBoardAttachmentCleanup(env, { dryRun: true })).attachments, 1);
  const done = await runBoardAttachmentCleanup(env, { attachmentIds: [att.id] });
  assert.equal(done.finalized, 1);
  assert.equal(env.FILES.objects.size, 0);
  assert.equal(env.sqlite.prepare('SELECT lifecycle_status s FROM board_attachments WHERE id=?').get(att.id).s, 'deleted');
});

test('일반 첨부: 허용 형식·차단 확장자·삭제 권한', async () => {
  const pdf = new File([new Uint8Array([37, 80, 68, 70])], '계약 서.pdf', { type: 'application/pdf' });
  const res = await (await upload('author', uploadGeneralAttachment, { board_id: boardId, post_id: postId }, pdf)).json();
  assert.equal(res.attachment.purpose, 'general_attachment');
  assert.match([...env.FILES.objects.keys()][0], /\/general\/.+-.*\.pdf$/);
  const exe = await upload('author', uploadGeneralAttachment, { board_id: boardId, post_id: postId }, new File([new Uint8Array([1])], 'a.exe', { type: 'application/pdf' })).catch((e) => e);
  assert.equal(exe.message, 'attachment_type_blocked');
  assert.equal((await call('manager', 'get_board_post', { p_post_id: postId })).attachments.length, 1);
  await fails(call('outsider', 'delete_board_attachment', { p_attachment_id: res.attachment.id }), 'attachment_delete_denied');
  await call('author', 'delete_board_attachment', { p_attachment_id: res.attachment.id });
  assert.equal((await call('author', 'get_board_post', { p_post_id: postId })).attachments.length, 0);
  assert.equal(env.sqlite.prepare('SELECT attachment_count n FROM board_posts WHERE id=?').get(postId).n, 0);
});

test('글 삭제는 작성자·삭제 권한자만, 게시판 삭제는 사용 이력이 있으면 보관', async () => {
  await fails(call('outsider', 'delete_board_post', { p_post_id: postId }), 'post_delete_denied');
  await call('author', 'delete_board_post', { p_post_id: postId });
  await fails(call('author', 'get_board_post', { p_post_id: postId }), 'post_access_denied');
  await fails(call('author', 'delete_or_archive_board', { p_board_id: boardId }), 'board_delete_denied');
  assert.equal(await call('sup', 'delete_or_archive_board', { p_board_id: boardId }), 'archived');
  assert.equal((await call('author', 'get_my_visible_boards')).some((b) => b.slug === 'test-board'), false);
  const preview = await call('sup', 'preview_board_permissions', { p_board_id: boardId, p_user_id: ids.author });
  assert.equal(preview.list_read, false, '보관된 게시판');
});

test('manage_board_group 은 최고 관리자만', async () => {
  await fails(call('admin', 'manage_board_group', { p_group: { name: '그룹', code: 'grp-1' } }), 'super_admin_required');
  assert.match(await call('sup', 'manage_board_group', { p_group: { name: '그룹', code: 'grp-1' } }), /^[0-9a-f-]{36}$/);
});
