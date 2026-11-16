// Paths that must never be indexed by search engines (internal/private or noindex-marked areas).
// Mirrors the noindex rules the old vercel.json headers config applied.
import { handleChat, handleChatStatus } from './chat/handler.js';
import { handleInquiry, handleInquiryStatus, purgeOldInquiries } from './inquiry/handler.js';
import { generateSitemap, generateRss, fetchArticles } from './feed.js';
import { getPublicArticle } from './api/lib/publicSite.js';

// 검색엔진·광고 검토 크롤러는 스크립트를 돌리지 않아도 본문을 볼 수 있어야 한다.
// 뉴스 화면의 <main> 안에 서버에서 본문을 미리 채워 두고, 브라우저에서는 React(createRoot)가 그대로 덮어쓴다.
function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(iso) {
  return iso ? String(iso).split('T')[0] : '';
}

function articleSsrHtml(article) {
  return `<article class="content-width ssr-article">
<p><a href="/news/">← 물류 인사이트 목록</a></p>
<p>${escHtml(article.category || '')}${article.published_at ? ' · ' + fmtDate(article.published_at) : ''}${article.author ? ' · ' + escHtml(article.author) : ''}</p>
<h1>${escHtml(article.title)}</h1>
${article.summary ? `<p><strong>${escHtml(article.summary)}</strong></p>` : ''}
${article.content_html || ''}
</article>`;
}

function newsListSsrHtml(articles) {
  const items = articles
    .filter((a) => a && a.id && a.title)
    .map((a) => `<li><a href="/news/?article=${encodeURIComponent(a.id)}">${escHtml(a.title)}</a>${a.published_at ? ` <small>${fmtDate(a.published_at)}</small>` : ''}${a.summary ? `<p>${escHtml(a.summary)}</p>` : ''}</li>`)
    .join('\n');
  return `<section class="content-width ssr-news">
<h1>물류 인사이트</h1>
<p>재경로지스｜물류 편집팀이 물류 현장에서 확인한 운영 경험과 업계 동향을 정리합니다.</p>
<ul>${items}</ul>
</section>`;
}
import { handleApi } from './api/index.js';
import { runBoardAttachmentCleanup } from './api/lib/boardFiles.js';
import { purgeOldChat } from './api/lib/chatFiles.js';
import { archiveChatFiles } from './api/lib/chatArchive.js';
import { archiveMailFiles, purgeOldMail } from './api/lib/mailFiles.js';
import { collectLogisticsNews, handleLogisticsNews } from './api/lib/logisticsNews.js';
export { PresenceHub } from './api/do/presence-hub.js';
import { handleCalendar } from './calendar/handler.js';
import { handleCalendarFile, handleCalendarWrite, handleDocs } from './calendar/google.js';

// 검색·공유 태그에 쓰는 정식 주소. feed.js 의 BASE_URL 과 같은 값이다.
const CANONICAL_ORIGIN = 'https://jeakyung.com';

const NOINDEX_PREFIXES = ['/groupware', '/hl-safety-eval', '/legacy', '/notice'];

function applyCommonHeaders(response, pathname) {
  const withHeaders = new Response(response.body, response);
  const headers = withHeaders.headers;

  // Security headers (previously set by vercel.json's global "/(.*)" rule)
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Frame-Options', 'SAMEORIGIN');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (NOINDEX_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }

  if (pathname.startsWith('/assets/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (pathname === '/favicon.ico' || pathname === '/favicon.svg') {
    headers.set('Cache-Control', 'public, max-age=86400');
  } else if (pathname.endsWith('.xml')) {
    headers.set('Content-Type', pathname.endsWith('rss.xml') ? 'application/rss+xml; charset=utf-8' : 'application/xml; charset=utf-8');
    headers.set('Cache-Control', 'public, max-age=3600');
  }

  return withHeaders;
}

export default {
  // 매일 04:10(KST) 게시판 첨부 정리. wrangler.jsonc triggers.crons 와 짝이다.
  async scheduled(event, env, ctx) {
    // 물류동향(물류 전문지 RSS → AI 요약)은 하루 여러 번 돈다. 나머지 정리 작업은 새벽 한 번(10 19 * * *)만.
    ctx.waitUntil(collectLogisticsNews(env).catch((e) => console.error('logistics news', e?.message || e)));
    if (event?.cron && event.cron !== '10 19 * * *') return;
    ctx.waitUntil(runBoardAttachmentCleanup(env, { calledBy: 'schedule' }));
    ctx.waitUntil(purgeOldInquiries(env)); // 문의 접수 보유 기간(6개월) 정리
    // 직원 채팅: 첨부는 10일 뒤 구글 드라이브로 옮기고(서버에서 삭제), 그다음 30일이 지난 대화를 지운다. 순서가 중요해 한 줄로 잇는다.
    ctx.waitUntil((async () => {
      await archiveChatFiles(env).catch((e) => console.error('chat archive', e?.message || e));
      await purgeOldChat(env).catch((e) => console.error('chat purge', e?.message || e));
      // 재경사서함 첨부도 같은 방식(10일 뒤 드라이브)으로 옮기고, 보관 기간·모두 지운 쪽지를 정리한다.
      await archiveMailFiles(env).catch((e) => console.error('mail archive', e?.message || e));
      await purgeOldMail(env).catch((e) => console.error('mail purge', e?.message || e));
    })());
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/gw/')) return handleApi(request, env, ctx);
    if (url.pathname === '/api/public/logistics-news') return handleLogisticsNews(request, env);
    if (url.pathname === '/api/inquiry/status') return handleInquiryStatus(request, env);
    if (url.pathname === '/api/inquiry') return handleInquiry(request, env);
    if (url.pathname === '/api/chat/status') return handleChatStatus(request, env);
    if (url.pathname === '/api/chat') return handleChat(request, env);
    if (url.pathname === '/api/calendar') return handleCalendar(request, env);
    if (url.pathname === '/api/calendar/file') return handleCalendarFile(request, env, url);
    if (url.pathname.startsWith('/api/calendar/events')) return handleCalendarWrite(request, env, url);
    if (url.pathname === '/api/docs') return handleDocs(request, env);
    if (url.pathname === '/sitemap.xml') {
      const xml = await generateSitemap(env);
      return new Response(xml, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    if (url.pathname === '/rss.xml' || url.pathname === '/feed.xml' || url.pathname === '/rss') {
      const xml = await generateRss(env);
      return new Response(xml, {
        status: 200,
        headers: {
          'Content-Type': 'application/rss+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const lastSegment = url.pathname.split('/').pop() || '';
    const isFile = lastSegment.includes('.');

    let response = await env.ASSETS.fetch(request);

    // Fallback to /groupware/ for client-side SPA routes (not missing files)
    if (response.status === 404 && !isFile && url.pathname.startsWith('/groupware')) {
      const fallbackUrl = new URL('/groupware/', request.url);
      response = await env.ASSETS.fetch(new Request(fallbackUrl, request));
    }

    // Only process successful HTML responses further; still apply common headers to everything else.
    if (response.status !== 200) {
      return applyCommonHeaders(response, url.pathname);
    }

    // Dynamic OpenGraph metadata injection for shared articles
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      const articleId = url.searchParams.get('article');
      if (articleId && (url.pathname.startsWith('/news') || url.pathname.startsWith('/services'))) {
        try {
          const article = await getPublicArticle(env, articleId);
            if (article && article.title) {
              const pageTitle = `${article.title} | 재경로지스｜물류`;
              const summary = (article.summary || article.title || '').replace(/\s+/g, ' ').trim();
              // 검색·공유용 주소는 요청 호스트(b.jeakyung.com 등)가 아니라 정식 도메인으로 고정한다. 그래야 테스트 도메인이
              // 따로 색인되지 않고, 도메인을 옮겨도 canonical·og 값이 그대로다.
              const canonicalUrl = new URL(url.pathname + url.search, CANONICAL_ORIGIN).href;
              const thumb = new URL(article.thumbnail_url || '/og-image.png', CANONICAL_ORIGIN).href; // 상대 경로(R2 공개 이미지)도 절대 주소로

              const rewriter = new HTMLRewriter()
                .on('title', { element(e) { e.setInnerContent(pageTitle); } })
                .on('meta[property="og:title"]', { element(e) { e.setAttribute('content', pageTitle); } })
                .on('meta[property="og:description"]', { element(e) { e.setAttribute('content', summary); } })
                .on('meta[property="og:image"]', { element(e) { e.setAttribute('content', thumb); } })
                .on('meta[property="og:image:alt"]', { element(e) { e.setAttribute('content', article.title); } })
                .on('meta[property="og:image:width"]', { element(e) { e.remove(); } })
                .on('meta[property="og:image:height"]', { element(e) { e.remove(); } })
                .on('meta[property="og:url"]', { element(e) { e.setAttribute('content', canonicalUrl); } })
                .on('link[rel="canonical"]', { element(e) { e.setAttribute('href', canonicalUrl); } })
                .on('meta[name="description"]', { element(e) { e.setAttribute('content', summary); } })
                .on('main#main-content', { element(e) { e.setInnerContent(articleSsrHtml(article), { html: true }); } });

              response = rewriter.transform(response);
            }
        } catch {
          // fallback silently
        }
      }

      if (!articleId && (url.pathname === '/news/' || url.pathname === '/news')) {
        try {
          const articles = await fetchArticles(env);
          if (articles.length) {
            response = new HTMLRewriter()
              .on('main#main-content', { element(e) { e.setInnerContent(newsListSsrHtml(articles), { html: true }); } })
              .transform(response);
          }
        } catch {
          // fallback silently
        }
      }

      // Ensure HTML is never stale-cached by edge or browser
      const newResponse = applyCommonHeaders(response, url.pathname);
      newResponse.headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      newResponse.headers.set('Pragma', 'no-cache');
      newResponse.headers.set('Expires', '0');
      return newResponse;
    }

    return applyCommonHeaders(response, url.pathname);
  },
};
