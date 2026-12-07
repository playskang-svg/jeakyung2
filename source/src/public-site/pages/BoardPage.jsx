import { useCallback, useEffect, useMemo, useState } from 'react';

import '../../shared/popup/popup.css';
import { ArticleDialog } from '../components/home/NewsSection.jsx';

// 홈페이지 '게시판'. 글은 그룹웨어 관리자 화면(사이트 글 관리)에서 '홈페이지 게시판'으로 골라 쓴 글만 나온다
// (site_articles.service_key = 'board'). 방문자(외부인)는 읽기만 하고 글쓰기·댓글은 없다.
// 목록은 표 모양, 제목을 누르면 홈 '소식/정보'에서 쓰던 그 팝업으로 본문이 열린다.
const BOARD_KEY = 'board';
const LIMIT = 50;
const PAGE_SIZE = 15;
const ALL = '__all__';

const shortDate = (value) => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
};

const articleParam = () => new URLSearchParams(window.location.search).get('article');

export default function BoardPage() {
  const [articles, setArticles] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [category, setCategory] = useState(ALL);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [active, setActive] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [{ publicSupabase }, { getPublicServiceArticles }] = await Promise.all([
          import('../../shared/supabaseAnon.js'),
          import('../../shared/siteArticles/siteArticleService.js'),
        ]);
        if (!alive) return;
        if (!publicSupabase) { setFailed(true); return; }
        setArticles(await getPublicServiceArticles(publicSupabase, BOARD_KEY, LIMIT));
      } catch {
        if (alive) setFailed(true);
      } finally {
        if (alive) setLoaded(true);
      }
    })();
    return () => { alive = false; };
  }, []);

  const openArticle = useCallback(async (article, { push = true } = {}) => {
    setActive(article);
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    if (push) {
      const url = new URL(window.location.href);
      url.searchParams.set('article', article.id);
      window.history.pushState({ article: article.id }, '', url);
    }
    try {
      const [{ publicSupabase }, { getPublicSiteArticle }] = await Promise.all([
        import('../../shared/supabaseAnon.js'),
        import('../../shared/siteArticles/siteArticleService.js'),
      ]);
      const found = await getPublicSiteArticle(publicSupabase, article.id);
      if (!found) throw new Error('not_found');
      setDetail(found);
    } catch {
      setDetailError('본문을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const closeArticle = useCallback(() => {
    setActive(null);
    if (articleParam()) {
      const url = new URL(window.location.href);
      url.searchParams.delete('article');
      window.history.pushState({}, '', url);
    }
  }, []);

  // 주소에 ?article= 이 있으면 바로 연다(공유 링크). 브라우저 뒤로가기는 팝업을 닫는다.
  useEffect(() => {
    if (!loaded) return undefined;
    const id = articleParam();
    if (id) {
      const found = articles.find((a) => a.id === id);
      if (found) openArticle(found, { push: false });
    }
    const onPop = () => {
      const pid = articleParam();
      if (!pid) { setActive(null); return; }
      const found = articles.find((a) => a.id === pid);
      if (found) openArticle(found, { push: false });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [loaded, articles, openArticle]);

  const categories = useMemo(() => [...new Set(articles.map((a) => a.category).filter(Boolean))], [articles]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return articles.filter((a) => (category === ALL || (a.category || '') === category)
      && (!q || `${a.title} ${a.summary ?? ''}`.toLowerCase().includes(q)));
  }, [articles, category, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const rows = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  // 글 번호: 오래된 글이 1번. 고정글은 번호 대신 '공지'.
  const numberOf = (article) => filtered.length - filtered.indexOf(article);

  return (
    <>
      <section className="policy-hero news-page-hero">
        <div className="content-width">
          <span className="eyebrow eyebrow-light"><i /> Board</span>
          <h1>게시판</h1>
          <p>재경로지스｜물류의 공지와 안내 글입니다. 제목을 누르면 내용을 볼 수 있습니다.</p>
        </div>
      </section>

      <section className="news-page section site-board">
        <div className="content-width">
          <div className="site-board-toolbar">
            {categories.length > 0 && (
              <nav className="news-categories" aria-label="분류 선택">
                {[[ALL, '전체'], ...categories.map((name) => [name, name])].map(([value, label]) => (
                  <button key={value} type="button" className={`news-category${category === value ? ' is-active' : ''}`}
                    aria-pressed={category === value} onClick={() => { setCategory(value); setPage(1); }}>
                    {label}
                  </button>
                ))}
              </nav>
            )}
            <form className="site-board-search" role="search" onSubmit={(e) => e.preventDefault()}>
              <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="제목·내용 검색" aria-label="게시판 검색" />
            </form>
          </div>

          <p className="site-board-count">전체 <b>{filtered.length}</b>건</p>
          <table className="site-board-table">
            <colgroup><col className="col-no" /><col className="col-cat" /><col /><col className="col-date" /></colgroup>
            <thead>
              <tr><th scope="col">번호</th><th scope="col">분류</th><th scope="col">제목</th><th scope="col">작성일</th></tr>
            </thead>
            <tbody>
              {!loaded && <tr><td colSpan={4} className="site-board-empty">불러오는 중입니다…</td></tr>}
              {loaded && rows.length === 0 && (
                <tr><td colSpan={4} className="site-board-empty">
                  {failed ? '게시판을 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.'
                    : articles.length === 0 ? '아직 등록된 글이 없습니다.' : '조건에 맞는 글이 없습니다.'}
                </td></tr>
              )}
              {loaded && rows.map((article) => (
                <tr key={article.id} className={article.is_pinned ? 'is-pinned' : undefined}>
                  <td className="col-no">{article.is_pinned ? <span className="site-board-notice">공지</span> : numberOf(article)}</td>
                  <td className="col-cat">{article.category || '-'}</td>
                  <td className="col-title">
                    <button type="button" onClick={() => openArticle(article)}>
                      <span>{article.title}</span>
                    </button>
                    {article.summary && <small>{article.summary}</small>}
                  </td>
                  <td className="col-date"><time dateTime={article.published_at}>{shortDate(article.published_at)}</time></td>
                </tr>
              ))}
            </tbody>
          </table>

          {pages > 1 && (
            <nav className="site-board-pages" aria-label="쪽 이동">
              <button type="button" onClick={() => setPage(current - 1)} disabled={current <= 1} aria-label="이전 쪽">‹</button>
              {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                <button key={n} type="button" className={n === current ? 'is-active' : undefined} aria-current={n === current ? 'page' : undefined} onClick={() => setPage(n)}>{n}</button>
              ))}
              <button type="button" onClick={() => setPage(current + 1)} disabled={current >= pages} aria-label="다음 쪽">›</button>
            </nav>
          )}
          <p className="site-board-readonly">이 게시판은 읽기 전용입니다. 문의는 상단의 &lsquo;빠른 상담하기&rsquo;를 이용해 주세요.</p>
        </div>
      </section>

      {active && (
        <ArticleDialog article={active} detail={detail} loading={detailLoading} error={detailError} onClose={closeArticle} />
      )}
    </>
  );
}
