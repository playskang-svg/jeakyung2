// Paths that must never be indexed by search engines (internal/private or noindex-marked areas).
// Mirrors the noindex rules the old vercel.json headers config applied.
import { handleChat, handleChatStatus } from './chat/handler.js';
import { pollWebmailAll } from './api/routes/webmail.js';
import { handleInquiry, handleInquiryStatus, purgeOldInquiries } from './inquiry/handler.js';
import { generateSitemap, generateRss, fetchArticles } from './feed.js';
import { getPublicArticle, getPublicArticleBySlug, listPublicArticles } from './api/lib/publicSite.js';
import { boardMeta, boardHeadExtras, boardArticleSsr, boardListSsr, boardListLd, boardPath, llmsTxt } from './boardSeo.js';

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
import { logExternalActivity } from './api/lib/activityLog.js';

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
  // 그룹웨어(www/apex/b 중 어느 호스트로 열어도) 안에서 /hl-safety-eval/ 같은
  // 자기 페이지를 iframe 으로 담을 수 있게 자기 도메인 호스트들을 허용한다.
  // X-Frame-Options SAMEORIGIN 만으로는 www ↔ apex 처럼 호스트가 다르면 막힌다.
  headers.set('Content-Security-Policy', "frame-ancestors 'self' https://jeakyung.com https://www.jeakyung.com https://b.jeakyung.com");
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
    // 5분마다: 회사 메일 새 메일 확인(그룹웨어 알림 + 휴대폰 알림톡). 다른 작업은 하지 않는다.
    if (event?.cron === '*/5 * * * *') {
      ctx.waitUntil(pollWebmailAll(env, ctx).catch((e) => console.error('webmail poll', e?.message || e)));
      return;
    }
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
    if (url.pathname.startsWith('/api/calendar/events')) {
      const res = await handleCalendarWrite(request, env, url);
      if (res.status < 400 && request.method !== 'GET') {
        const label = request.method === 'DELETE' ? '일정 삭제' : request.method === 'PATCH' ? '일정 수정' : '일정 등록';
        ctx.waitUntil(logExternalActivity(env, request, `calendar.${request.method.toLowerCase()}`, label, url.pathname.split('/').pop()));
      }
      return res;
    }
    if (url.pathname === '/api/docs') {
      const res = await handleDocs(request, env);
      if (res.status < 400 && request.method === 'POST') {
        ctx.waitUntil(logExternalActivity(env, request, 'docs.create', '구글 문서/시트 생성'));
      }
      return res;
    }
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
    // /services/ 기본 주소에는 서비스 하나를 고르는 값(?service=)이 없다. 그 상태로
    // React 화면을 띄우면 "이 서비스를 찾을 수 없습니다"만 남으므로, 대표 주소에서는
    // 다섯 서비스를 안내하는 정적 페이지(services/overview.html)를 그대로 내보낸다.
    // ?service= 값이 있는 목록·본문 화면은 지금처럼 아래 React 경로가 맡는다.
    if ((url.pathname === '/services/' || url.pathname === '/services')
      && !url.searchParams.get('service') && !url.searchParams.get('article')) {
      try {
        // Cloudflare Assets 는 .html 파일을 확장자 없는 주소로 내보낸다(기본 html_handling).
        // 설정이 바뀌어 반대 방향으로 넘겨도 받을 수 있게 한 번만 따라간다.
        let overview = await env.ASSETS.fetch(new Request(new URL('/services/overview', url), request));
        if (overview.status >= 300 && overview.status < 400) {
          const location = overview.headers.get('location');
          if (location) overview = await env.ASSETS.fetch(new Request(new URL(location, url), request));
        }
        if (overview.status === 200) {
          const withHeaders = applyCommonHeaders(overview, url.pathname);
          withHeaders.headers.set('Cache-Control', 'public, max-age=600');
          return withHeaders;
        }
      } catch {
        // 정적 안내를 받지 못하면 아래 기본 자산 응답으로 넘어간다.
      }
    }

    const lastSegment = url.pathname.split('/').pop() || '';
    const isFile = lastSegment.includes('.');

    if (url.pathname === '/llms.txt') {
      const [board, news] = await Promise.all([
        listPublicArticles(env, { limit: 50, serviceKey: 'board' }).catch(() => []),
        listPublicArticles(env, { limit: 50 }).catch(() => []),
      ]);
      return new Response(llmsTxt(board, news), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
    }
    // 게시판 글 고유 주소 /board/<slug>/ : 같은 게시판 화면(board/index.html)에 그 글의 메타태그·구조화 데이터·본문을 채워 보낸다.
    const boardMatch = /^\/board\/([^/]+)\/?$/.exec(url.pathname);
    if (boardMatch && !isFile) return serveBoardArticle(request, env, url, boardMatch[1]);
    // 예전 방식(?article=<id>)으로 들어오면 고유 주소로 영구 이동.
    if ((url.pathname === '/board/' || url.pathname === '/board') && url.searchParams.get('article')) {
      const old = await getPublicArticle(env, url.searchParams.get('article')).catch(() => null);
      if (old?.slug && old.service_key === 'board') return Response.redirect(new URL(boardPath(old.slug), CANONICAL_ORIGIN).href, 301);
    }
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

      if (url.pathname === '/board/' || url.pathname === '/board') {
        try {
          const list = await listPublicArticles(env, { limit: 50, serviceKey: 'board' });
          response = new HTMLRewriter()
            .on('head', { element(e) { e.append(boardListLd(list), { html: true }); } })
            .on('main#main-content', { element(e) { e.setInnerContent(boardListSsr(list), { html: true }); } })
            .transform(response);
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

// 게시판 글 한 편을 검색엔진이 읽을 수 있게 서버에서 채운다. 없는 주소면 404 + noindex.
async function serveBoardArticle(request, env, url, rawSlug) {
  let slug;
  try { slug = decodeURIComponent(rawSlug).normalize('NFC'); } catch { slug = ''; }
  if (!url.pathname.endsWith('/')) return Response.redirect(new URL(`${url.pathname}/${url.search}`, url.origin).href, 301);
  const article = slug ? await getPublicArticleBySlug(env, slug).catch(() => null) : null;
  const shell = await env.ASSETS.fetch(new Request(new URL('/board/', url.origin), request));
  let response;
  if (!article) {
    response = new HTMLRewriter()
      .on('head', { element(e) { e.append('<meta name="robots" content="noindex, follow">', { html: true }); } })
      .transform(shell);
    response = new Response(response.body, { status: 404, headers: response.headers });
  } else {
    const m = boardMeta(article);
    const set = (attr, value) => ({ element(e) { e.setAttribute(attr, value); } });
    response = new HTMLRewriter()
      .on('title', { element(e) { e.setInnerContent(m.pageTitle); } })
      .on('meta[name="description"]', set('content', m.description))
      .on('meta[name="keywords"]', { element(e) { e.remove(); } })
      .on('meta[name="robots"]', { element(e) { e.remove(); } })
      .on('meta[property="og:type"]', set('content', 'article'))
      .on('meta[property="og:title"]', set('content', m.pageTitle))
      .on('meta[property="og:description"]', set('content', m.description))
      .on('meta[property="og:url"]', set('content', m.url))
      .on('meta[property="og:image"]', set('content', m.image))
      .on('meta[property="og:image:alt"]', set('content', m.title))
      .on('meta[property="og:image:width"]', { element(e) { e.remove(); } })
      .on('meta[property="og:image:height"]', { element(e) { e.remove(); } })
      .on('link[rel="canonical"]', set('href', m.url))
      .on('head', { element(e) { e.append(boardHeadExtras(article), { html: true }); } })
      .on('main#main-content', { element(e) { e.setInnerContent(boardArticleSsr(article), { html: true }); } })
      .transform(shell);
  }
  const out = applyCommonHeaders(response, url.pathname);
  out.headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  return out;
}