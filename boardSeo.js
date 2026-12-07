// 홈페이지 게시판(/board/)의 검색최적화. 글마다 고유 주소(/board/<slug>/)를 주고,
// 검색엔진·AI 크롤러가 스크립트를 돌리지 않아도 읽을 수 있게 서버에서 본문·메타태그·구조화 데이터를 채운다.
//   SEO: title·description·keywords·canonical·og·twitter·robots, 사이트맵 lastmod
//   AEO: 맨 앞 '핵심 요약'(답 먼저) + FAQ 본문 + FAQPage 구조화 데이터, speakable
//   GEO: BlogPosting·BreadcrumbList·Organization 구조화 데이터, /llms.txt 목록
export const SITE_ORIGIN = 'https://jeakyung.com';
const SITE_NAME = '재경로지스｜물류';
const ORG_NAME = '유한회사 재경로지스';

export const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
const plain = (html) => String(html ?? '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trim()}…` : s);

export const boardPath = (slug) => `/board/${encodeURIComponent(slug)}/`;
export const boardUrl = (slug) => `${SITE_ORIGIN}${boardPath(slug)}`;
export const parseFaq = (value) => {
  try {
    const list = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(list) ? list.filter((f) => f && f.q && f.a) : [];
  } catch { return []; }
};

export function boardMeta(article) {
  const title = article.seo_title || article.title;
  const description = cut(article.meta_description || article.summary || plain(article.content_html), 160);
  const image = new URL(article.thumbnail_url || '/og-image.png', SITE_ORIGIN).href;
  return {
    title, description, image,
    pageTitle: `${title} | ${SITE_NAME}`,
    url: boardUrl(article.slug),
    keywords: article.keywords || '',
    faq: parseFaq(article.faq_json),
  };
}

// <head> 끝에 덧붙이는 태그들(기존 index.html 에 없는 것만).
export function boardHeadExtras(article) {
  const m = boardMeta(article);
  const published = article.published_at;
  const modified = article.updated_at || published;
  const tags = [
    m.keywords && `<meta name="keywords" content="${esc(m.keywords)}">`,
    '<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">',
    `<meta property="article:published_time" content="${esc(published)}">`,
    `<meta property="article:modified_time" content="${esc(modified)}">`,
    article.category && `<meta property="article:section" content="${esc(article.category)}">`,
    ...String(m.keywords).split(',').map((k) => k.trim()).filter(Boolean).map((k) => `<meta property="article:tag" content="${esc(k)}">`),
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${esc(m.pageTitle)}">`,
    `<meta name="twitter:description" content="${esc(m.description)}">`,
    `<meta name="twitter:image" content="${esc(m.image)}">`,
    ld({
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: cut(m.title, 110),
      description: m.description,
      image: [m.image],
      datePublished: published,
      dateModified: modified,
      inLanguage: 'ko-KR',
      url: m.url,
      mainEntityOfPage: { '@type': 'WebPage', '@id': m.url },
      ...(article.category ? { articleSection: article.category } : {}),
      ...(m.keywords ? { keywords: m.keywords } : {}),
      author: { '@type': 'Organization', name: article.author || SITE_NAME, url: SITE_ORIGIN },
      publisher: { '@type': 'Organization', name: ORG_NAME, url: SITE_ORIGIN, logo: { '@type': 'ImageObject', url: `${SITE_ORIGIN}/apple-touch-icon.png` } },
      speakable: { '@type': 'SpeakableSpecification', cssSelector: ['.board-ssr h1', '.board-answer'] },
    }),
    ld({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '홈', item: `${SITE_ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: '게시판', item: `${SITE_ORIGIN}/board/` },
        { '@type': 'ListItem', position: 3, name: m.title, item: m.url },
      ],
    }),
    m.faq.length && ld({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: m.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
    }),
  ];
  return tags.filter(Boolean).join('\n');
}

// 검색엔진이 읽는 본문(브라우저에서는 React 화면이 덮어쓴다).
export function boardArticleSsr(article) {
  const m = boardMeta(article);
  const date = String(article.published_at || '').slice(0, 10);
  return `<article class="content-width board-ssr">
<nav aria-label="현재 위치"><a href="/">홈</a> › <a href="/board/">게시판</a></nav>
<p>${esc(article.category || '')}${date ? ` · <time datetime="${esc(article.published_at)}">${date}</time>` : ''}${article.author ? ` · ${esc(article.author)}` : ''}</p>
<h1>${esc(article.title)}</h1>
${article.summary ? `<section class="board-answer" aria-label="핵심 요약"><h2>핵심 요약</h2><p>${esc(article.summary)}</p></section>` : ''}
${article.content_html || ''}
${m.faq.length ? `<section class="board-faq" aria-label="자주 묻는 질문"><h2>자주 묻는 질문</h2>${m.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}</section>` : ''}
<p><a href="/board/">← 게시판 목록</a></p>
</article>`;
}

export function boardListSsr(articles) {
  const items = articles.filter((a) => a.slug).map((a) => `<li><a href="${boardPath(a.slug)}">${esc(a.title)}</a>${a.published_at ? ` <small>${String(a.published_at).slice(0, 10)}</small>` : ''}${a.summary ? `<p>${esc(a.summary)}</p>` : ''}</li>`).join('\n');
  return `<section class="content-width board-ssr">
<h1>게시판</h1>
<p>${SITE_NAME}의 공지와 안내 글입니다.</p>
<ul>${items}</ul>
</section>`;
}

export function boardListLd(articles) {
  return ld({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: `게시판 | ${SITE_NAME}`,
    url: `${SITE_ORIGIN}/board/`,
    inLanguage: 'ko-KR',
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: articles.filter((a) => a.slug).map((a, i) => ({ '@type': 'ListItem', position: i + 1, url: boardUrl(a.slug), name: a.title })),
    },
  });
}

// AI 검색(GEO)용 안내 파일. 사이트 소개와 공개 글 주소를 사람이 읽는 글로 정리한다(llmstxt.org 형식).
export function llmsTxt(boardArticles, newsArticles) {
  const line = (title, url, summary) => `- [${title}](${url})${summary ? `: ${cut(summary.replace(/\s+/g, ' '), 160)}` : ''}`;
  return [
    `# ${SITE_NAME}`,
    '',
    '> 유한회사 재경로지스는 광주광역시에 본사를 둔 물류 회사로, 3PL 물류대행과 신선식품 풀필먼트를 중심으로 기업운송·보관물류·물류컨설팅을 제공합니다.',
    '',
    '## 주요 페이지',
    line('홈', `${SITE_ORIGIN}/`, '회사 소개, 서비스, 상담 준비, 찾아오시는 길, FAQ'),
    line('서비스', `${SITE_ORIGIN}/services/`, '서비스별 칼럼과 자주 묻는 질문'),
    line('소식/정보', `${SITE_ORIGIN}/news/`, '물류 동향과 회사 소식'),
    line('게시판', `${SITE_ORIGIN}/board/`, '공지와 안내 글'),
    '',
    '## 게시판',
    ...boardArticles.filter((a) => a.slug).map((a) => line(a.title, boardUrl(a.slug), a.summary)),
    '',
    '## 소식/정보',
    ...newsArticles.map((a) => line(a.title, `${SITE_ORIGIN}/news/?article=${encodeURIComponent(a.id)}`, a.summary)),
    '',
  ].join('\n');
}
