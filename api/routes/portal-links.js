// portal: 버튼 박스(button_boxes)와 링크 페이지(link_pages). 원본 202608230001, 202608231000, 202608300001/2,
// 202608310001/5/6, 202609020009, 202609110001 의 최종 정의를 옮겼다. 항목은 저장할 때마다 통째로 갈아끼운다.
import { rpc } from '../lib/rpc.js';
import { all, first, run, batch, stmt, uuid, nowIso, parseJson, bool, placeholders } from '../lib/db.js';
import { fail } from '../lib/http.js';
import { requireMember, requireUser, requireRole, getEffectiveRole } from '../lib/auth.js';
import { bad, missing, toBool, toInt, toUuid, nullIfEmpty, trimmed, memberOrNull } from '../lib/portalUtil.js';

const BOX_STYLES = ['cards', 'tiles', 'list', 'folders'];
const PAGE_ITEM_TYPES = ['board', 'page', 'external', 'embed', 'html', 'richtext', 'buttons'];
const LINK_TYPES = ['board', 'page', 'external', 'embed'];
const VISIBILITIES = ['all', 'admin', 'super_admin'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

const isAdminRole = (role) => role === 'admin' || role === 'super_admin';
const pageVisibleTo = (visibility, role) =>
  !!role && (visibility === 'all' || (visibility === 'admin' && isAdminRole(role)) || (visibility === 'super_admin' && role === 'super_admin'));

// 고른 대상에서 실제 주소를 만든다(resolve_link_target). 그룹웨어는 /groupware 아래에서 돌기 때문에 내부 이동도 전체 경로로 저장한다.
async function resolveLinkTarget(env, type, boardId, pageId, rawUrl) {
  const url = trimmed(rawUrl);
  if (type === 'board') {
    const b = boardId && await first(env, 'SELECT slug FROM boards WHERE id=?', boardId);
    if (!b) bad('board_not_found', 'board_not_found');
    return `/groupware/boards/${b.slug}`;
  }
  if (type === 'page') {
    const p = pageId && await first(env, 'SELECT slug FROM link_pages WHERE id=?', pageId);
    if (!p) bad('link_page_not_found', 'link_page_not_found');
    return `/groupware/pages/${p.slug}`;
  }
  if (type === 'external') {
    if (url === '') bad('url_required', 'url_required');
    if (url === '#') return url; // 자리만 먼저 만들어 둔 버튼
    if (!/^(https?:\/\/|\/)/i.test(url)) bad('invalid_url', 'invalid_url'); // javascript: 등 차단
    return url;
  }
  if (type === 'embed') {
    if (url === '') bad('url_required', 'url_required');
    if (!/^(https:\/\/|\/)/i.test(url)) bad('invalid_embed_url', 'invalid_embed_url'); // iframe 은 https 페이지 안에서 http 를 못 싣는다
    return url;
  }
  return bad('invalid_link_type', 'invalid_link_type');
}

// 버튼 박스 한 개를 화면이 쓰는 모양으로(link_page_button_box). 없거나 꺼져 있으면 null.
async function loadBoxes(env, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  const result = new Map();
  if (!unique.length) return result;
  const marks = placeholders(unique.length);
  const boxes = await all(env, `SELECT id,title,style FROM button_boxes WHERE is_active=1 AND id IN (${marks})`, ...unique);
  if (!boxes.length) return result;
  const items = await all(env,
    `SELECT bi.id,bi.box_id,bi.label,bi.description,bi.url,bi.link_type,bi.thumbnail_url,bi.sort_order,
            b.slug AS board_slug, lp.slug AS page_slug
       FROM button_box_items bi
       LEFT JOIN boards b ON b.id=bi.board_id
       LEFT JOIN link_pages lp ON lp.id=bi.target_page_id
      WHERE bi.box_id IN (${marks}) ORDER BY bi.sort_order, bi.created_at`, ...unique);
  for (const box of boxes) {
    result.set(box.id, {
      id: box.id, title: box.title, style: box.style,
      items: items.filter((i) => i.box_id === box.id).map(({ box_id, ...i }) => ({
        id: i.id, label: i.label, description: i.description, url: i.url, link_type: i.link_type,
        thumbnail_url: i.thumbnail_url, board_slug: i.board_slug, page_slug: i.page_slug, sort_order: i.sort_order,
      })),
    });
  }
  return result;
}

async function ensureBoxExists(env, id) {
  if (id && !(await first(env, 'SELECT 1 AS x FROM button_boxes WHERE id=?', id))) bad('button_box_not_found', 'button_box_not_found');
}

export function registerButtonBoxes() {
  rpc('get_button_box', async (ctx, p) => {
    await requireMember(ctx);
    const id = toUuid(p?.p_id);
    const box = id && (await loadBoxes(ctx.env, [id])).get(id);
    if (!box) missing('button_box_not_found');
    return { box: { id: box.id, title: box.title, style: box.style }, items: box.items };
  });

  // 관리자가 아니면 null (원본: else null).
  rpc('admin_get_button_boxes', async (ctx) => {
    const user = await requireUser(ctx);
    if (!isAdminRole(await getEffectiveRole(ctx.env, user.id))) return null;
    const [boxes, items] = await Promise.all([
      all(ctx.env, 'SELECT id,title,style,is_active FROM button_boxes ORDER BY created_at'),
      all(ctx.env, `SELECT id,box_id,label,description,url,link_type,board_id,target_page_id,thumbnail_url,sort_order
                      FROM button_box_items ORDER BY sort_order, created_at`),
    ]);
    return boxes.map((b) => ({
      id: b.id, title: b.title, style: b.style, is_active: !!b.is_active,
      items: items.filter((i) => i.box_id === b.id).map(({ box_id, ...i }) => i),
    }));
  });

  rpc('manage_button_box', async (ctx, p) => {
    const { user } = await requireRole(ctx, 'admin');
    const env = ctx.env;
    const box = p?.p_box ?? {};
    const title = trimmed(box.title);
    if (!title) bad('title_required', 'title_required');
    const style = nullIfEmpty(box.style) ?? 'cards';
    if (!BOX_STYLES.includes(style)) bad('invalid_box_style', 'invalid_box_style');
    const active = bool(toBool(box.is_active, true));
    const id = toUuid(box.id);
    if (id && !(await first(env, 'SELECT 1 AS x FROM button_boxes WHERE id=?', id))) missing('button_box_not_found');
    const boxId = id ?? uuid();
    const now = nowIso();
    const statements = [id
      ? stmt(env, 'UPDATE button_boxes SET title=?,style=?,is_active=?,updated_at=? WHERE id=?', title, style, active, now, boxId)
      : stmt(env, 'INSERT INTO button_boxes (id,title,style,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', boxId, title, style, active, user.id, now, now),
    stmt(env, 'DELETE FROM button_box_items WHERE box_id=?', boxId)];

    const items = Array.isArray(p?.p_items) ? p.p_items : [];
    for (let pos = 0; pos < items.length; pos += 1) {
      const item = items[pos] ?? {};
      const label = trimmed(item.label);
      if (!label) bad('item_label_required', 'item_label_required');
      const type = nullIfEmpty(item.link_type) ?? 'external';
      if (!LINK_TYPES.includes(type)) bad('invalid_link_type', 'invalid_link_type');
      const board = toUuid(item.board_id);
      const target = toUuid(item.target_page_id);
      const url = await resolveLinkTarget(env, type, board, target, item.url);
      const thumb = nullIfEmpty(item.thumbnail_url);
      if (thumb !== null && (!/^(https?:\/\/|\/)/i.test(thumb) || thumb.length > 1000)) bad('invalid_thumbnail', 'invalid_thumbnail');
      statements.push(stmt(env,
        `INSERT INTO button_box_items (id,box_id,label,description,url,link_type,board_id,target_page_id,thumbnail_url,sort_order,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        uuid(), boxId, label, nullIfEmpty(item.description), url, type,
        type === 'board' ? board : null, type === 'page' ? target : null, thumb, pos, now, now));
    }
    await batch(env, statements);
    return boxId;
  });

  rpc('delete_button_box', async (ctx, p) => {
    await requireRole(ctx, 'admin');
    const id = toUuid(p?.p_id);
    if (id) await run(ctx.env, 'DELETE FROM button_boxes WHERE id=?', id);
    return null;
  });
}

// ---- 링크 페이지 ----------------------------------------------------------------------------
const itemContent = (raw) => parseJson(raw, {}) ?? {};

export function registerLinkPages() {
  // 볼 수 있는 페이지만(승인 직원 + 공개 범위). 승인되지 않았으면 빈 목록.
  rpc('get_my_link_pages', async (ctx) => {
    const m = await memberOrNull(ctx);
    if (!m) return [];
    const rows = await all(ctx.env,
      `SELECT p.id,p.title,p.slug,p.description,p.visibility,
              (SELECT count(*) FROM link_page_items i WHERE i.page_id=p.id) AS item_count
         FROM link_pages p WHERE p.is_active=1 ORDER BY p.sort_order, p.created_at`);
    return rows.filter((p) => pageVisibleTo(p.visibility, m.role)).map(({ visibility, ...p }) => p);
  });

  rpc('get_link_page', async (ctx, p) => {
    const { role } = await requireMember(ctx);
    const env = ctx.env;
    const page = await first(env, 'SELECT * FROM link_pages WHERE slug=? AND is_active=1', trimmed(p?.p_slug));
    if (!page) missing('link_page_not_found');
    // 볼 수 없는 페이지는 항목도 버튼 주소도 내려주지 않는다.
    if (!pageVisibleTo(page.visibility, role)) fail(403, '이 페이지를 볼 권한이 없습니다.', 'forbidden');
    const rows = await all(env,
      `SELECT i.*, b.slug AS board_slug, b.name AS board_name
         FROM link_page_items i LEFT JOIN boards b ON b.id=i.board_id
        WHERE i.page_id=? ORDER BY i.sort_order, i.created_at`, page.id);
    const boxes = await loadBoxes(env, [page.button_box_id, ...rows.map((i) => i.button_box_id)]);
    return {
      page: { id: page.id, title: page.title, slug: page.slug, description: page.description, button_box_id: page.button_box_id },
      items: rows.map((i) => ({
        id: i.id, label: i.label, item_type: i.item_type, board_id: i.board_id, board_slug: i.board_slug, board_name: i.board_name,
        target_page_id: i.target_page_id, url: i.url, content: itemContent(i.content),
        button_box: boxes.get(i.button_box_id) ?? null, sort_order: i.sort_order,
      })),
      button_box: boxes.get(page.button_box_id) ?? null,
    };
  });

  // 관리자가 아니면 null (원본: else null).
  rpc('admin_get_link_pages', async (ctx) => {
    const user = await requireUser(ctx);
    if (!isAdminRole(await getEffectiveRole(ctx.env, user.id))) return null;
    const [pages, items] = await Promise.all([
      all(ctx.env, 'SELECT * FROM link_pages ORDER BY sort_order, created_at'),
      all(ctx.env, 'SELECT * FROM link_page_items ORDER BY sort_order, created_at'),
    ]);
    return pages.map((pg) => ({
      id: pg.id, title: pg.title, slug: pg.slug, description: pg.description, is_active: !!pg.is_active,
      sort_order: pg.sort_order, button_box_id: pg.button_box_id, visibility: pg.visibility,
      items: items.filter((i) => i.page_id === pg.id).map((i) => ({
        id: i.id, label: i.label, item_type: i.item_type, board_id: i.board_id, target_page_id: i.target_page_id, url: i.url,
        content: itemContent(i.content), button_box_id: i.button_box_id, sort_order: i.sort_order,
      })),
    }));
  });

  rpc('manage_link_page', async (ctx, params) => {
    const { user } = await requireRole(ctx, 'admin');
    const env = ctx.env;
    const pg = params?.p_page ?? {};
    const title = trimmed(pg.title);
    const slug = trimmed(pg.slug);
    if (!title) bad('title_required', 'title_required');
    if (!slug) bad('slug_required', 'slug_required');
    if (!SLUG_RE.test(slug)) bad('invalid_slug', 'invalid_slug');
    const id = toUuid(pg.id);
    const existing = id ? await first(env, 'SELECT visibility FROM link_pages WHERE id=?', id) : null;
    if (id && !existing) missing('link_page_not_found');
    // 키가 없으면(예전 화면에서 저장) 원래 값을 둔다. 비어 있다고 '모두'로 풀어 버리면 저장 한 번에 전용 페이지가 열린다.
    const visibility = nullIfEmpty(pg.visibility) ?? existing?.visibility ?? 'all';
    if (!VISIBILITIES.includes(visibility)) bad('invalid_visibility', 'invalid_visibility');
    const boxId = toUuid(pg.button_box_id);
    await ensureBoxExists(env, boxId);
    const dup = await first(env, 'SELECT id FROM link_pages WHERE slug=?', slug);
    if (dup && dup.id !== id) fail(409, 'duplicate_slug', 'duplicate_slug');

    const pageId = id ?? uuid();
    const now = nowIso();
    const description = nullIfEmpty(pg.description);
    const active = bool(toBool(pg.is_active, true));
    const order = toInt(pg.sort_order, 0);
    const statements = [id
      ? stmt(env, 'UPDATE link_pages SET title=?,slug=?,description=?,is_active=?,sort_order=?,button_box_id=?,visibility=?,updated_at=? WHERE id=?',
        title, slug, description, active, order, boxId, visibility, now, pageId)
      : stmt(env, `INSERT INTO link_pages (id,title,slug,description,is_active,sort_order,button_box_id,visibility,created_by,created_at,updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)`, pageId, title, slug, description, active, order, boxId, visibility, user.id, now, now),
    stmt(env, 'DELETE FROM link_page_items WHERE page_id=?', pageId)];

    const items = Array.isArray(params?.p_items) ? params.p_items : [];
    for (let pos = 0; pos < items.length; pos += 1) {
      const item = items[pos] ?? {};
      const label = trimmed(item.label);
      if (!label) bad('item_label_required', 'item_label_required');
      const type = nullIfEmpty(item.item_type) ?? 'board';
      if (!PAGE_ITEM_TYPES.includes(type)) bad('invalid_item_type', 'invalid_item_type');
      const board = toUuid(item.board_id);
      const target = toUuid(item.target_page_id);
      let url = null;
      let content = {};
      if (LINK_TYPES.includes(type)) {
        url = await resolveLinkTarget(env, type, board, target, item.url);
        if (type === 'page' && target === pageId) bad('self_reference_not_allowed', 'self_reference_not_allowed'); // 무한 루프
      } else if (type === 'html') {
        content = { html: String(item.content?.html ?? '') };
      } else if (type === 'richtext') {
        content = { document: item.content?.document ?? {} };
      } else if (type === 'buttons') {
        const buttons = Array.isArray(item.content?.buttons) ? item.content.buttons : [];
        // 버튼 하나하나의 주소를 서버에서 검사한다. 화면 쪽 검사만 믿지 않는다.
        for (const button of buttons) {
          const u = trimmed(button?.url);
          if (!u) bad('button_url_required', 'button_url_required');
          if (!/^(https?:\/\/|\/)/i.test(u)) bad('invalid_button_url', 'invalid_button_url');
        }
        content = { buttons };
      }
      const itemBox = toUuid(item.button_box_id);
      await ensureBoxExists(env, itemBox);
      statements.push(stmt(env,
        `INSERT INTO link_page_items (id,page_id,label,item_type,board_id,target_page_id,url,content,button_box_id,sort_order,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        uuid(), pageId, label, type, type === 'board' ? board : null, type === 'page' ? target : null, url,
        JSON.stringify(content), itemBox, pos, now, now));
    }
    await batch(env, statements);
    return pageId;
  });

  rpc('delete_link_page', async (ctx, p) => {
    await requireRole(ctx, 'admin');
    const id = toUuid(p?.p_id);
    if (!id) return null;
    // 다른 페이지의 '페이지' 버튼이 가리키는 페이지는 지우지 않는다(지우면 그 버튼이 깨진다).
    const used = await first(ctx.env, 'SELECT 1 AS x FROM link_page_items WHERE target_page_id=? AND page_id<>? LIMIT 1', id, id);
    if (used) fail(409, '다른 페이지가 이 페이지를 버튼으로 가리키고 있어 지울 수 없습니다.', 'link_page_in_use');
    await run(ctx.env, 'DELETE FROM link_pages WHERE id=?', id);
    return null;
  });
}
