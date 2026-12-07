// 공개 사이트 글 조회. rpc(get_public_site_*), 사이트맵/RSS(feed.js), 뉴스 SSR·OG(worker.js)가 같은 쿼리를 쓴다.
// 로그인 없이 호출되므로 게시된 글(활성·보관 안 함·발행 시각 지남)만 돌려준다.
import { all, nowIso } from './db.js';

// shortcut: isolate 메모리 캐시 60초(D1 읽기·요청 절약). 글을 고친 뒤 최대 60초 늦게 반영되고, isolate 마다 따로라 완전한 공유 캐시는 아니다.
const memo = new Map();
async function cached(key, load) {
  const hit = memo.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const value = await load();
  if (memo.size > 200) memo.clear();
  memo.set(key, { value, exp: Date.now() + 60_000 });
  return value;
}

const clampLimit = (limit) => Math.max(1, Math.min(Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 12, 50));

// 목록 카드 썸네일: 지정한 썸네일이 없으면 본문 맨 앞 이미지를 쓴다(안전한 주소만).
// shortcut: 본문 앞 20000자만 훑는다(무료 플랜 CPU 한도). 첫 이미지가 그보다 뒤에 있으면 썸네일 없음으로 나온다.
const IMG_SRC = /<img[^>]+src="([^"]+)"/i;
function firstArticleImage(head) {
  const found = IMG_SRC.exec(head || '')?.[1];
  return found && /^(https:\/\/|\/)/i.test(found) ? found : null;
}

// service_key 가 undefined 면 소식/정보(서비스 칼럼 제외), 값이 있으면 그 서비스 칼럼만.
export const listPublicArticles = (env, opts = {}) =>
  cached(`list:${opts.limit ?? 12}:${opts.serviceKey === undefined ? '-' : opts.serviceKey}`, () => queryPublicArticles(env, opts));

async function queryPublicArticles(env, { limit = 12, serviceKey } = {}) {
  const key = serviceKey === undefined ? null : String(serviceKey ?? '').trim();
  if (serviceKey !== undefined && !key) return [];
  const rows = await all(env,
    `SELECT id, title, category, summary, author, thumbnail_url, published_at, is_pinned, slug, updated_at,
            CASE WHEN thumbnail_url IS NULL THEN substr(content_html, 1, 20000) END AS head
       FROM site_articles
      WHERE is_active = 1 AND archived_at IS NULL AND published_at <= ?
        AND ${key === null ? 'service_key IS NULL' : 'service_key = ?'}
      ORDER BY is_pinned DESC, published_at DESC, sort_order, created_at DESC
      LIMIT ?`,
    ...[nowIso(), ...(key === null ? [] : [key]), clampLimit(limit)]);
  return rows.map(({ head, ...row }) => ({ ...row, is_pinned: !!row.is_pinned, thumbnail_url: row.thumbnail_url ?? firstArticleImage(head) }));
}

// 본문까지. 원본 get_public_site_article 처럼 서비스 칼럼도 id 로 열린다. 없으면 null.
export const getPublicArticle = (env, id) => (id ? cached(`one:${id}`, () => queryPublicArticle(env, id)) : null);

async function queryPublicArticle(env, id) {
  const rows = await all(env,
    `SELECT id, title, category, summary, author, thumbnail_url, content_html, published_at, updated_at,
            service_key, slug, seo_title, meta_description, keywords, faq_json
       FROM site_articles
      WHERE id = ? AND is_active = 1 AND archived_at IS NULL AND published_at <= ?`, String(id), nowIso());
  return rows[0] ?? null;
}

// 게시판 글을 주소(/board/<slug>/)로 찾는다. 검색엔진용 서버 렌더링과 화면이 같이 쓴다.
export const getPublicArticleBySlug = (env, slug) => (slug ? cached(`slug:${slug}`, () => queryPublicArticleBySlug(env, slug)) : null);

async function queryPublicArticleBySlug(env, slug) {
  const rows = await all(env,
    `SELECT id, title, category, summary, author, thumbnail_url, content_html, published_at, updated_at,
            service_key, slug, seo_title, meta_description, keywords, faq_json
       FROM site_articles
      WHERE slug = ? AND service_key = 'board' AND is_active = 1 AND archived_at IS NULL AND published_at <= ?`, String(slug), nowIso());
  return rows[0] ?? null;
}