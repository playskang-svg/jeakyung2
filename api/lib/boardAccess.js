// 게시판 권한 — 원본 SQL(evaluate_board_access / board_target_matches / can_access_board /
// can_user_edit_board_post_for_attachment / can_access_board_category / can_access_board_post)의 서버 코드 이식.
// 순수 함수(evaluateAccess 등)는 DB 없이 테스트한다. DB 를 읽는 부분은 BoardAccess 한 곳에 모았다.
// 핸들러는 클라이언트가 보낸 사용자 id 를 쓰지 않고 항상 requireUser 의 사용자로 BoardAccess 를 연다.
import { all, first, parseJson, placeholders } from './db.js';
import { fail } from './http.js';
import { getEffectiveRole, requireUser, roleAtLeast } from './auth.js';

export const BOARD_ACTIONS = Object.freeze([
  'sidebar_view', 'list_read', 'detail_read', 'post_create', 'own_post_update', 'own_post_delete',
  'other_post_update', 'other_post_delete', 'comment_create', 'own_comment_update', 'own_comment_delete',
  'other_comment_update', 'other_comment_delete', 'attachment_view', 'attachment_download', 'attachment_upload',
  'notice_manage', 'pin_manage', 'category_manage', 'permission_manage', 'board_setting_manage',
  'archive_manage', 'board_delete',
]);

export const RULE_TARGET_TYPES = Object.freeze(['all', 'role', 'department', 'position', 'job_title', 'user', 'board_manager', 'author']);

// actor: { id, approved, role, department_id, position_id, job_title_id, managedBoardIds:Set }
// board: { id, is_active, archived_at } / rule: { action, target_type, target_id, effect }

// board_target_matches. 'role' 은 보유 역할 중 최상위 하나(유효 역할)와의 일치다(원본 user_has_active_role).
export function targetMatches(rule, actor, boardId) {
  switch (rule.target_type) {
    case 'all': return true;
    case 'user': return rule.target_id === actor.id;
    case 'role': return actor.role != null && rule.target_id === actor.role;
    case 'department': return actor.department_id != null && rule.target_id === actor.department_id;
    case 'position': return actor.position_id != null && rule.target_id === actor.position_id;
    case 'job_title': return actor.job_title_id != null && rule.target_id === actor.job_title_id;
    case 'board_manager': return actor.managedBoardIds.has(boardId);
    case 'author': return true; // own_* 동작에만 허용되는 규칙. 작성자 확인은 호출자가 한다.
    default: return false;
  }
}

// evaluate_board_access: 승인·재직자 AND (최고 관리자 OR (게시판 활성 AND allow 규칙 일치 AND deny 규칙 불일치)).
export function evaluateAccess(actor, board, rules, action) {
  if (!actor || !actor.approved) return false;
  if (actor.role === 'super_admin') return true;
  if (!board || !board.is_active || board.archived_at) return false;
  let allowed = false;
  for (const rule of rules) {
    if (rule.action !== action || !targetMatches(rule, actor, board.id)) continue;
    if (rule.effect === 'deny') return false;
    if (rule.effect === 'allow') allowed = true;
  }
  return allowed;
}

// can_user_edit_board_post_for_attachment: 작성자(own_post_update 또는 초안이면 post_create) 또는 other_post_update.
export function canEditPost(actor, board, rules, post) {
  if (!post || post.deleted_at || post.status === 'deleted') return false;
  const can = (action) => evaluateAccess(actor, board, rules, action);
  if (post.author_user_id === actor.id && (can('own_post_update') || (post.status === 'draft' && can('post_create')))) return true;
  return can('other_post_update');
}

export function canDeletePost(actor, board, rules, post) {
  const can = (action) => evaluateAccess(actor, board, rules, action);
  return (post.author_user_id === actor.id && can('own_post_delete')) || can('other_post_delete');
}

export function canEditComment(actor, board, rules, comment) {
  if (comment.deleted_at) return false;
  const can = (action) => evaluateAccess(actor, board, rules, action);
  return (comment.author_user_id === actor.id && can('own_comment_update')) || can('other_comment_update');
}

export function canDeleteComment(actor, board, rules, comment) {
  if (comment.deleted_at) return false;
  const can = (action) => evaluateAccess(actor, board, rules, action);
  return (comment.author_user_id === actor.id && can('own_comment_delete')) || can('other_comment_delete');
}

// 초안은 작성자 또는 other_post_update 권한자만 본다(get_board_post / 첨부 읽기 공통).
export function canSeeDraft(actor, board, rules, post) {
  return post.status !== 'draft' || post.author_user_id === actor.id || evaluateAccess(actor, board, rules, 'other_post_update');
}

// can_access_board_category AND can_access_board_post 를 SQL 조건으로. 사용자 id 바인딩 4개가 필요하다: ...postVisibleBinds(userId).
// 목록에 한 줄도 없으면 제한 없음, 한 줄이라도 있으면 그 사람들만.
export const postVisibleSql = (alias = 'p') =>
  `(${alias}.category_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM board_category_access ca WHERE ca.category_id=${alias}.category_id)
     OR EXISTS (SELECT 1 FROM board_category_access ca WHERE ca.category_id=${alias}.category_id AND ca.user_id=?))
   AND (NOT EXISTS (SELECT 1 FROM board_post_access pa WHERE pa.post_id=${alias}.id)
     OR EXISTS (SELECT 1 FROM board_post_access pa WHERE pa.post_id=${alias}.id AND pa.user_id=?))`;
export const postVisibleBinds = (userId) => [userId, userId];

export async function canSeePostRestrictions(env, userId, postId) {
  const row = await first(env, `SELECT 1 AS ok FROM board_posts p WHERE p.id=? AND ${postVisibleSql('p')}`, postId, ...postVisibleBinds(userId));
  return Boolean(row);
}

export async function canAccessCategory(env, userId, categoryId) {
  if (!categoryId) return true;
  const row = await first(env,
    `SELECT NOT EXISTS (SELECT 1 FROM board_category_access WHERE category_id=?1)
         OR EXISTS (SELECT 1 FROM board_category_access WHERE category_id=?1 AND user_id=?2) AS ok`, categoryId, userId);
  return Boolean(row?.ok);
}

export const normalizeBoardRow = (row) => (row ? {
  ...row,
  settings: parseJson(row.settings, {}),
  is_active: row.is_active ? 1 : 0,
} : row);

const CHUNK = 80;
const chunks = (list) => { const out = []; for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK)); return out; };

export async function loadActor(env, userId) {
  const [profile, role, managed] = await Promise.all([
    first(env, 'SELECT * FROM profiles WHERE id=?', userId),
    getEffectiveRole(env, userId),
    all(env, 'SELECT board_id FROM board_managers WHERE user_id=?', userId),
  ]);
  const approved = Boolean(profile) && profile.membership_status === 'approved' && profile.employment_status !== 'resigned';
  return {
    id: userId,
    approved,
    role: approved ? role : null,
    department_id: profile?.department_id ?? null,
    position_id: profile?.position_id ?? null,
    job_title_id: profile?.job_title_id ?? null,
    managedBoardIds: new Set(managed.map((m) => m.board_id)),
  };
}

export class BoardAccess {
  constructor(env, actor) {
    this.env = env;
    this.actor = actor;
    this.boards = new Map();      // id → board row
    this.rules = new Map();       // board id → rules[]
  }

  get userId() { return this.actor.id; }
  get isSuperAdmin() { return this.actor.approved && this.actor.role === 'super_admin'; }
  // is_membership_admin(): 승인 회원 AND 관리자 이상.
  get isMembershipAdmin() { return this.actor.approved && roleAtLeast(this.actor.role, 'admin'); }

  async loadBoards(ids) {
    const missing = [...new Set(ids)].filter((id) => id && !this.boards.has(id));
    for (const part of chunks(missing)) {
      const ph = placeholders(part.length);
      const [boards, rules] = await Promise.all([
        all(this.env, `SELECT * FROM boards WHERE id IN (${ph})`, ...part),
        all(this.env, `SELECT board_id, action, target_type, target_id, effect FROM board_permission_rules WHERE board_id IN (${ph})`, ...part),
      ]);
      this.#store(part, boards, rules);
    }
  }

  async loadAll() {
    const [boards, rules] = await Promise.all([
      all(this.env, 'SELECT * FROM boards'),
      all(this.env, 'SELECT board_id, action, target_type, target_id, effect FROM board_permission_rules'),
    ]);
    this.#store(boards.map((b) => b.id), boards, rules);
    return [...this.boards.values()];
  }

  async boardBySlug(slug) {
    const row = await first(this.env, 'SELECT * FROM boards WHERE slug=?', slug);
    if (!row) return null;
    await this.loadBoards([row.id]);
    return this.boards.get(row.id);
  }

  #store(ids, boards, rules) {
    for (const id of ids) this.rules.set(id, []);
    for (const board of boards) this.boards.set(board.id, normalizeBoardRow(board));
    for (const rule of rules) this.rules.get(rule.board_id)?.push(rule);
  }

  board(id) { return this.boards.get(id) ?? null; }
  rulesOf(id) { return this.rules.get(id) ?? []; }

  // can_access_board. loadBoards 로 먼저 읽어 둔 게시판에 대해 동기로 답한다.
  can(boardId, action) { return evaluateAccess(this.actor, this.board(boardId), this.rulesOf(boardId), action); }

  async canLoad(boardId, action) { await this.loadBoards([boardId]); return this.can(boardId, action); }

  async require(boardId, action, message = 'board_access_denied') {
    if (!(await this.canLoad(boardId, action))) fail(403, message, '42501');
  }

  canEditPost(post) { return canEditPost(this.actor, this.board(post.board_id), this.rulesOf(post.board_id), post); }
  canDeletePost(post) { return canDeletePost(this.actor, this.board(post.board_id), this.rulesOf(post.board_id), post); }
  canEditComment(c) { return canEditComment(this.actor, this.board(c.board_id), this.rulesOf(c.board_id), c); }
  canDeleteComment(c) { return canDeleteComment(this.actor, this.board(c.board_id), this.rulesOf(c.board_id), c); }
  canSeeDraft(post) { return canSeeDraft(this.actor, this.board(post.board_id), this.rulesOf(post.board_id), post); }
}

// 로그인한 사용자 기준으로 요청당 한 번만 연다. 미승인·퇴사자는 actor.approved=false 라 모든 can() 이 false 다.
export async function openBoardAccess(ctx) {
  if (ctx._boardAccess) return ctx._boardAccess;
  const user = await requireUser(ctx);
  ctx._boardAccess = new BoardAccess(ctx.env, await loadActor(ctx.env, user.id));
  return ctx._boardAccess;
}

// 로그인했을 수도 있는 호출(공개 팝업 등). 비로그인이면 null.
export async function openOptionalBoardAccess(ctx) {
  if (ctx._boardAccess) return ctx._boardAccess;
  const user = await ctx.user();
  if (!user) return null;
  return openBoardAccess(ctx);
}
