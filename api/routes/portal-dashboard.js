// portal: 대시보드 위젯(내 화면·관리자 카탈로그) + 대시보드 '페이지' 박스의 버튼(quick_links).
// 원본: 202607310001, 202608310004, 202609020012/13. 권한 규칙은 원본 SQL 함수 내부 검사를 그대로 서버에서 강제한다.
import { rpc } from '../lib/rpc.js';
import { all, first, run, batch, stmt, uuid, nowIso, parseJson, bool, placeholders } from '../lib/db.js';
import { fail } from '../lib/http.js';
import { requireUser, requireMember, requireRole, getEffectiveRole, audit } from '../lib/auth.js';
import { openBoardAccess, postVisibleSql, postVisibleBinds } from '../lib/boardAccess.js';
import { bad, missing, toBool, toInt, toUuid, nullIfEmpty, trimmed, memberOrNull } from '../lib/portalUtil.js';

const WIDGET_TYPES = ['notices', 'approval_status', 'today_schedule', 'week_schedule', 'recent_posts', 'mail_link', 'quick_links', 'emergency_alert', 'custom_link', 'custom_notice', 'button_box'];
const WIDGET_SIZES = ['small', 'medium', 'large', 'full'];
const TARGET_TYPES = ['all', 'role', 'department', 'position', 'job_title', 'user'];

const widgetOut = (w) => ({
  ...w,
  configuration: parseJson(w.configuration, {}),
  is_required: !!w.is_required,
  allow_user_hide: !!w.allow_user_hide,
  allow_user_reorder: !!w.allow_user_reorder,
  is_active: !!w.is_active,
});

// dashboard_target_matches: 역할은 '보유 역할 중 가장 높은 것'(유효 역할)과 같을 때만 맞는다(202608150002).
function targetMatches(a, who) {
  switch (a.target_type) {
    case 'all': return true;
    case 'user': return a.target_id === who.userId;
    case 'role': return a.target_id === who.role;
    case 'department': return a.target_id === who.profile?.department_id;
    case 'position': return a.target_id === who.profile?.position_id;
    case 'job_title': return a.target_id === who.profile?.job_title_id;
    default: return false;
  }
}
const isAssigned = (assignments, who) =>
  assignments.some((a) => a.effect === 'allow' && targetMatches(a, who))
  && !assignments.some((a) => a.effect === 'deny' && targetMatches(a, who));

async function whoIs(env, user, role) {
  const profile = await first(env, 'SELECT department_id, position_id, job_title_id FROM profiles WHERE id=?', user.id);
  return { userId: user.id, role, profile };
}

// ---- 공지/최근글 위젯에 실어 보내는 최신 글 5건 -------------------------------------------
// 게시판 열람 권한(list_read) + 분류·글 단위 열람자 제한은 boards 담당의 BoardAccess/postVisibleSql 을 그대로 쓴다.
// 읽는 도중 오류가 나면 권한을 넓히지 않고 빈 목록으로 떨어진다.
async function latestPosts(ctx, noticeOnly) {
  try {
    const access = await openBoardAccess(ctx);
    const readable = (await access.loadAll()).filter((b) => access.can(b.id, 'list_read')).map((b) => b.id);
    if (!readable.length) return [];
    const inSql = readable.length <= 90 ? `AND p.board_id IN (${placeholders(readable.length)})` : '';
    const rows = await all(ctx.env,
      `SELECT p.id, p.title, p.created_at, p.board_id, b.slug AS board_slug, b.name AS board_name
         FROM board_posts p JOIN boards b ON b.id = p.board_id
        WHERE p.status = 'published' AND p.deleted_at IS NULL ${noticeOnly ? 'AND p.is_notice = 1' : 'AND COALESCE(p.exclude_from_recent,0) = 0'}
          ${inSql} AND ${postVisibleSql('p')}
        ORDER BY p.created_at DESC LIMIT ${inSql ? 5 : 200}`,
      ...(inSql ? readable : []), ...postVisibleBinds(ctx._user?.id));
    const ok = new Set(readable);
    return rows.filter((p) => ok.has(p.board_id)).slice(0, 5)
      .map((p) => ({ id: p.id, title: p.title, board_slug: p.board_slug, board_name: p.board_name, created_at: p.created_at }));
  } catch (e) {
    console.error('dashboard latestPosts', e?.message || e);
    return [];
  }
}

async function myWidgets(ctx) {
  const m = await memberOrNull(ctx);
  if (!m) return [];
  const env = ctx.env;
  const who = await whoIs(env, m.user, m.role);
  const widgets = await all(env,
    `SELECT w.*, p.custom_order AS pref_order, p.is_hidden AS pref_hidden
       FROM dashboard_widgets w
       LEFT JOIN user_dashboard_preferences p ON p.widget_id = w.id AND p.user_id = ?
      WHERE w.is_active = 1 AND w.archived_at IS NULL`, m.user.id);
  if (!widgets.length) return [];
  const assignments = await all(env, 'SELECT widget_id, target_type, target_id, effect FROM dashboard_widget_assignments');
  const byWidget = new Map();
  for (const a of assignments) { if (!byWidget.has(a.widget_id)) byWidget.set(a.widget_id, []); byWidget.get(a.widget_id).push(a); }
  const mine = widgets.filter((w) => isAssigned(byWidget.get(w.id) ?? [], who));

  const cache = {};
  const items = async (noticeOnly) => (cache[noticeOnly] ??= await latestPosts(ctx, noticeOnly));
  const out = [];
  for (const w of mine) {
    let configuration = parseJson(w.configuration, {});
    if (w.widget_type === 'notices' || w.widget_type === 'recent_posts') {
      configuration = { ...configuration, items: await items(w.widget_type !== 'recent_posts') };
    }
    out.push({
      id: w.id, widget_type: w.widget_type, title: w.title, description: w.description, route: w.route,
      configuration, size: w.size,
      display_order: w.pref_order ?? w.sort_order,
      is_required: !!w.is_required, allow_user_hide: !!w.allow_user_hide, allow_user_reorder: !!w.allow_user_reorder,
      is_hidden: w.is_required || !w.allow_user_hide ? false : !!w.pref_hidden,
      created_at: w.created_at,
    });
  }
  out.sort((a, b) => a.display_order - b.display_order || String(a.created_at).localeCompare(String(b.created_at)));
  return out.map(({ created_at, ...rest }) => rest);
}

function parseWidget(input) {
  const w = input ?? {};
  const title = trimmed(w.title);
  const widgetType = trimmed(w.widget_type);
  const size = trimmed(w.size) || 'medium';
  if (title.length < 1 || title.length > 120) bad('위젯 제목은 1~120자여야 합니다.', 'invalid_widget_title');
  if (!WIDGET_TYPES.includes(widgetType)) bad('위젯 유형이 올바르지 않습니다.', 'invalid_widget_type');
  if (!WIDGET_SIZES.includes(size)) bad('위젯 크기가 올바르지 않습니다.', 'invalid_widget_size');
  let configuration = w.configuration ?? {};
  if (typeof configuration === 'string') configuration = parseJson(configuration, null) ?? bad('위젯 설정이 올바르지 않습니다.', 'invalid_widget_configuration');
  return {
    id: toUuid(w.id),
    widget_type: widgetType, title,
    description: w.description == null ? null : String(w.description),
    route: nullIfEmpty(w.route),
    configuration: JSON.stringify(configuration),
    size,
    sort_order: toInt(w.sort_order, 0),
    is_required: bool(toBool(w.is_required, false)),
    allow_user_hide: bool(toBool(w.allow_user_hide, true)),
    allow_user_reorder: bool(toBool(w.allow_user_reorder, true)),
    is_active: bool(toBool(w.is_active, true)),
    archived: toBool(w.archived, false),
  };
}

function parseAssignments(list) {
  return (Array.isArray(list) ? list : []).map((a) => {
    const targetType = trimmed(a?.target_type);
    const effect = trimmed(a?.effect);
    const targetId = nullIfEmpty(a?.target_id);
    if (!TARGET_TYPES.includes(targetType) || !['allow', 'deny'].includes(effect)) bad('배포 규칙이 올바르지 않습니다.', 'invalid_assignment');
    // 원본 제약: 'all' 은 대상 id 가 없고, 나머지는 반드시 있어야 한다.
    if ((targetType === 'all') !== (targetId === null)) bad('배포 규칙의 대상이 올바르지 않습니다.', 'invalid_assignment');
    return { target_type: targetType, target_id: targetId, effect };
  });
}

async function manageWidget(ctx, { p_widget: raw, p_assignments: rawAssignments }) {
  const { user } = await requireRole(ctx, 'admin');
  const env = ctx.env;
  const w = parseWidget(raw);
  const assignments = parseAssignments(rawAssignments);
  const now = nowIso();
  const before = w.id ? await first(env, 'SELECT * FROM dashboard_widgets WHERE id=?', w.id) : null;
  if (w.id && !before) missing('위젯을 찾을 수 없습니다.');
  const id = w.id ?? uuid();
  const statements = [];
  if (!before) {
    statements.push(stmt(env,
      `INSERT INTO dashboard_widgets (id,widget_type,title,description,route,configuration,size,sort_order,is_required,allow_user_hide,allow_user_reorder,is_active,archived_at,created_by,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, w.widget_type, w.title, w.description, w.route, w.configuration, w.size, w.sort_order, w.is_required, w.allow_user_hide,
      w.allow_user_reorder, w.is_active, w.archived ? now : null, user.id, now, now));
  } else {
    statements.push(stmt(env,
      `UPDATE dashboard_widgets SET widget_type=?,title=?,description=?,route=?,configuration=?,size=?,sort_order=?,is_required=?,allow_user_hide=?,allow_user_reorder=?,is_active=?,archived_at=?,updated_at=? WHERE id=?`,
      w.widget_type, w.title, w.description, w.route, w.configuration, w.size, w.sort_order, w.is_required, w.allow_user_hide,
      w.allow_user_reorder, w.is_active, w.archived ? now : null, now, id));
  }
  // 배포 규칙은 통째로 갈아끼운다(원본과 동일).
  statements.push(stmt(env, 'DELETE FROM dashboard_widget_assignments WHERE widget_id=?', id));
  for (const a of assignments) {
    statements.push(stmt(env,
      'INSERT INTO dashboard_widget_assignments (id,widget_id,target_type,target_id,effect,created_by,created_at) VALUES (?,?,?,?,?,?,?)',
      uuid(), id, a.target_type, a.target_id, a.effect, user.id, now));
  }
  await batch(env, statements);
  const after = await first(env, 'SELECT * FROM dashboard_widgets WHERE id=?', id);
  await audit(env, user.id, before ? 'dashboard.widget.updated' : 'dashboard.widget.created', 'dashboard_widget', id,
    before ? widgetOut(before) : null, widgetOut(after));
  return id;
}

export function registerDashboard() {
  rpc('get_my_dashboard_widgets', (ctx) => myWidgets(ctx));

  rpc('set_my_dashboard_preference', async (ctx, p) => {
    const { user, role } = await requireMember(ctx);
    const env = ctx.env;
    const widgetId = toUuid(p?.p_widget_id);
    const w = widgetId && await first(env, 'SELECT * FROM dashboard_widgets WHERE id=? AND is_active=1 AND archived_at IS NULL', widgetId);
    if (!w) missing('widget_not_found');
    const who = await whoIs(env, user, role);
    const assignments = await all(env, 'SELECT target_type, target_id, effect FROM dashboard_widget_assignments WHERE widget_id=?', w.id);
    if (!isAssigned(assignments, who)) fail(403, 'widget_not_assigned', 'forbidden');
    const hidden = toBool(p?.p_is_hidden, false);
    const order = toInt(p?.p_custom_order, null);
    if (hidden && (w.is_required || !w.allow_user_hide)) fail(403, 'widget_cannot_be_hidden', 'forbidden');
    if (order !== null && !w.allow_user_reorder) fail(403, 'widget_cannot_be_reordered', 'forbidden');
    await run(env,
      `INSERT INTO user_dashboard_preferences (user_id,widget_id,custom_order,is_hidden,updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(user_id,widget_id) DO UPDATE SET custom_order=excluded.custom_order,is_hidden=excluded.is_hidden,updated_at=excluded.updated_at`,
      user.id, w.id, order, bool(hidden), nowIso());
    return null;
  });

  rpc('manage_dashboard_widget', manageWidget);

  rpc('get_dashboard_admin_catalog', async (ctx) => {
    await requireRole(ctx, 'admin');
    const [widgets, assignments] = await Promise.all([
      all(ctx.env, 'SELECT * FROM dashboard_widgets ORDER BY sort_order, title'),
      all(ctx.env, 'SELECT * FROM dashboard_widget_assignments ORDER BY created_at'),
    ]);
    return { widgets: widgets.map(widgetOut), assignments };
  });

  rpc('delete_or_archive_dashboard_widget', async (ctx, p) => {
    const { user } = await requireRole(ctx, 'admin');
    const env = ctx.env;
    const id = toUuid(p?.p_widget_id);
    const used = id && await first(env, 'SELECT 1 AS x FROM user_dashboard_preferences WHERE widget_id=? LIMIT 1', id);
    if (used) {
      await run(env, 'UPDATE dashboard_widgets SET archived_at=coalesce(archived_at,?), is_active=0, updated_at=? WHERE id=?', nowIso(), nowIso(), id);
    } else if (id) {
      await run(env, 'DELETE FROM dashboard_widgets WHERE id=?', id);
    }
    await audit(env, user.id, used ? 'dashboard.widget.archived_for_usage' : 'dashboard.widget.deleted', 'dashboard_widget', id, null, null, { has_usage: !!used });
    return used ? 'archived' : 'deleted';
  });

  // 순서(sort_order)만 바꾼다. 배포 규칙은 건드리지 않는다.
  rpc('reorder_dashboard_widgets', async (ctx, p) => {
    const { user } = await requireRole(ctx, 'admin');
    const env = ctx.env;
    const orders = Array.isArray(p?.p_orders) ? p.p_orders : [];
    const parsed = orders.map((e) => ({ id: toUuid(e?.id), sort_order: toInt(e?.sort_order, null) }));
    if (parsed.some((e) => !e.id || e.sort_order === null)) bad('순서 값이 올바르지 않습니다.', 'invalid_orders');
    const results = parsed.length
      ? await batch(env, parsed.map((e) => stmt(env, 'UPDATE dashboard_widgets SET sort_order=? WHERE id=?', e.sort_order, e.id)))
      : [];
    await audit(env, user.id, 'dashboard.widget.reordered', 'dashboard_widget', null, null, orders);
    return results.filter((r) => r.meta?.changes > 0).length;
  });
}

// ---- 페이지 이동 버튼(quick_links) --------------------------------------------------------
const QL_VARIANTS = ['plain', 'primary', 'navy', 'mint', 'amber', 'rose', 'violet', 'green'];
const QL_SIZES = ['sm', 'md', 'lg'];
const VISIBILITIES = ['all', 'admin', 'super_admin'];

// 볼 수 있는 사람 판정. 승인되지 않은 계정(role=null)은 'all' 만 열린다.
const canSee = (visibility, role) =>
  visibility === 'all' || (visibility === 'admin' && (role === 'admin' || role === 'super_admin')) || (visibility === 'super_admin' && role === 'super_admin');

const quickLinkOut = (q) => ({ ...q, is_active: !!q.is_active });

export function registerQuickLinks() {
  // 로그인한 사람이면 누구나 목록을 받되, 볼 권한이 없는 버튼은 주소를 빼고 내려준다.
  rpc('get_quick_links', async (ctx) => {
    const user = await requireUser(ctx);
    const role = await getEffectiveRole(ctx.env, user.id);
    const rows = await all(ctx.env, 'SELECT * FROM quick_links WHERE is_active=1 ORDER BY sort_order, label');
    return rows.map((q) => {
      const allowed = canSee(q.visibility, role);
      return { id: q.id, label: q.label, url: allowed ? q.url : null, variant: q.variant, size: q.size, open_in: q.open_in, can_open: allowed };
    });
  });

  // 관리자가 아니면 빈 목록(원본: where is_membership_admin()).
  rpc('admin_get_quick_links', async (ctx) => {
    const user = await requireUser(ctx);
    const role = await getEffectiveRole(ctx.env, user.id);
    if (role !== 'admin' && role !== 'super_admin') return [];
    return (await all(ctx.env, 'SELECT * FROM quick_links ORDER BY sort_order, label')).map(quickLinkOut);
  });

  rpc('manage_quick_link', async (ctx, p) => {
    const { user } = await requireRole(ctx, 'admin');
    const env = ctx.env;
    const l = p?.p_link ?? {};
    const label = trimmed(l.label);
    const url = trimmed(l.url);
    const variant = nullIfEmpty(l.variant) ?? 'plain';
    const size = nullIfEmpty(l.size) ?? 'md';
    let openIn = nullIfEmpty(l.open_in) ?? 'frame';
    const visibility = nullIfEmpty(l.visibility) ?? 'all';
    if (!label || !url) bad('invalid_quick_link', 'invalid_quick_link');
    if (label.length > 40 || url.length > 500) bad('invalid_quick_link', 'invalid_quick_link');
    // javascript: 같은 주소를 버튼에 걸 수 없게 막는다.
    if (!(/^https?:\/\//i.test(url) || /^\/[A-Za-z0-9/_-]*$/.test(url))) bad('invalid_quick_link_url', 'invalid_quick_link_url');
    if (!QL_VARIANTS.includes(variant) || !QL_SIZES.includes(size) || !['frame', 'tab'].includes(openIn) || !VISIBILITIES.includes(visibility)) bad('invalid_quick_link', 'invalid_quick_link');
    if (url.startsWith('/')) openIn = 'frame'; // 그룹웨어 안의 경로는 늘 그 자리에서 이동한다.
    const order = toInt(l.sort_order, 100);
    const active = bool(toBool(l.is_active, true));
    const now = nowIso();
    const id = toUuid(l.id);
    if (!id) {
      const newId = uuid();
      await run(env,
        `INSERT INTO quick_links (id,label,url,variant,size,open_in,visibility,sort_order,is_active,created_at,updated_at,created_by,updated_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, newId, label, url, variant, size, openIn, visibility, order, active, now, now, user.id, user.id);
      return newId;
    }
    const res = await run(env,
      `UPDATE quick_links SET label=?,url=?,variant=?,size=?,open_in=?,visibility=?,sort_order=?,is_active=?,updated_at=?,updated_by=? WHERE id=?`,
      label, url, variant, size, openIn, visibility, order, active, now, user.id, id);
    if (!res.meta.changes) missing('quick_link_not_found');
    return id;
  });

  rpc('delete_quick_link', async (ctx, p) => {
    await requireRole(ctx, 'admin');
    const id = toUuid(p?.p_id);
    const res = id ? await run(ctx.env, 'DELETE FROM quick_links WHERE id=?', id) : null;
    if (!res?.meta.changes) missing('quick_link_not_found');
    return null;
  });
}
