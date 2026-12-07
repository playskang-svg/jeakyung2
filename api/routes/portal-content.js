// portal: 공개 사이트 글(site_articles), 팝업 문서(popup_documents), 공개 이미지(R2). 원본 202608290001, 202609010001/2,
// 202609030020, 202608050002, 202608150003, 202609020010, 202609230001. 공개 조회 3종과 팝업 조회는 로그인 없이 동작한다.
import { rpc } from '../lib/rpc.js';
import { all, first, run, uuid, nowIso, parseJson, bool } from '../lib/db.js';
import { fail } from '../lib/http.js';
import { requireRole, audit } from '../lib/auth.js';
import { bad, missing, toBool, toInt, toIso, toUuid, nullIfEmpty, trimmed, memberOrNull } from '../lib/portalUtil.js';
import { listPublicArticles, getPublicArticle } from '../lib/publicSite.js';

const SERVICE_KEY_RE = /^[a-z0-9_-]{1,40}$/;
// 서버에서도 위험한 태그·핸들러를 막는다(팝업 문서와 같은 기준).
const UNSAFE_HTML = [/<\s*(script|iframe|object|embed|form|input|button|meta|link|base)(\s|>)/i, /\son[a-z]+\s*=/i, /(javascript|vbscript):/i];

const articleOut = (a) => ({ ...a, is_active: !!a.is_active, is_pinned: !!a.is_pinned, faq: parseJson(a.faq_json, []) });

// 게시판 글 주소(/board/<slug>/). 한글·영문 소문자·숫자를 하이픈으로 잇는다. 비우면 제목으로 만든다.
const SLUG_RE = /^[a-z0-9가-힣]+(?:-[a-z0-9가-힣]+)*$/;
export const slugify = (text) => String(text ?? '').toLowerCase().normalize('NFC')
  .replace(/[^a-z0-9가-힣\s-]/g, ' ').trim().replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
async function uniqueSlug(env, base, selfId) {
  const root = base || 'post';
  for (let n = 1; n < 50; n += 1) {
    const candidate = n === 1 ? root : `${root.slice(0, 76)}-${n}`;
    const hit = await first(env, 'SELECT id FROM site_articles WHERE slug=? AND id<>?', candidate, selfId ?? '');
    if (!hit) return candidate;
  }
  return `${root.slice(0, 70)}-${Date.now().toString(36)}`;
}
function cleanFaq(value) {
  const list = Array.isArray(value) ? value : parseJson(value, []);
  return (Array.isArray(list) ? list : []).map((f) => ({ q: trimmed(f?.q).slice(0, 200), a: trimmed(f?.a).slice(0, 1500) })).filter((f) => f.q && f.a).slice(0, 10);
}
const withoutHtml = ({ content_html, ...rest }) => rest;

async function manageArticle(ctx, { p_article: a = {} }) {
  const { user } = await requireRole(ctx, 'admin');
  const env = ctx.env;
  const title = trimmed(a.title);
  const category = nullIfEmpty(a.category);
  const summary = nullIfEmpty(a.summary);
  const author = nullIfEmpty(a.author);
  const thumbnail = nullIfEmpty(a.thumbnail_url);
  const mode = nullIfEmpty(a.content_mode) ?? 'editor';
  const html = trimmed(a.content_html);
  const serviceKey = nullIfEmpty(a.service_key);
  const seoTitle = nullIfEmpty(a.seo_title);
  const metaDescription = nullIfEmpty(a.meta_description);
  const keywords = nullIfEmpty(String(a.keywords ?? '').split(',').map((k) => k.trim()).filter(Boolean).slice(0, 15).join(', '));
  const faq = cleanFaq(a.faq ?? a.faq_json);
  let slug = nullIfEmpty(a.slug) ? slugify(a.slug) : null;
  if (seoTitle !== null && seoTitle.length > 70) bad('SEO 제목은 70자 이내로 적어 주세요.', 'invalid_article_seo_title');
  if (metaDescription !== null && metaDescription.length > 200) bad('메타 설명은 200자 이내로 적어 주세요.', 'invalid_article_meta_description');
  if (slug !== null && !SLUG_RE.test(slug)) bad('주소(슬러그)는 한글·영문 소문자·숫자와 하이픈만 쓸 수 있습니다.', 'invalid_article_slug');
  if (title.length < 1 || title.length > 160) bad('invalid_article_title', 'invalid_article_title');
  if (category !== null && category.length > 40) bad('invalid_article_category', 'invalid_article_category');
  if (summary !== null && summary.length > 500) bad('invalid_article_summary', 'invalid_article_summary');
  if (author !== null && author.length > 60) bad('invalid_article_author', 'invalid_article_author');
  if (!['editor', 'html'].includes(mode)) bad('invalid_article_content_mode', 'invalid_article_content_mode');
  if (html.length < 1 || html.length > 200000) bad('invalid_article_content', 'invalid_article_content');
  if (UNSAFE_HTML.some((re) => re.test(html))) bad('unsafe_article_html', 'unsafe_article_html');
  // 썸네일은 http(s) 절대 주소나 사이트 내부 경로만 허용한다.
  if (thumbnail !== null && (!/^(https?:\/\/|\/)/i.test(thumbnail) || thumbnail.length > 1000)) bad('invalid_article_thumbnail', 'invalid_article_thumbnail');
  if (serviceKey !== null && !SERVICE_KEY_RE.test(serviceKey)) bad('invalid_article_service_key', 'invalid_article_service_key');
  const publishedAt = toIso(a.published_at) ?? nowIso();
  const order = toInt(a.sort_order, 100);
  const active = bool(toBool(a.is_active, true));
  const pinned = bool(toBool(a.is_pinned, false));
  const archived = toBool(a.archived, false);
  const now = nowIso();
  const id = toUuid(a.id);
  const before = id ? await first(env, 'SELECT * FROM site_articles WHERE id=?', id) : null;
  if (id && !before) missing('article_not_found');
  const articleId = id ?? uuid();
  // 게시판 글은 주소가 꼭 있어야 한다. 비우면 제목으로 만들고, 겹치면 -2, -3 을 붙인다.
  if (serviceKey === 'board' && !slug) slug = before?.slug || slugify(title);
  if (slug !== null) slug = await uniqueSlug(env, slug, articleId);
  const seoBinds = [slug, seoTitle, metaDescription, keywords, faq.length ? JSON.stringify(faq) : null];
  if (!before) {
    await run(env,
      `INSERT INTO site_articles (id,title,category,summary,author,thumbnail_url,content_mode,content_html,service_key,published_at,sort_order,is_active,is_pinned,archived_at,created_by,updated_by,created_at,updated_at,slug,seo_title,meta_description,keywords,faq_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      articleId, title, category, summary, author, thumbnail, mode, html, serviceKey, publishedAt, order, active, pinned, archived ? now : null, user.id, user.id, now, now, ...seoBinds);
  } else {
    await run(env,
      `UPDATE site_articles SET title=?,category=?,summary=?,author=?,thumbnail_url=?,content_mode=?,content_html=?,service_key=?,published_at=?,sort_order=?,is_active=?,is_pinned=?,archived_at=?,updated_by=?,updated_at=?,slug=?,seo_title=?,meta_description=?,keywords=?,faq_json=? WHERE id=?`,
      title, category, summary, author, thumbnail, mode, html, serviceKey, publishedAt, order, active, pinned,
      archived ? (before.archived_at ?? now) : null, user.id, now, ...seoBinds, articleId);
  }
  const after = await first(env, 'SELECT * FROM site_articles WHERE id=?', articleId);
  await audit(env, user.id, before ? 'site_article.updated' : 'site_article.created', 'site_article', articleId,
    before && withoutHtml(articleOut(before)), withoutHtml(articleOut(after)));
  return articleId;
}

// ---- 팝업 ---------------------------------------------------------------------------------
const POPUP_TARGETS = ['groupware_all', 'groupware_dashboard', 'groupware_boards', 'groupware_approval', 'groupware_admin', 'public_all', 'public_home', 'public_privacy'];
const ACTIVE_POPUP_TARGETS = ['groupware_dashboard', 'groupware_boards', 'groupware_approval', 'groupware_admin', 'public_home', 'public_privacy'];
const POPUP_SIZES = ['small', 'medium', 'large', 'full'];
const popupOut = (d) => ({ ...d, targets: parseJson(d.targets, []), is_active: !!d.is_active });

async function activePopups(ctx, { p_target: target }) {
  if (!ACTIVE_POPUP_TARGETS.includes(target)) bad('invalid_popup_target', 'invalid_popup_target');
  const isGroupware = target.startsWith('groupware_');
  if (isGroupware && !(await memberOrNull(ctx))) return [];
  const now = nowIso();
  const rows = await all(ctx.env,
    `SELECT id,title,content_mode,content_html,size,starts_at,ends_at FROM popup_documents d
      WHERE is_active=1 AND archived_at IS NULL AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?)
        AND EXISTS (SELECT 1 FROM json_each(d.targets) WHERE value IN (?, ?))
      ORDER BY sort_order, starts_at DESC, created_at DESC`,
    now, now, target, isGroupware ? 'groupware_all' : 'public_all');
  return rows;
}

async function managePopup(ctx, { p_document: d = {} }) {
  const { user } = await requireRole(ctx, 'admin');
  const env = ctx.env;
  const title = trimmed(d.title);
  const mode = nullIfEmpty(d.content_mode) ?? 'editor';
  const html = trimmed(d.content_html);
  let size = nullIfEmpty(d.size) ?? 'medium';
  if (!title || !html) bad('invalid_popup_content', 'invalid_popup_content');
  if (title.length > 120 || html.length > 200000) bad('invalid_popup_content', 'invalid_popup_content');
  if (!['editor', 'html'].includes(mode)) bad('invalid_popup_mode', 'invalid_popup_mode');
  if (!POPUP_SIZES.includes(size)) size = 'medium';
  const targets = Array.isArray(d.targets) ? d.targets.map(String) : [];
  if (!targets.length || !targets.every((t) => POPUP_TARGETS.includes(t))) bad('invalid_popup_targets', 'invalid_popup_targets');
  const startsAt = toIso(d.starts_at) ?? nowIso();
  const endsAt = toIso(d.ends_at);
  if (endsAt && endsAt <= startsAt) bad('invalid_popup_period', 'invalid_popup_period');
  const order = toInt(d.sort_order, 100);
  const active = bool(toBool(d.is_active, true));
  const archived = toBool(d.archived, false);
  const now = nowIso();
  const id = toUuid(d.id);
  const before = id ? await first(env, 'SELECT * FROM popup_documents WHERE id=?', id) : null;
  if (id && !before) missing('popup_not_found');
  const popupId = id ?? uuid();
  if (!before) {
    await run(env,
      `INSERT INTO popup_documents (id,title,content_mode,content_html,size,targets,starts_at,ends_at,sort_order,is_active,archived_at,created_by,updated_by,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      popupId, title, mode, html, size, JSON.stringify(targets), startsAt, endsAt, order, active, archived ? now : null, user.id, user.id, now, now);
  } else {
    await run(env,
      `UPDATE popup_documents SET title=?,content_mode=?,content_html=?,size=?,targets=?,starts_at=?,ends_at=?,sort_order=?,is_active=?,archived_at=?,updated_by=?,updated_at=?,slug=?,seo_title=?,meta_description=?,keywords=?,faq_json=? WHERE id=?`,
      title, mode, html, size, JSON.stringify(targets), startsAt, endsAt, order, active, archived ? (before.archived_at ?? now) : null, user.id, now, popupId);
  }
  const after = await first(env, 'SELECT * FROM popup_documents WHERE id=?', popupId);
  await audit(env, user.id, before ? 'popup.updated' : 'popup.created', 'popup_document', popupId,
    before && withoutHtml(popupOut(before)), withoutHtml(popupOut(after)));
  return popupId;
}

// ---- 공개 이미지(R2) ------------------------------------------------------------------------
// 썸네일은 방문자가 로그인 없이 봐야 해서 공개로 서빙한다. 올리는 것은 관리자만. 원본 버킷 규격: 5MB, jpeg/png/webp/gif.
const MEDIA_FOLDERS = ['articles', 'buttons'];
const MEDIA_MAX_BYTES = 5 * 1024 * 1024;
const MEDIA_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const MEDIA_FILE_RE = /^[0-9a-f-]{36}\.(jpg|png|webp|gif)$/;

// 파일 앞 바이트로 실제 형식을 확인한다(Content-Type 만 믿지 않는다).
function sniffImage(bytes) {
  const eq = (...sig) => sig.every((b, i) => bytes[i] === b);
  if (eq(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (eq(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (eq(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (eq(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

export function registerContent(router) {
  // 공개(로그인 불필요) — 게시된 글만 돌려준다.
  rpc('get_public_site_articles', (ctx, p) => listPublicArticles(ctx.env, { limit: p?.p_limit ?? 12 }));
  rpc('get_public_service_articles', (ctx, p) => listPublicArticles(ctx.env, { limit: p?.p_limit ?? 12, serviceKey: p?.p_service_key ?? '' }));
  // returns table(...) 이었으므로 배열(없으면 빈 배열)로 준다.
  rpc('get_public_site_article', async (ctx, p) => {
    const article = await getPublicArticle(ctx.env, toUuid(p?.p_id));
    return article ? [article] : [];
  });
  rpc('get_active_popup_documents', activePopups);

  rpc('get_site_article_admin_catalog', async (ctx) => {
    await requireRole(ctx, 'admin');
    const rows = await all(ctx.env, 'SELECT * FROM site_articles ORDER BY archived_at IS NOT NULL, published_at DESC, created_at DESC');
    return { articles: rows.map(articleOut) };
  });
  rpc('manage_site_article', manageArticle);
  rpc('delete_site_article', async (ctx, p) => {
    const { user } = await requireRole(ctx, 'admin');
    const id = toUuid(p?.p_id);
    const before = id ? await first(ctx.env, 'SELECT * FROM site_articles WHERE id=?', id) : null;
    if (!before) missing('article_not_found');
    await run(ctx.env, 'DELETE FROM site_articles WHERE id=?', id);
    await audit(ctx.env, user.id, 'site_article.deleted', 'site_article', id, withoutHtml(articleOut(before)), null);
    return null;
  });

  rpc('get_popup_admin_catalog', async (ctx) => {
    await requireRole(ctx, 'admin');
    const rows = await all(ctx.env, 'SELECT * FROM popup_documents ORDER BY archived_at IS NOT NULL, starts_at DESC, created_at DESC');
    return { documents: rows.map(popupOut) };
  });
  rpc('manage_popup_document', managePopup);
  rpc('delete_popup_document', async (ctx, p) => {
    const { user } = await requireRole(ctx, 'admin');
    const id = toUuid(p?.p_id);
    const before = id ? await first(ctx.env, 'SELECT * FROM popup_documents WHERE id=?', id) : null;
    if (!before) missing('popup_not_found');
    await run(ctx.env, 'DELETE FROM popup_documents WHERE id=?', id);
    await audit(ctx.env, user.id, 'popup.deleted', 'popup_document', id, withoutHtml(popupOut(before)), null);
    return null;
  });

  // 관리자 이미지 업로드: multipart(file, folder) → { url }. url 은 DB(thumbnail_url)에 그대로 저장되는 사이트 내부 경로.
  router.add('POST', '/api/gw/portal/media', async (ctx) => {
    await requireRole(ctx, 'admin');
    const form = await ctx.request.formData().catch(() => null);
    const file = form?.get('file');
    const folder = String(form?.get('folder') ?? 'articles');
    if (!file || typeof file === 'string') bad('파일이 없습니다.', 'file_required');
    if (!MEDIA_FOLDERS.includes(folder)) bad('올릴 수 없는 위치입니다.', 'invalid_folder');
    if (file.size > MEDIA_MAX_BYTES) fail(413, '이미지는 5MB까지 올릴 수 있습니다.', 'file_too_large');
    const buffer = await file.arrayBuffer();
    const type = sniffImage(new Uint8Array(buffer.slice(0, 12)));
    if (!type || !MEDIA_TYPES[type]) bad('JPG, PNG, WEBP, GIF 이미지만 올릴 수 있습니다.', 'unsupported_type');
    const name = `${uuid()}.${MEDIA_TYPES[type]}`;
    await ctx.env.FILES.put(`public-site-media/${folder}/${name}`, buffer, {
      httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' },
    });
    return { url: `/api/gw/public-media/${folder}/${name}` };
  });

  router.add('GET', '/api/gw/public-media/:folder/:file', async (ctx) => {
    const { folder, file } = ctx.params;
    const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    if (!MEDIA_FOLDERS.includes(folder) || !MEDIA_FILE_RE.test(file)) return notFound();
    const object = await ctx.env.FILES.get(`public-site-media/${folder}/${file}`);
    if (!object) return notFound();
    return new Response(object.body, {
      headers: {
        'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        ETag: object.httpEtag,
      },
    });
  });
}
