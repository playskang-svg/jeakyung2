// 홈페이지 게시판 글의 검색최적화 입력(SEO·GEO·AEO). SiteArticleAdminPanel 에서 '홈페이지 게시판'을 고르면 나타난다.
// 고유 주소(슬러그), 검색 제목·설명, 핵심어, 자주 묻는 질문(FAQ)을 받고, 구글 검색 결과 미리보기와 점검표를 보여 준다.
const slugify = (text) => String(text ?? '').toLowerCase().normalize('NFC')
  .replace(/[^a-z0-9가-힣\s-]/g, ' ').trim().replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
const plain = (html) => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

function checks(form) {
  const title = form.seo_title || form.title || '';
  const desc = form.meta_description || form.summary || '';
  const keywords = String(form.keywords || '').split(',').map((k) => k.trim()).filter(Boolean);
  const main = keywords[0] || '';
  const body = plain(form.content_html);
  const html = String(form.content_html || '');
  const faq = (form.faq || []).filter((f) => f.q && f.a);
  const imgs = html.match(/<img\b[^>]*>/gi) || [];
  const noAlt = imgs.filter((t) => !/\balt="[^"]+"/i.test(t)).length;
  return [
    [title.length >= 15 && title.length <= 60, `검색 제목 15~60자 (지금 ${title.length}자)`],
    [!!main && title.includes(main), main ? `검색 제목에 핵심어 '${main}' 포함` : '핵심어를 하나 이상 적기'],
    [desc.length >= 70 && desc.length <= 160, `검색 설명 70~160자 (지금 ${desc.length}자)`],
    [!!form.summary && form.summary.length >= 40, '요약(핵심 요약)에 질문의 답을 먼저 한두 문장으로 (AEO)'],
    [!!main && body.slice(0, 300).includes(main), main ? `본문 첫 부분(300자 안)에 핵심어 '${main}'` : '본문 첫 부분에 핵심어'],
    [/<h[23]\b/i.test(html), '본문에 소제목(H2/H3) 사용'],
    [body.length >= 800, `본문 800자 이상 (지금 ${body.length}자)`],
    [faq.length >= 2, `자주 묻는 질문 2개 이상 (지금 ${faq.length}개)`],
    [imgs.length === 0 || noAlt === 0, imgs.length ? `이미지 설명(alt) 모두 입력 (빠진 것 ${noAlt}개)` : '이미지가 있으면 설명(alt) 넣기'],
    [/<a\b[^>]*href=/i.test(html), '공식 출처나 관련 글 링크 1개 이상 (GEO 신뢰도)'],
  ];
}

export default function BoardSeoFields({ form, patch }) {
  const slug = form.slug || slugify(form.title);
  const url = `https://jeakyung.com/board/${slug || '…'}/`;
  const title = form.seo_title || form.title || '제목';
  const desc = form.meta_description || form.summary || '검색 설명이 여기에 보입니다.';
  const faq = form.faq?.length ? form.faq : [];
  const setFaq = (next) => patch({ faq: next });
  const list = checks(form);
  const passed = list.filter(([ok]) => ok).length;

  return (
    <fieldset className="gw-builder-fieldset gw-seo-fieldset">
      <legend>검색 최적화 (SEO · GEO · AEO)</legend>
      <p className="gw-field-hint">홈페이지 게시판 글은 <strong>글마다 고유 주소</strong>로 발행되고, 검색엔진·AI가 읽는 제목·설명·구조화 데이터(글·이동경로·FAQ)가 자동으로 붙습니다. 사이트맵·RSS·llms.txt 에도 자동으로 올라갑니다.</p>
      <div className="gw-admin-form-grid">
        <label className="gw-field gw-field--full">
          <span>주소(슬러그) — 비우면 제목으로 자동</span>
          <input value={form.slug || ''} maxLength={80} placeholder={slugify(form.title) || '예: 3pl-물류대행-비용'}
            onChange={(e) => patch({ slug: e.target.value })} onBlur={(e) => patch({ slug: slugify(e.target.value) })} />
          <small className="gw-field-hint">{url} · 한글·영문 소문자·숫자·하이픈만. 발행 뒤에는 바꾸지 않는 편이 좋습니다(검색 순위가 초기화됨).</small>
        </label>
        <label className="gw-field gw-field--full">
          <span>검색 제목 (비우면 글 제목) — {(form.seo_title || '').length}/60</span>
          <input value={form.seo_title || ''} maxLength={70} placeholder={form.title} onChange={(e) => patch({ seo_title: e.target.value })} />
        </label>
        <label className="gw-field gw-field--full">
          <span>검색 설명 (메타 디스크립션, 비우면 요약) — {(form.meta_description || '').length}/160</span>
          <textarea rows={2} maxLength={200} value={form.meta_description || ''} placeholder="검색 결과 제목 아래 보이는 문장. 누가·무엇을·어떻게를 한두 문장으로." onChange={(e) => patch({ meta_description: e.target.value })} />
        </label>
        <label className="gw-field gw-field--full">
          <span>핵심어 (쉼표로 구분, 첫 번째가 주 키워드)</span>
          <input value={form.keywords || ''} placeholder="예: 3PL 물류대행, 물류대행 비용, 광주 물류창고" onChange={(e) => patch({ keywords: e.target.value })} />
        </label>
      </div>

      <div className="gw-seo-faq">
        <div className="gw-seo-faq-head">
          <strong>자주 묻는 질문 (FAQ · AEO)</strong>
          <button type="button" className="gw-secondary-button" onClick={() => setFaq([...faq, { q: '', a: '' }])} disabled={faq.length >= 10}>+ 질문 추가</button>
        </div>
        <p className="gw-field-hint">본문 아래에 질문·답으로 보이고, 구글 FAQ 구조화 데이터로도 들어갑니다. 답은 첫 문장에서 바로 결론을 말하세요.</p>
        {faq.map((f, i) => (
          <div className="gw-seo-faq-row" key={i}>
            <input value={f.q} maxLength={200} placeholder={`질문 ${i + 1}`} onChange={(e) => setFaq(faq.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)))} />
            <textarea rows={2} value={f.a} maxLength={1500} placeholder="답" onChange={(e) => setFaq(faq.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)))} />
            <button type="button" className="gw-secondary-button" onClick={() => setFaq(faq.filter((_, j) => j !== i))} aria-label={`질문 ${i + 1} 지우기`}>삭제</button>
          </div>
        ))}
      </div>

      <div className="gw-seo-preview" aria-label="구글 검색 결과 미리보기">
        <small>검색 결과 미리보기</small>
        <span className="gw-seo-preview-url">jeakyung.com › board › {slug || '…'}</span>
        <span className="gw-seo-preview-title">{title.length > 60 ? `${title.slice(0, 59)}…` : title} | 재경로지스｜물류</span>
        <span className="gw-seo-preview-desc">{desc.length > 160 ? `${desc.slice(0, 159)}…` : desc}</span>
      </div>

      <div className="gw-seo-checks">
        <strong>발행 전 점검 {passed}/{list.length}</strong>
        <ul>{list.map(([ok, label]) => <li key={label} className={ok ? 'is-ok' : 'is-todo'}>{ok ? '✅' : '⬜'} {label}</li>)}</ul>
      </div>
    </fieldset>
  );
}
