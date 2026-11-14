// Paths that must never be indexed by search engines (internal/private or noindex-marked areas).
// Mirrors the noindex rules the old vercel.json headers config applied.
import { handleChat, handleChatStatus } from './chat/handler.js';
import { generateSitemap, generateRss, fetchArticles } from './feed.js';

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
import { handleCalendar } from './calendar/handler.js';
import { handleCalendarFile, handleCalendarWrite, handleDocs } from './calendar/google.js';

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
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/chat/status') return handleChatStatus(request, env);
    if (url.pathname === '/api/chat') return handleChat(request, env);
    if (url.pathname === '/api/calendar') return handleCalendar(request, env);
    if (url.pathname === '/api/calendar/file') return handleCalendarFile(request, env, url);
    if (url.pathname.startsWith('/api/calendar/events')) return handleCalendarWrite(request, env, url);
    if (url.pathname === '/api/docs') return handleDocs(request, env);
    if (url.pathname === '/sitemap.xml') {
      const xml = await generateSitemap();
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
      const xml = await generateRss();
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
          const rpcRes = await fetch('https://vzswlvumcdxnryrfwkkl.supabase.co/rest/v1/rpc/get_public_site_article', {
            method: 'POST',
            headers: {
              'apikey': 'sb_publishable_Jl43SzCeIQ90W-yYKgCQNA_2bS1K7Sd',
              'Authorization': 'Bearer sb_publishable_Jl43SzCeIQ90W-yYKgCQNA_2bS1K7Sd',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ p_id: articleId }),
          });
          if (rpcRes.ok) {
            const data = await rpcRes.json();
            const article = Array.isArray(data) ? data[0] : data;
            if (article && article.title) {
              const pageTitle = `${article.title} | 재경로지스｜물류`;
              const summary = (article.summary || article.title || '').replace(/\s+/g, ' ').trim();
              const thumb = article.thumbnail_url || 'https://jeakyung.com/og-image.png';

              const rewriter = new HTMLRewriter()
                .on('title', { element(e) { e.setInnerContent(pageTitle); } })
                .on('meta[property="og:title"]', { element(e) { e.setAttribute('content', pageTitle); } })
                .on('meta[property="og:description"]', { element(e) { e.setAttribute('content', summary); } })
                .on('meta[property="og:image"]', { element(e) { e.setAttribute('content', thumb); } })
                .on('meta[property="og:image:alt"]', { element(e) { e.setAttribute('content', article.title); } })
                .on('meta[property="og:image:width"]', { element(e) { e.remove(); } })
                .on('meta[property="og:image:height"]', { element(e) { e.remove(); } })
                .on('meta[property="og:url"]', { element(e) { e.setAttribute('content', request.url); } })
                .on('link[rel="canonical"]', { element(e) { e.setAttribute('href', request.url); } })
                .on('meta[name="description"]', { element(e) { e.setAttribute('content', summary); } })
                .on('main#main-content', { element(e) { e.setInnerContent(articleSsrHtml(article), { html: true }); } });

              response = rewriter.transform(response);
            }
          }
        } catch {
          // fallback silently
        }
      }

      if (!articleId && (url.pathname === '/news/' || url.pathname === '/news')) {
        try {
          const articles = await fetchArticles();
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
