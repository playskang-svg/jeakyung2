// 게시판 도메인 rpc. 원본 SQL 함수(최종본 + 202611030001/3 분류·글 열람 제한 패치)를 이름·파라미터·반환 형태 그대로 옮겼다.
// 모든 핸들러는 openBoardAccess(ctx) 로 로그인 사용자를 얻고 api/lib/boardAccess.js 의 규칙으로만 판단한다.
// 오류 메시지는 원본 예외 코드(예: post_create_denied)를 그대로 쓴다 — 프론트가 문구에 코드가 들어 있는지로 안내를 고른다.
import { all, batch, first, nowIso, parseJson, placeholders, run, stmt, uuid } from '../lib/db.js';
import { fail } from '../lib/http.js';
import { audit } from '../lib/auth.js';
import { rpc } from '../lib/rpc.js';
import {
  BOARD_ACTIONS, canAccessCategory, evaluateAccess, loadActor, openBoardAccess,
  postVisibleBinds, postVisibleSql, canSeePostRestrictions,
} from '../lib/boardAccess.js';
import {
  collectInlineImages, documentThumbnails, extractBoardDocumentText, hasMediaNode, normalizeBoardDocument, validateBoardDocument,
} from '../lib/boardDocument.js';
import { registerBoardFiles } from '../lib/boardFiles.js';
import { alimtalkNotify } from '../lib/alimtalk.js';

const bool = (v) => v === 1 || v === true;
const num = (v, fallback) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? fallback : Number(v));
const clamp = (v, fallback, min, max) => Math.min(Math.max(num(v, fallback), min), max);
const denied = (message) => fail(403, message, '42501');
const invalid = (message) => fail(400, message, '22023');
const todayUtc = () => new Date().toISOString().slice(0, 10);
const inHours = (hours) => new Date(Date.now() + hours * 3600e3).toISOString();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]{1,79}$/;
const CODE = /^[a-z0-9][a-z0-9_-]{1,59}$/;
const BOARD_TYPES = ['general', 'notice', 'files', 'anonymous', 'qna', 'gallery', 'project', 'department', 'free', 'custom', 'discussion'];
const REACTIONS = ['like', 'helpful', 'support'];
const likeEscape = (text) => `%${String(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// 전라남북사업부 배차일보 자동 잠금(202611030004). 계정 id 로 고정한다.
const DISPATCH_USERS = ['58530263-8e46-4fd3-b244-ceea4e7ca91f', 'e0ebd311-ee14-4b1f-80b4-a1cd586af3ab', 'a28bab09-7483-4969-9b71-b1a3bdcaca39', '3746c731-fe3b-46e6-9e06-5da4c088dc0f'];

// 위반 제약을 원본 PostgREST 메시지에 가깝게 알린다.
async function guard(promise, message) {
  try { return await promise; } catch (e) {
    if (/UNIQUE constraint failed/i.test(String(e?.message))) fail(409, message, '23505');
    if (/CHECK constraint failed|FOREIGN KEY constraint failed|NOT NULL constraint failed/i.test(String(e?.message))) fail(400, `${message.split(' ')[0]}_invalid`, '23514');
    throw e;
  }
}

const boardJson = (b) => ({ id: b.id, name: b.name, slug: b.slug, description: b.description, board_type: b.board_type, settings: b.settings });
const authorLine = (anonymous, name) => (anonymous ? '익명' : name ?? null);
const collapse = (text, max) => String(text ?? '').replace(/\s+/g, ' ').slice(0, max);

async function requireBoardBySlug(access, slug, action = 'list_read') {
  const board = await access.boardBySlug(slug);
  if (!board || !access.can(board.id, action)) denied('board_access_denied');
  return board;
}

// ---------- 목록·조회 ----------
rpc('get_my_visible_boards', async (ctx) => {
  const access = await openBoardAccess(ctx);
  const boards = await access.loadAll();
  const [groups, favorites, visits] = await Promise.all([
    all(ctx.env, 'SELECT id,name,sort_order FROM board_groups'),
    all(ctx.env, 'SELECT board_id FROM board_favorites WHERE user_id=?', access.userId),
    all(ctx.env, 'SELECT board_id,visited_at FROM board_recent_visits WHERE user_id=?', access.userId),
  ]);
  const groupOf = new Map(groups.map((g) => [g.id, g]));
  const favoriteSet = new Set(favorites.map((f) => f.board_id));
  const visitOf = new Map(visits.map((v) => [v.board_id, v.visited_at]));
  return boards
    .filter((b) => b.is_active && !b.archived_at && b.settings.show_in_sidebar !== false
      && access.can(b.id, 'sidebar_view') && access.can(b.id, 'list_read'))
    .sort((a, b) => {
      const ga = groupOf.get(a.group_id)?.sort_order ?? Infinity; const gb = groupOf.get(b.group_id)?.sort_order ?? Infinity;
      return (ga === gb ? 0 : ga < gb ? -1 : 1) || a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'ko');
    })
    .map((b) => ({
      id: b.id, group_id: b.group_id, group_name: groupOf.get(b.group_id)?.name ?? null, name: b.name, slug: b.slug,
      description: b.description, board_type: b.board_type, settings: b.settings, sort_order: b.sort_order,
      is_favorite: favoriteSet.has(b.id), last_visited_at: visitOf.get(b.id) ?? null,
    }));
});

// 목록을 볼 수 있는 활성 게시판 id (show_in_recent 로 더 좁힐 수 있다).
async function listableBoardIds(access, { requireRecent = false } = {}) {
  const boards = await access.loadAll();
  return boards
    .filter((b) => b.is_active && !b.archived_at && (!requireRecent || b.settings.show_in_recent !== false) && access.can(b.id, 'list_read'))
    .map((b) => b.id);
}

async function feed(ctx, access, boardIds, { where = '', binds = [], limit }) {
  if (!boardIds.length) return [];
  const rows = await all(ctx.env,
    `SELECT p.id,p.title,b.name AS board_name,b.slug AS board_slug,p.is_anonymous,pr.name AS author,p.comment_count,p.created_at
       FROM board_posts p JOIN boards b ON b.id=p.board_id LEFT JOIN profiles pr ON pr.id=p.author_user_id
      WHERE p.board_id IN (SELECT value FROM json_each(?)) AND p.status='published' AND p.deleted_at IS NULL
        AND ${postVisibleSql('p')} ${where}
      ORDER BY p.created_at DESC LIMIT ?`,
    JSON.stringify(boardIds), ...postVisibleBinds(access.userId), ...binds, limit);
  return rows.map((r) => ({
    id: r.id, title: r.title, board_name: r.board_name, board_slug: r.board_slug,
    author_name: authorLine(bool(r.is_anonymous), r.author), comment_count: r.comment_count, created_at: r.created_at,
  }));
}

rpc('get_my_recent_board_posts', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  return feed(ctx, access, await listableBoardIds(access, { requireRecent: true }), { where: 'AND COALESCE(p.exclude_from_recent,0)=0', limit: clamp(p.p_limit, 5, 1, 20) });
});

// 라이브 DB 에만 있던 함수(마이그레이션 파일 없음). 화면(SearchPage)이 쓰는 필드로 다시 만들었다: 제목·본문 검색, 최신순.
rpc('search_board_posts', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  const query = String(p.p_query ?? '').trim();
  if (!query) return [];
  const like = likeEscape(query);
  return feed(ctx, access, await listableBoardIds(access), {
    where: "AND (p.title LIKE ? ESCAPE '\\' OR p.content LIKE ? ESCAPE '\\')", binds: [like, like], limit: clamp(p.p_limit, 30, 1, 100),
  });
});

rpc('get_board_overview', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  const board = await requireBoardBySlug(access, p.p_slug);
  await run(ctx.env, 'INSERT OR REPLACE INTO board_recent_visits (board_id,user_id,visited_at) VALUES (?,?,?)', board.id, access.userId, nowIso());
  const categories = await all(ctx.env,
    'SELECT id,name,code FROM board_categories WHERE board_id=? AND is_active=1 ORDER BY sort_order,name', board.id);
  return {
    board: boardJson(board),
    permissions: {
      read: access.can(board.id, 'detail_read'), create: access.can(board.id, 'post_create'),
      comment: access.can(board.id, 'comment_create'), upload: access.can(board.id, 'attachment_upload'),
      notice: access.can(board.id, 'notice_manage'), pin: access.can(board.id, 'pin_manage'),
    },
    categories,
  };
});

rpc('get_board_posts', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  const board = await requireBoardBySlug(access, p.p_slug);
  const s = board.settings;
  const pageSize = clamp(s.page_size, 20, 5, 100);
  const page = Math.max(num(p.p_page, 1), 1);
  const search = s.search_enabled === false ? null : (String(p.p_search ?? '').trim() || null);
  const scope = ['title', 'author'].includes(String(p.p_scope ?? 'all').toLowerCase()) ? String(p.p_scope).toLowerCase() : 'all';
  const category = p.p_category || null;

  const binds = [board.id];
  let where = `p.board_id=? AND p.status='published' AND p.deleted_at IS NULL AND ${postVisibleSql('p')}`;
  binds.push(...postVisibleBinds(access.userId));
  if (category) { where += ' AND p.category_id=?'; binds.push(category); }
  if (search) {
    const like = likeEscape(search);
    if (scope === 'title') { where += " AND p.title LIKE ? ESCAPE '\\'"; binds.push(like); }
    else if (scope === 'author') { where += " AND (CASE WHEN p.is_anonymous=1 THEN '익명' ELSE pr.name END) LIKE ? ESCAPE '\\'"; binds.push(like); }
    else { where += " AND (p.title LIKE ? ESCAPE '\\' OR p.content LIKE ? ESCAPE '\\')"; binds.push(like, like); }
  }
  const from = `FROM board_posts p LEFT JOIN profiles pr ON pr.id=p.author_user_id LEFT JOIN board_categories c ON c.id=p.category_id`;
  // 글 번호: 게시판마다 오래된 글이 1번, 새 글일수록 커진다. 검색·탭과 상관없이 같은 글은 늘 같은 번호.
  // 이관된 글은 원래 작성 시각(post_prefix 'legacy-date:<초>')으로 줄 세운다.
  const dateKey = (a) => `CASE WHEN ${a}.post_prefix LIKE 'legacy-date:%' THEN strftime('%Y-%m-%dT%H:%M:%fZ', CAST(substr(${a}.post_prefix, 13) AS INTEGER), 'unixepoch') ELSE ${a}.created_at END`;
  const lastComment = '(SELECT MAX(cm.created_at) FROM board_comments cm WHERE cm.post_id=p.id AND cm.deleted_at IS NULL)';
  const sort = board.board_type === 'discussion' ? `COALESCE(${lastComment}, p.created_at) DESC, p.created_at DESC`
    : s.default_sort === 'popular' ? '(p.view_count + p.comment_count*3) DESC, p.created_at DESC'
      : s.default_sort === 'oldest' ? `${dateKey('p')} ASC` : `${dateKey('p')} DESC`;
  const postNo = `(SELECT COUNT(*) FROM board_posts q WHERE q.board_id=p.board_id AND q.status='published' AND q.deleted_at IS NULL
                     AND (${dateKey('q')} < ${dateKey('p')} OR (${dateKey('q')} = ${dateKey('p')} AND q.id <= p.id)))`;

  const [rows, total, locked] = await Promise.all([
    all(ctx.env,
      `SELECT p.id,p.title,p.post_prefix,c.name AS category,p.is_notice,p.is_important,p.is_pinned,p.view_count,p.comment_count,p.attachment_count,
              p.created_at,${lastComment} AS last_comment_at,substr(p.content,1,3000) AS excerpt_src,p.is_anonymous,pr.name AS author_name,
              (SELECT d.name FROM departments d WHERE d.id=pr.department_id) AS dept,
              (SELECT x.name FROM positions x WHERE x.id=pr.position_id) AS pos,
              (SELECT j.name FROM job_titles j WHERE j.id=pr.job_title_id) AS job,
              p.cover_attachment_id,p.thumb_inline_attachment_id,p.thumb_external_image_src,${postNo} AS post_no
         ${from} WHERE ${where} ORDER BY p.is_pinned DESC, ${sort} LIMIT ? OFFSET ?`, ...binds, pageSize, (page - 1) * pageSize),
    first(ctx.env, `SELECT COUNT(*) AS n ${from} WHERE ${where}`, ...binds),
    category ? canAccessCategory(ctx.env, access.userId, category).then((ok) => !ok) : Promise.resolve(false),
  ]);

  return {
    items: rows.map((r) => {
      const anon = bool(r.is_anonymous);
      return {
        id: r.id, post_no: r.post_no, title: r.title, prefix: r.post_prefix, category: r.category ?? null,
        is_notice: bool(r.is_notice), is_important: bool(r.is_important), is_pinned: bool(r.is_pinned),
        view_count: r.view_count, comment_count: r.comment_count, attachment_count: r.attachment_count,
        created_at: r.created_at, last_activity_at: r.last_comment_at ?? r.created_at,
        excerpt: collapse(r.excerpt_src, 180),
        author_name: authorLine(anon, r.author_name),
        author_department: anon ? null : r.dept, author_position: anon ? null : r.pos, author_job_title: anon ? null : r.job,
        cover_attachment_id: r.cover_attachment_id, inline_attachment_id: r.thumb_inline_attachment_id,
        external_image_src: r.thumb_external_image_src,
      };
    }),
    page, page_size: pageSize, total_count: total.n, category_locked: locked,
  };
});

// 홈 앨범 띠: 권한이 없으면 예외 대신 빈 배열.
rpc('get_album_highlights', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  const board = await access.boardBySlug(p.p_slug);
  if (!board || !access.can(board.id, 'list_read')) return [];
  const take = clamp(p.p_limit, 12, 1, 24);
  const rows = await all(ctx.env,
    `SELECT p.id,p.title,p.created_at,p.cover_attachment_id,p.thumb_inline_attachment_id,p.thumb_external_image_src,p.thumb_youtube_id
       FROM board_posts p WHERE p.board_id=? AND p.status='published' AND p.deleted_at IS NULL AND ${postVisibleSql('p')}
      ORDER BY p.created_at DESC LIMIT ?`, board.id, ...postVisibleBinds(access.userId), take);
  return rows.map((r) => ({
    id: r.id, title: r.title, created_at: r.created_at, cover_attachment_id: r.cover_attachment_id,
    inline_attachment_id: r.thumb_inline_attachment_id, external_image_src: r.thumb_external_image_src, youtube_id: r.thumb_youtube_id,
  }));
});

rpc('get_board_post', async (ctx, p) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  const post = await first(env, "SELECT * FROM board_posts WHERE id=? AND status<>'deleted' AND deleted_at IS NULL", p.p_post_id);
  if (post) await access.loadBoards([post.board_id]);
  if (!post || !access.can(post.board_id, 'detail_read') || !(await canSeePostRestrictions(env, access.userId, post.id))) denied('post_access_denied');
  if (!access.canSeeDraft(post)) denied('post_access_denied');

  const view = await run(env, 'INSERT OR IGNORE INTO board_post_views (post_id,user_id,viewed_on) VALUES (?,?,?)', post.id, access.userId, todayUtc());
  if (view.meta?.changes > 0) {
    await run(env, 'UPDATE board_posts SET view_count=view_count+1 WHERE id=?', post.id);
    post.view_count += 1;
  }
  const [author, comments, attachments] = await Promise.all([
    first(env,
      `SELECT pr.name,(SELECT d.name FROM departments d WHERE d.id=pr.department_id) AS dept,
              (SELECT x.name FROM positions x WHERE x.id=pr.position_id) AS pos,
              (SELECT j.name FROM job_titles j WHERE j.id=pr.job_title_id) AS job FROM profiles pr WHERE pr.id=?`, post.author_user_id),
    all(env,
      `SELECT c.*, cp.name AS author_name FROM board_comments c LEFT JOIN profiles cp ON cp.id=c.author_user_id
        WHERE c.post_id=? ORDER BY c.created_at`, post.id),
    all(env,
      `SELECT * FROM board_attachments WHERE post_id=? AND deleted_at IS NULL AND lifecycle_status='active'
        ORDER BY COALESCE(sort_order,2147483647), created_at`, post.id),
  ]);
  const anon = bool(post.is_anonymous);
  const canView = access.can(post.board_id, 'attachment_view');
  return {
    post: {
      id: post.id, board_id: post.board_id, category_id: post.category_id, title: post.title, content: post.content,
      content_document: parseJson(post.content_document, { type: 'doc', content: [{ type: 'paragraph' }] }),
      cover_attachment_id: post.cover_attachment_id, prefix: post.post_prefix, is_anonymous: anon,
      is_notice: bool(post.is_notice), is_important: bool(post.is_important), is_pinned: bool(post.is_pinned),
      exclude_from_recent: bool(post.exclude_from_recent),
      view_count: post.view_count, created_at: post.created_at, edited_at: post.edited_at,
      author_name: author ? authorLine(anon, author.name) : null,
      author_department: anon ? null : author?.dept ?? null, author_position: anon ? null : author?.pos ?? null,
      author_job_title: anon ? null : author?.job ?? null,
      can_edit: (post.author_user_id === access.userId && access.can(post.board_id, 'own_post_update')) || access.can(post.board_id, 'other_post_update'),
      can_delete: (post.author_user_id === access.userId && access.can(post.board_id, 'own_post_delete')) || access.can(post.board_id, 'other_post_delete'),
    },
    comments: comments.map((c) => ({
      id: c.id, parent_comment_id: c.parent_comment_id,
      content: c.deleted_at ? '삭제된 댓글입니다.' : c.content,
      author_name: c.deleted_at ? '' : authorLine(bool(c.is_anonymous), c.author_name), created_at: c.created_at,
      can_edit: !c.deleted_at && ((c.author_user_id === access.userId && access.can(c.board_id, 'own_comment_update')) || access.can(c.board_id, 'other_comment_update')),
      can_delete: !c.deleted_at && ((c.author_user_id === access.userId && access.can(c.board_id, 'own_comment_delete')) || access.can(c.board_id, 'other_comment_delete')),
    })),
    attachments: attachments
      .filter((a) => a.purpose === 'inline_image' || canView)
      .map((a) => ({
        id: a.id, original_name: a.original_name, mime_type: a.mime_type, file_size: a.file_size, purpose: a.purpose,
        alt_text: a.alt_text, caption: a.caption, alignment: a.alignment, display_size: a.display_size,
        display_width: a.display_width, sort_order: a.sort_order, image_width: a.image_width, image_height: a.image_height,
      })),
  };
});

// ---------- 글 쓰기 ----------
rpc('create_board_post_draft', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  await access.require(p.p_board_id, 'post_create', 'post_create_denied');
  const id = uuid();
  await run(ctx.env,
    "INSERT INTO board_posts (id,board_id,author_user_id,title,content,content_document,status) VALUES (?,?,?,'(제목 없음)','','{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}','draft')",
    id, p.p_board_id, access.userId);
  return id;
});

// trigger board_posts_enforce_feature_settings
function enforceFeatureSettings(settings, flags) {
  if (flags.is_notice && settings.allow_notices === false) denied('notices_disabled');
  if (flags.is_important && settings.allow_important === false) denied('important_posts_disabled');
  if (flags.is_pinned && settings.use_pinned === false) denied('pinned_posts_disabled');
}

async function requireActiveCategory(env, categoryId, boardId) {
  if (!categoryId) return;
  const row = await first(env, 'SELECT 1 AS ok FROM board_categories WHERE id=? AND board_id=? AND is_active=1', categoryId, boardId);
  if (!row) invalid('invalid_category');
}

// reconcile_board_inline_images: 본문이 가리키는 올린 그림만 active, 나머지는 24시간 뒤 정리 후보. 대표 이미지·첨부 개수를 맞춘다.
async function reconcileInlineImages(env, access, postId, doc, coverId) {
  const post = await first(env, 'SELECT * FROM board_posts WHERE id=?', postId);
  if (!post || !access.canEditPost(post)) denied('post_update_denied');
  normalizeBoardDocument(doc);
  validateBoardDocument(doc);
  const settings = access.board(post.board_id).settings;
  const images = collectInlineImages(doc);
  const ids = images.map((i) => i.attachment_id);
  if (ids.length) {
    const rows = await all(env,
      `SELECT id FROM board_attachments WHERE post_id=? AND board_id=? AND purpose='inline_image' AND deleted_at IS NULL
         AND lifecycle_status IN ('pending','active','cleanup_candidate') AND id IN (${placeholders(ids.length)})`, postId, post.board_id, ...ids);
    if (rows.length !== ids.length) denied('invalid_inline_attachment_reference');
  }
  if (ids.length > clamp(settings.max_inline_images, 20, 1, 20)) invalid('inline_image_count_exceeded');
  const maxTotal = clamp(settings.max_total_attachment_mb, 50, 1, 50) * 1048576;
  const keep = new Set(ids);
  const sizes = await all(env,
    `SELECT id,purpose,file_size FROM board_attachments WHERE post_id=? AND deleted_at IS NULL AND lifecycle_status<>'cleanup_candidate'`, postId);
  // 새로 active 로 살리는 그림(현재 cleanup_candidate)의 크기도 합계에 넣는다.
  const reviving = ids.length ? await all(env,
    `SELECT id,file_size FROM board_attachments WHERE post_id=? AND lifecycle_status='cleanup_candidate' AND deleted_at IS NULL AND id IN (${placeholders(ids.length)})`, postId, ...ids) : [];
  const total = sizes.filter((a) => a.purpose !== 'inline_image' || keep.has(a.id)).reduce((s, a) => s + a.file_size, 0)
    + reviving.reduce((s, a) => s + a.file_size, 0);
  if (total > maxTotal) invalid('attachment_total_size_exceeded');

  let cover = null;
  if (coverId) {
    if (!keep.has(coverId)) denied('invalid_gallery_cover');
    cover = coverId;
  } else if (access.board(post.board_id).board_type === 'gallery' && ids.length > 0) cover = ids[0];

  const statements = images.map((i) => stmt(env,
    `UPDATE board_attachments SET lifecycle_status='active', cleanup_after=NULL, removed_at=NULL, alt_text=?, caption=?, alignment=?,
       display_size=?, display_width=?, sort_order=? WHERE id=?`,
    i.alt_text, i.caption, i.alignment, i.display_size, i.display_width, i.sort_order, i.attachment_id));
  const removeKeep = ids.length ? ` AND id NOT IN (${placeholders(ids.length)})` : '';
  statements.push(stmt(env,
    `UPDATE board_attachments SET lifecycle_status='cleanup_candidate', cleanup_after=?, removed_at=?
      WHERE post_id=? AND purpose='inline_image' AND deleted_at IS NULL AND lifecycle_status<>'cleanup_candidate'${removeKeep}`,
    inHours(24), nowIso(), postId, ...ids));
  statements.push(stmt(env,
    `UPDATE board_posts SET cover_attachment_id=?,
       attachment_count=(SELECT COUNT(*) FROM board_attachments a WHERE a.post_id=? AND a.deleted_at IS NULL AND a.lifecycle_status='active')
      WHERE id=?`, cover, postId, postId));
  await batch(env, statements);
  return cover;
}

rpc('save_board_post', async (ctx, p) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  const status = p.p_status ?? 'published';
  if (!['draft', 'published'].includes(status)) invalid('invalid_post_status');
  let title = String(p.p_title ?? '').trim();
  if (title === '' && status === 'published') invalid('post_title_required');
  if (title === '') title = '(제목 없음)';
  if ([...title].length > 240) invalid('post_title_too_long');
  const doc = p.p_content_document;
  normalizeBoardDocument(doc);
  validateBoardDocument(doc);
  const plain = extractBoardDocumentText(doc);
  if (status === 'published' && plain.trim() === '' && !hasMediaNode(doc)) invalid('post_content_required');

  // 분류·글 열람 제한(202611030001/3): 잠긴 분류에는 쓰지도, 잠긴 글을 고치지도 못한다.
  const categoryId = p.p_category_id || null;
  if (!(await canAccessCategory(env, access.userId, categoryId))) denied('post_create_denied');
  let existing = null;
  if (p.p_post_id) {
    existing = await first(env, 'SELECT * FROM board_posts WHERE id=?', p.p_post_id);
    if (existing && !(await canAccessCategory(env, access.userId, existing.category_id))) denied('post_update_denied');
    if (existing && !(await canSeePostRestrictions(env, access.userId, existing.id))) denied('post_update_denied');
  }

  const prefix = String(p.p_post_prefix ?? '').trim() || null;
  const flags = { is_notice: bool(p.p_is_notice), is_important: bool(p.p_is_important), is_pinned: bool(p.p_is_pinned) };
  const anonymous = bool(p.p_is_anonymous);
  // 값을 안 보내면(옛 화면 등) 새 글은 게시판 기본값, 수정은 기존 값을 따른다.
  const excludeGiven = p.p_exclude_from_recent !== undefined && p.p_exclude_from_recent !== null;
  let excludeRecent = bool(p.p_exclude_from_recent) ? 1 : 0;
  const thumbs = documentThumbnails(doc);
  const now = nowIso();
  let postId;

  if (!p.p_post_id) {
    await access.require(p.p_board_id, 'post_create', 'post_create_denied');
    await requireActiveCategory(env, categoryId, p.p_board_id);
    const settings = access.board(p.p_board_id)?.settings ?? {};
    if (anonymous && settings.allow_anonymous !== true) denied('anonymous_not_allowed');
    if ((flags.is_notice || flags.is_important) && !access.can(p.p_board_id, 'notice_manage')) denied('notice_manage_denied');
    if (flags.is_pinned && !access.can(p.p_board_id, 'pin_manage')) denied('pin_manage_denied');
    enforceFeatureSettings(settings, flags);
    if (!excludeGiven) excludeRecent = settings.exclude_recent_default === true ? 1 : 0;
    postId = uuid();
    await guard(run(env,
      `INSERT INTO board_posts (id,board_id,category_id,author_user_id,title,content,content_document,post_prefix,is_anonymous,is_notice,is_important,is_pinned,
         status,published_at,thumb_inline_attachment_id,thumb_external_image_src,thumb_youtube_id,exclude_from_recent) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      postId, p.p_board_id, categoryId, access.userId, title, plain, JSON.stringify(doc), prefix, anonymous ? 1 : 0,
      flags.is_notice ? 1 : 0, flags.is_important ? 1 : 0, flags.is_pinned ? 1 : 0, status, status === 'published' ? now : null,
      thumbs.thumb_inline_attachment_id, thumbs.thumb_external_image_src, thumbs.thumb_youtube_id, excludeRecent), 'post_invalid');
  } else {
    if (!existing || existing.board_id !== p.p_board_id) denied('post_update_denied');
    await access.loadBoards([existing.board_id]);
    if (!access.canEditPost(existing)) denied('post_update_denied');
    await requireActiveCategory(env, categoryId, existing.board_id);
    const settings = access.board(existing.board_id).settings;
    if (anonymous && settings.allow_anonymous !== true) denied('anonymous_not_allowed');
    const notice = access.can(existing.board_id, 'notice_manage');
    const pin = access.can(existing.board_id, 'pin_manage');
    const next = {
      is_notice: notice ? flags.is_notice : bool(existing.is_notice),
      is_important: notice ? flags.is_important : bool(existing.is_important),
      is_pinned: pin ? flags.is_pinned : bool(existing.is_pinned),
    };
    enforceFeatureSettings(settings, next);
    if (!excludeGiven) excludeRecent = existing.exclude_from_recent ? 1 : 0;
    postId = existing.id;
    await guard(run(env,
      `UPDATE board_posts SET category_id=?,title=?,content=?,content_document=?,post_prefix=?,is_anonymous=?,is_notice=?,is_important=?,is_pinned=?,
         status=?,published_at=?,edited_at=?,updated_at=?,thumb_inline_attachment_id=?,thumb_external_image_src=?,thumb_youtube_id=?,exclude_from_recent=? WHERE id=?`,
      categoryId, title, plain, JSON.stringify(doc), prefix, anonymous ? 1 : 0, next.is_notice ? 1 : 0, next.is_important ? 1 : 0, next.is_pinned ? 1 : 0,
      status, status === 'published' ? (existing.published_at ?? now) : existing.published_at, now, now,
      thumbs.thumb_inline_attachment_id, thumbs.thumb_external_image_src, thumbs.thumb_youtube_id, excludeRecent, postId), 'post_invalid');
    if (existing.author_user_id !== access.userId) {
      const after = await first(env, 'SELECT * FROM board_posts WHERE id=?', postId);
      await audit(env, access.userId, 'board.post.admin_updated', 'board_post', postId, existing, after);
    }
  }
  await reconcileInlineImages(env, access, postId, doc, p.p_cover_attachment_id ?? null);
  if (title.includes('배차일보') && categoryId) {
    await run(env,
      `INSERT OR IGNORE INTO board_post_access (post_id,user_id)
       SELECT ?, pr.id FROM profiles pr WHERE pr.id IN (${placeholders(DISPATCH_USERS.length)})
         AND EXISTS (SELECT 1 FROM board_categories c JOIN boards b ON b.id=c.board_id WHERE c.id=? AND b.slug='general-work' AND c.name='전라남북사업부')`,
      postId, ...DISPATCH_USERS, categoryId);
  }
  // 공지 게시판 글(또는 공지로 지정한 글)을 처음 게시하면 볼 수 있는 전 직원에게 알림톡(제목만, '열기'로 글 화면).
  if (status === 'published' && (!existing || existing.status !== 'published')) {
    const job = notifyBoardPost(env, access, postId).catch((e) => console.error('board alimtalk', e?.message || e));
    if (ctx.execCtx?.waitUntil) ctx.execCtx.waitUntil(job);
  }
  return postId;
});

async function notifyBoardPost(env, access, postId) {
  const post = await first(env, 'SELECT id, board_id, title, is_notice, is_anonymous, author_user_id FROM board_posts WHERE id=?', postId);
  if (!post) return;
  await access.loadBoards([post.board_id]);
  const board = access.board(post.board_id);
  if (!board || !(board.board_type === 'notice' || post.is_notice)) return;
  // 분류·글 열람 제한까지 통과하는 승인 재직자.
  const users = await all(env,
    `SELECT pr.id, pr.department_id, pr.position_id, pr.job_title_id FROM profiles pr, board_posts bp
      WHERE bp.id=? AND pr.membership_status='approved' AND pr.employment_status<>'resigned' AND pr.id<>bp.author_user_id
        AND (bp.category_id IS NULL OR NOT EXISTS (SELECT 1 FROM board_category_access ca WHERE ca.category_id=bp.category_id)
             OR EXISTS (SELECT 1 FROM board_category_access ca WHERE ca.category_id=bp.category_id AND ca.user_id=pr.id))
        AND (NOT EXISTS (SELECT 1 FROM board_post_access pa WHERE pa.post_id=bp.id)
             OR EXISTS (SELECT 1 FROM board_post_access pa WHERE pa.post_id=bp.id AND pa.user_id=pr.id))`, postId);
  const [roleRows, managers, author] = await Promise.all([
    all(env, `SELECT ura.user_id, ura.role_code FROM user_role_assignments ura JOIN roles r ON r.code=ura.role_code
      WHERE ura.is_active=1 AND ura.revoked_at IS NULL ORDER BY r.sort_order`),
    all(env, 'SELECT user_id FROM board_managers WHERE board_id=?', board.id),
    first(env, "SELECT COALESCE(NULLIF(preferred_name,''),NULLIF(full_name,''),name) AS n FROM profiles WHERE id=?", post.author_user_id),
  ]);
  const roleOf = new Map();
  for (const r of roleRows) if (!roleOf.has(r.user_id)) roleOf.set(r.user_id, r.role_code);
  const managerIds = new Set(managers.map((m) => m.user_id));
  const rules = access.rulesOf(board.id);
  const ids = users.filter((u) => evaluateAccess({
    id: u.id, approved: true, role: roleOf.get(u.id) ?? null, department_id: u.department_id, position_id: u.position_id,
    job_title_id: u.job_title_id, managedBoardIds: managerIds.has(u.id) ? new Set([board.id]) : new Set(),
  }, board, rules, 'detail_read')).map((u) => u.id);
  await alimtalkNotify(env, {
    userIds: ids, kind: '공지', guide: `재경솔루션 공지글이 등록되었습니다. (${board.name})`, title: post.title,
    sender: post.is_anonymous ? '익명' : author?.n, path: `boards/${board.slug}/posts/${post.id}`,
    channel: 'board', ref: post.id, actorId: post.author_user_id,
  });
}

rpc('delete_board_post', async (ctx, p) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  const post = await first(env, 'SELECT * FROM board_posts WHERE id=?', p.p_post_id);
  if (post) await access.loadBoards([post.board_id]);
  if (!post || !access.canDeletePost(post)) denied('post_delete_denied');
  const now = nowIso();
  await batch(env, [
    stmt(env, "UPDATE board_posts SET status='deleted',deleted_at=?,updated_at=?,cover_attachment_id=NULL WHERE id=?", now, now, post.id),
    stmt(env, `UPDATE board_attachments SET lifecycle_status='cleanup_candidate',cleanup_after=?,removed_at=?
                WHERE post_id=? AND deleted_at IS NULL AND lifecycle_status<>'cleanup_candidate'`, inHours(24), now, post.id),
  ]);
  if (post.author_user_id !== access.userId) {
    await audit(env, access.userId, 'board.post.admin_deleted', 'board_post', post.id, post, { status: 'deleted', deleted_at: now });
  }
});

rpc('delete_board_attachment', async (ctx, p) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  const a = await first(env, 'SELECT * FROM board_attachments WHERE id=? AND deleted_at IS NULL', p.p_attachment_id);
  const post = a?.post_id ? await first(env, 'SELECT * FROM board_posts WHERE id=?', a.post_id) : null;
  if (post) await access.loadBoards([post.board_id]);
  if (!a || !post || !access.canEditPost(post)) denied('attachment_delete_denied');
  const now = nowIso();
  await batch(env, [
    stmt(env, "UPDATE board_attachments SET lifecycle_status='cleanup_candidate',cleanup_after=?,removed_at=? WHERE id=?", inHours(24), now, a.id),
    stmt(env, `UPDATE board_posts SET cover_attachment_id=CASE WHEN cover_attachment_id=? THEN NULL ELSE cover_attachment_id END,
         attachment_count=(SELECT COUNT(*) FROM board_attachments x WHERE x.post_id=? AND x.deleted_at IS NULL AND x.lifecycle_status='active') WHERE id=?`, a.id, post.id, post.id),
  ]);
});

// ---------- 댓글 · 반응 · 즐겨찾기 ----------
rpc('save_board_comment', async (ctx, p) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  const content = String(p.p_content ?? '').trim();
  const length = [...content].length;
  if (length < 1 || length > 5000) invalid('comment_content_invalid');
  const post = await first(env, 'SELECT * FROM board_posts WHERE id=?', p.p_post_id);
  // 분류·글 열람 제한(202611030001/3)
  if (post && !(await canSeePostRestrictions(env, access.userId, post.id))) denied('comment_create_denied');

  if (!p.p_comment_id) {
    if (post) await access.loadBoards([post.board_id]);
    if (!post || post.deleted_at || !access.can(post.board_id, 'comment_create')) denied('comment_create_denied');
    const settings = access.board(post.board_id).settings;
    if (settings.allow_comments === false) denied('comments_disabled');
    if (p.p_parent_comment_id) {
      const parent = settings.allow_replies === false ? null
        : await first(env, 'SELECT 1 AS ok FROM board_comments WHERE id=? AND post_id=?', p.p_parent_comment_id, post.id);
      if (!parent) invalid('invalid_reply');
    }
    if (bool(p.p_is_anonymous) && settings.allow_anonymous !== true) denied('anonymous_not_allowed');
    const id = uuid();
    await batch(env, [
      stmt(env, 'INSERT INTO board_comments (id,board_id,post_id,parent_comment_id,author_user_id,content,is_anonymous) VALUES (?,?,?,?,?,?,?)',
        id, post.board_id, post.id, p.p_parent_comment_id ?? null, access.userId, content, bool(p.p_is_anonymous) ? 1 : 0),
      stmt(env, 'UPDATE board_posts SET comment_count=comment_count+1 WHERE id=?', post.id),
    ]);
    return id;
  }
  const comment = await first(env, 'SELECT * FROM board_comments WHERE id=?', p.p_comment_id);
  if (comment) await access.loadBoards([comment.board_id]);
  if (!comment || !access.canEditComment(comment)) denied('comment_update_denied');
  await run(env, 'UPDATE board_comments SET content=?,updated_at=? WHERE id=?', content, nowIso(), comment.id);
  return comment.id;
});

rpc('delete_board_comment', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  const comment = await first(ctx.env, 'SELECT * FROM board_comments WHERE id=?', p.p_comment_id);
  if (comment) await access.loadBoards([comment.board_id]);
  // 원본은 이미 지운 댓글을 다시 지우는 것도 막지 않는다(결과 동일).
  if (!comment || !(
    (comment.author_user_id === access.userId && access.can(comment.board_id, 'own_comment_delete')) || access.can(comment.board_id, 'other_comment_delete'))) denied('comment_delete_denied');
  await run(ctx.env, 'UPDATE board_comments SET deleted_at=COALESCE(deleted_at,?) WHERE id=?', nowIso(), comment.id);
});

async function reactionSummary(env, postId, userId) {
  const [counts, mine] = await Promise.all([
    all(env, 'SELECT reaction_type,COUNT(*) AS total FROM board_reactions WHERE post_id=? GROUP BY reaction_type', postId),
    all(env, 'SELECT reaction_type FROM board_reactions WHERE post_id=? AND user_id=? ORDER BY reaction_type', postId, userId),
  ]);
  return { counts: Object.fromEntries(counts.map((c) => [c.reaction_type, c.total])), mine: mine.map((m) => m.reaction_type) };
}

async function reactablePost(ctx, access, postId) {
  const post = await first(ctx.env,
    `SELECT p.* FROM board_posts p WHERE p.id=? AND p.status='published' AND p.deleted_at IS NULL AND ${postVisibleSql('p')}`,
    postId, ...postVisibleBinds(access.userId));
  if (post) await access.loadBoards([post.board_id]);
  return post;
}

rpc('get_board_reactions', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  const post = await reactablePost(ctx, access, p.p_post_id);
  if (!post || !access.can(post.board_id, 'detail_read')) denied('post_access_denied');
  return reactionSummary(ctx.env, post.id, access.userId);
});

rpc('toggle_board_reaction', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  const post = await reactablePost(ctx, access, p.p_post_id);
  const type = p.p_reaction_type ?? 'like';
  if (!post || !access.can(post.board_id, 'detail_read') || access.board(post.board_id).settings.allow_reactions !== true) denied('reaction_denied');
  if (!REACTIONS.includes(type)) invalid('invalid_reaction');
  const removed = await run(ctx.env, 'DELETE FROM board_reactions WHERE post_id=? AND user_id=? AND reaction_type=?', post.id, access.userId, type);
  if (!(removed.meta?.changes > 0)) {
    await run(ctx.env, 'INSERT OR IGNORE INTO board_reactions (id,board_id,post_id,user_id,reaction_type) VALUES (?,?,?,?,?)',
      uuid(), post.board_id, post.id, access.userId, type);
  }
  return reactionSummary(ctx.env, post.id, access.userId);
});

rpc('toggle_board_favorite', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  await access.require(p.p_board_id, 'sidebar_view');
  const removed = await run(ctx.env, 'DELETE FROM board_favorites WHERE board_id=? AND user_id=?', p.p_board_id, access.userId);
  if (removed.meta?.changes > 0) return false;
  await run(ctx.env, 'INSERT OR IGNORE INTO board_favorites (board_id,user_id) VALUES (?,?)', p.p_board_id, access.userId);
  return true;
});

// ---------- 관리자 ----------
const groupRow = (g) => ({ ...g, is_system: bool(g.is_system), is_active: bool(g.is_active) });
const boardRow = (b) => ({ ...b, settings: parseJson(b.settings, {}), is_active: bool(b.is_active) });
const categoryRow = (c) => ({ ...c, is_active: bool(c.is_active) });

rpc('get_board_admin_catalog', async (ctx) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  if (!access.isMembershipAdmin) denied('membership_admin_required');
  await access.loadAll();
  const sup = access.isSuperAdmin;
  const manager = (id) => access.actor.managedBoardIds.has(id);
  const [groups, boardRows, categories, rules, managers, users] = await Promise.all([
    all(env, 'SELECT * FROM board_groups ORDER BY sort_order,name'),
    all(env, 'SELECT * FROM boards ORDER BY sort_order,name'),
    all(env, 'SELECT * FROM board_categories ORDER BY sort_order,name'),
    all(env, 'SELECT * FROM board_permission_rules ORDER BY created_at'),
    all(env, 'SELECT * FROM board_managers ORDER BY assigned_at'),
    all(env, "SELECT id,name,email FROM profiles WHERE membership_status='approved' ORDER BY name"),
  ]);
  const by = (action) => new Set(boardRows.filter((b) => sup || manager(b.id) || access.can(b.id, action)).map((b) => b.id));
  const setting = by('board_setting_manage'); const cat = by('category_manage'); const perm = by('permission_manage');
  return {
    groups: groups.map(groupRow),
    boards: boardRows.filter((b) => setting.has(b.id)).map(boardRow),
    categories: categories.filter((c) => cat.has(c.board_id)).map(categoryRow),
    rules: rules.filter((r) => perm.has(r.board_id)),
    managers: managers.filter((m) => sup || m.user_id === access.userId || perm.has(m.board_id)),
    users,
  };
});

rpc('manage_board_group', async (ctx, p) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  if (!access.isSuperAdmin) denied('super_admin_required');
  const g = p.p_group ?? {};
  const name = String(g.name ?? ''); const code = String(g.code ?? '');
  if (name.length < 1 || name.length > 120 || !CODE.test(code)) invalid('board_group_invalid');
  const fields = [name, code, g.description ?? null, num(g.sort_order, 0), g.is_active === false ? 0 : 1];
  let id = g.id || null;
  let before = null;
  if (!id) {
    id = uuid();
    await guard(run(env, 'INSERT INTO board_groups (id,name,code,description,sort_order,is_active) VALUES (?,?,?,?,?,?)', id, ...fields), 'duplicate key value violates unique constraint "board_groups_code_key"');
  } else {
    before = await first(env, 'SELECT * FROM board_groups WHERE id=?', id);
    if (!before) fail(404, 'board_group_not_found', 'P0002');
    await guard(run(env, 'UPDATE board_groups SET name=?,code=?,description=?,sort_order=?,is_active=?,archived_at=?,updated_at=? WHERE id=?',
      ...fields, g.archived === true ? nowIso() : null, nowIso(), id), 'duplicate key value violates unique constraint "board_groups_code_key"');
  }
  await audit(env, access.userId, before ? 'board_group.updated' : 'board_group.created', 'board_group', id, before, await first(env, 'SELECT * FROM board_groups WHERE id=?', id));
  return id;
});

function normalizeSettings(kind, given) {
  let settings = {
    show_in_sidebar: true, allow_comments: true, allow_replies: true, allow_attachments: true, allow_images: true, allow_anonymous: false,
    allow_reactions: true, allow_notices: true, allow_important: true, show_views: true, show_author_department: true, show_author_position: false,
    show_author_job_title: true, show_post_number: true, search_enabled: true, use_prefix: false, use_pinned: true, page_size: 20, default_sort: 'latest',
    max_file_size_mb: 20, max_inline_image_size_mb: 10, max_inline_images: 20, max_total_attachment_mb: 50, preserve_image_originals: false,
    ...(given && typeof given === 'object' ? given : {}),
  };
  if (kind === 'gallery') settings = { ...settings, allow_images: true };
  else if (kind === 'discussion') settings = { ...settings, allow_comments: true, allow_replies: true, allow_reactions: true, default_sort: 'activity' };
  return settings;
}

rpc('manage_board', async (ctx, p) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  if (!access.isMembershipAdmin) denied('membership_admin_required');
  const rules = p.p_rules ?? [];
  if (!Array.isArray(rules)) invalid('invalid_board_rules');
  const has = (action) => rules.some((r) => r.action === action && r.effect === 'allow');
  if (!has('sidebar_view') || !has('list_read') || !has('detail_read')) invalid('board_read_permission_required');
  const b = p.p_board ?? {};
  const kind = b.board_type || 'free';
  if (!BOARD_TYPES.includes(kind)) invalid('invalid_board_type');
  const settings = normalizeSettings(kind, b.settings);
  const name = String(b.name ?? '').trim(); const slug = String(b.slug ?? '').trim().toLowerCase();
  if (name.length < 1 || name.length > 120) invalid('invalid_board_name');
  if (!SLUG.test(slug)) invalid('invalid_board_slug');
  for (const r of rules) {
    if (!BOARD_ACTIONS.includes(r.action) || !['allow', 'deny'].includes(r.effect)) invalid('invalid_board_rules');
    const noTarget = ['all', 'board_manager', 'author'].includes(r.target_type);
    if (!['all', 'role', 'department', 'position', 'job_title', 'user', 'board_manager', 'author'].includes(r.target_type)
      || (noTarget && r.target_id) || (!noTarget && !r.target_id)
      || (r.target_type === 'author' && !['own_post_update', 'own_post_delete', 'own_comment_update', 'own_comment_delete'].includes(r.action))) invalid('invalid_board_rules');
  }
  const categories = Array.isArray(p.p_categories) ? p.p_categories : [];
  for (const c of categories) {
    if (String(c.name ?? '').trim().length < 1 || String(c.name).trim().length > 80 || !CODE.test(String(c.code ?? '').trim().toLowerCase())) invalid('invalid_board_category');
  }
  const managerIds = (Array.isArray(p.p_managers) ? p.p_managers : []).map(String);
  if (managerIds.some((id) => !UUID.test(id))) invalid('invalid_board_managers');

  let id = b.id || null;
  const before = id ? await first(env, 'SELECT * FROM boards WHERE id=?', id) : null;
  if (id && !before) fail(404, 'board_not_found', 'P0002');
  if (before) {
    await access.loadBoards([id]);
    // 권한 판단은 저장 전(기존) 규칙으로 한다 — 이번 호출이 자기 권한을 스스로 늘려 통과하지 못하게.
    if (!access.isSuperAdmin && !access.actor.managedBoardIds.has(id) && !access.can(id, 'board_setting_manage')) denied('board_manage_denied');
    if (!(access.isSuperAdmin || access.can(id, 'permission_manage'))) denied('permission_manage_denied');
  } else id = uuid();

  const now = nowIso();
  const categoryIds = [];
  const statements = [];
  if (before) {
    statements.push(stmt(env,
      `UPDATE boards SET group_id=?,name=?,slug=?,description=?,board_type=?,settings=?,sort_order=?,is_active=?,archived_at=?,updated_at=? WHERE id=?`,
      b.group_id || null, name, slug, String(b.description ?? '').trim() || null, kind, JSON.stringify(settings), num(b.sort_order, 0),
      b.is_active === false ? 0 : 1, b.archived === true ? (before.archived_at ?? now) : null, now, id));
  } else {
    statements.push(stmt(env,
      'INSERT INTO boards (id,group_id,name,slug,description,board_type,settings,sort_order,is_active,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, b.group_id || null, name, slug, String(b.description ?? '').trim() || null, kind, JSON.stringify(settings), num(b.sort_order, 0),
      b.is_active === false ? 0 : 1, access.userId));
  }
  statements.push(stmt(env, 'DELETE FROM board_permission_rules WHERE board_id=?', id));
  for (const r of rules) {
    statements.push(stmt(env, 'INSERT INTO board_permission_rules (id,board_id,action,target_type,target_id,effect,created_by) VALUES (?,?,?,?,?,?,?)',
      uuid(), id, r.action, r.target_type, r.target_id || null, r.effect, access.userId));
  }
  const existingCategories = before ? new Set((await all(env, 'SELECT id FROM board_categories WHERE board_id=?', id)).map((c) => c.id)) : new Set();
  for (const c of categories) {
    const cid = c.id && existingCategories.has(c.id) ? c.id : uuid();
    const row = [String(c.name).trim(), String(c.code).trim().toLowerCase(), num(c.sort_order, 0), c.is_active === false ? 0 : 1];
    statements.push(cid === c.id
      ? stmt(env, 'UPDATE board_categories SET name=?,code=?,sort_order=?,is_active=?,updated_at=? WHERE id=?', ...row, now, cid)
      : stmt(env, 'INSERT INTO board_categories (id,board_id,name,code,sort_order,is_active) VALUES (?,?,?,?,?,?)', cid, id, ...row));
    categoryIds.push(cid);
  }
  statements.push(stmt(env,
    `UPDATE board_categories SET is_active=0 WHERE board_id=?${categoryIds.length ? ` AND id NOT IN (${placeholders(categoryIds.length)})` : ''}`, id, ...categoryIds));
  statements.push(stmt(env, 'DELETE FROM board_managers WHERE board_id=?', id));
  for (const userId of new Set(managerIds)) {
    statements.push(stmt(env, 'INSERT INTO board_managers (board_id,user_id,assigned_by) VALUES (?,?,?)', id, userId, access.userId));
  }
  await guard(batch(env, statements), 'duplicate key value violates unique constraint "boards_slug_key"');
  const after = await first(env, 'SELECT * FROM boards WHERE id=?', id);
  await audit(env, access.userId, !before ? 'board.created' : after.archived_at ? 'board.archived' : 'board.updated', 'board', id, before, after);
  return id;
});

rpc('preview_board_permissions', async (ctx, p) => {
  const access = await openBoardAccess(ctx);
  if (!access.isMembershipAdmin) denied('membership_admin_required');
  await access.loadBoards([p.p_board_id]);
  const board = access.board(p.p_board_id);
  const target = await loadActor(ctx.env, p.p_user_id);
  const rules = access.rulesOf(p.p_board_id);
  return Object.fromEntries(BOARD_ACTIONS.map((action) => [action, evaluateAccess(target, board, rules, action)]));
});

rpc('delete_or_archive_board', async (ctx, p) => {
  const { env } = ctx;
  const access = await openBoardAccess(ctx);
  await access.loadBoards([p.p_board_id]);
  if (!access.isSuperAdmin && !access.can(p.p_board_id, 'board_delete')) denied('board_delete_denied');
  const usage = await first(env,
    'SELECT EXISTS(SELECT 1 FROM board_posts WHERE board_id=?1) OR EXISTS(SELECT 1 FROM board_attachments WHERE board_id=?1) AS used', p.p_board_id);
  const used = bool(usage.used);
  if (used) await run(env, 'UPDATE boards SET archived_at=COALESCE(archived_at,?),is_active=0 WHERE id=?', nowIso(), p.p_board_id);
  else await run(env, 'DELETE FROM boards WHERE id=?', p.p_board_id);
  await audit(env, access.userId, used ? 'board.archived_for_usage' : 'board.deleted', 'board', p.p_board_id, null, null, { has_usage: used });
  return used ? 'archived' : 'deleted';
});

// 이관·정리 시 쓰는 내부 도구 이름 표기용(rpc 로 노출하지 않는다): register_inline_board_image 는 api/lib/boardFiles.js 의
// uploadInlineBoardImage, collect/select/finalize_board_attachment_cleanup 은 같은 파일의 collectCleanupTargets/selectCleanupTargets/finalizeCleanup.
export function register(router) {
  registerBoardFiles(router);
}

