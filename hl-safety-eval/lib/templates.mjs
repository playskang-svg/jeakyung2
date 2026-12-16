const SITE_TITLE = '적격수급사 안전보건평가';
const SITE_SUBTITLE = '유한회사 재경물류 안전보건관리';
const VERSION = 'v1.0';

// Computed once when this module loads — i.e. fresh on every `npm run
// build` run — instead of a hand-typed string someone has to remember to
// bump. That's the whole point: whatever day a build actually runs (because
// a source Google Doc changed, or for any other reason), the footer's
// "최종 업데이트" date follows automatically, and since every page's footer
// comes from this one BUILD_DATE constant, that update reaches every page's
// body without editing them one by one. Shifted to KST rather than plain
// UTC so a build run between 00:00–09:00 KST doesn't show yesterday's date.
function todayInKST() {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}
const BUILD_DATE = todayInKST();

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function exportUrl(doc, format) {
  const kind = doc.type === 'document' ? 'document' : 'spreadsheets';
  return `https://docs.google.com/${kind}/d/${doc.id}/export?format=${format}`;
}

function docKindLabel(doc) {
  return doc.type === 'document' ? '워드' : '엑셀';
}

function docKindFormat(doc) {
  return doc.type === 'document' ? 'docx' : 'xlsx';
}

// base='' from index.html at the site root, base='../' from docs/{no}.html.
// Every internal link in this file is relative for the same reason: the site
// may be served from a domain root (its own Netlify site) or from a subpath
// (e.g. jeakyung.com/hl-safety-eval/) — relative paths work in both.
function head(title, description, base = '') {
  return `<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow">
<meta name="description" content="${esc(description)}">
<title>${esc(title)}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.css">
<link rel="stylesheet" href="${base}assets/style.css">`;
}

// No signature image here on purpose — 염달성's signature is only inserted
// contextually inside the specific documents that actually need it (see
// SIGNATURE_TARGETS in build.mjs + insertSignatures() in clean-doc.mjs), not
// as a blanket mark on every page of the site.
function siteFooter() {
  return `<footer class="site-footer">
  <div class="wrap">
    <p>${esc(SITE_TITLE)} 웹 게시본 ${VERSION} · 최종 업데이트 ${BUILD_DATE} · 문의 유한회사 재경물류</p>
  </div>
</footer>`;
}

const CATEGORY_ORDER = ['안전보건관리체계', '실행수준', '비상상황 대응', '재해관리', '가점'];
const CATEGORY_TOTAL = {
  안전보건관리체계: 20,
  실행수준: 60,
  '비상상황 대응': 10,
  재해관리: 10,
  가점: 5,
};

function docCard(doc) {
  const wordOrExcelUrl = exportUrl(doc, docKindFormat(doc));
  const pdfUrl = exportUrl(doc, 'pdf');
  return `<article class="doc-card">
  <span class="no">${esc(doc.no)}</span>
  <h4>${esc(doc.title)}</h4>
  <p class="summary">${esc(doc.summary)}</p>
  <div class="meta-row"><span>${esc(doc.criterion)}</span><span>담당 ${esc(doc.owner)}</span></div>
  <div class="btn-row">
    <a class="btn primary" href="docs/${encodeURIComponent(doc.no)}.html">본문 보기</a>
    <a class="btn" href="${wordOrExcelUrl}">${docKindLabel(doc)} 받기</a>
    <a class="btn" href="${pdfUrl}">PDF 받기</a>
  </div>
</article>`;
}

// Deliberately no numbers here — just done / partial / not-started, so the
// page never states a score, only what's actually finished. Doubles as a
// table of contents: each row links straight to the document(s) filed
// under that evaluation criterion (matched via documents.json's own
// `criterion` field, so it can't drift out of sync with the doc list).
function checklistRow({ name, current, max }, documents) {
  let state = 'done';
  let icon = '✅';
  if (current === 0) { state = 'todo'; icon = '⬜'; }
  else if (current < max) { state = 'partial'; icon = '🔶'; }
  const related = documents.filter((d) => d.criterion === name);
  const links = related
    .map((d) => `<a href="docs/${encodeURIComponent(d.no)}.html">${esc(d.no)}. ${esc(d.title)}</a>`)
    .join('');
  return `<div class="check-row ${state}">
  <span class="check-icon">${icon}</span>
  <span class="check-name">${esc(name)}</span>
  <span class="check-docs">${links}</span>
</div>`;
}

const SCORE_ROWS = [
  { name: '1. 안전보건경영방침', current: 3, max: 5 },
  { name: '2. 안전보건목표', current: 5, max: 10 },
  { name: '3. 역할과 책임', current: 3, max: 5 },
  { name: '4. 위험성평가', current: 5, max: 20 },
  { name: '5. 안전관리(TBM)', current: 5, max: 10 },
  { name: '5. 안전관리(예방활동)', current: 10, max: 10 },
  { name: '6. 개선조치', current: 5, max: 5 },
  { name: '7. 교육관리', current: 10, max: 10 },
  { name: '8. 건강검진', current: 5, max: 5 },
  { name: '9. 비상대응체계', current: 10, max: 10 },
  { name: '10. 산업재해현황', current: 5, max: 5 },
  { name: '11. 산업재해관리', current: 5, max: 5 },
];

export function renderIndexPage(documents) {
  const grouped = new Map();
  for (const cat of CATEGORY_ORDER) grouped.set(cat, []);
  for (const doc of documents) {
    if (doc.no === '00') continue;
    if (!grouped.has(doc.category)) grouped.set(doc.category, []);
    grouped.get(doc.category).push(doc);
  }

  const categorySections = CATEGORY_ORDER.map((cat) => {
    const docs = grouped.get(cat) || [];
    if (docs.length === 0) return '';
    return `<div class="doc-category">
  <h3>${esc(cat)}<span class="cat-score">${CATEGORY_TOTAL[cat]}점</span></h3>
  <div class="doc-grid">${docs.map(docCard).join('\n')}</div>
</div>`;
  }).join('\n');

  return `<!doctype html>
<html lang="ko">
<head>
${head(SITE_TITLE, 'HL홀딩스(주) 동탄냉장 물류센터 2026년 적격수급사 안전보건 평가 제출본 웹 게시본')}
</head>
<body>
<header class="site-header">
  <div class="wrap">
    <h1>${esc(SITE_TITLE)}</h1>
    <p class="subtitle">${esc(SITE_SUBTITLE)}</p>
  </div>
</header>
<nav class="toc" aria-label="목차"><div class="wrap">
  <a href="#overview">1 사업장 개요</a>
  <a href="#checklist">2 평가항목</a>
  <a href="#documents">3 제출서류</a>
  <a href="#december">4 현장 작성·취합</a>
  <a href="#update-1230">5 12월 제출 자료</a>
  <a href="#certificates">6 교육수료증·자격</a>
  <a href="#partners">7 협력사 자료</a>
</div></nav>

<main class="wrap">

  <section class="block" id="overview">
    <h2><span class="num">1</span>사업장 개요</h2>
    <div class="overview-grid">
      <div class="overview-card"><div class="label">대표이사</div><div class="value">염달성</div></div>
      <div class="overview-card"><div class="label">원청사</div><div class="value">HL홀딩스(주)</div></div>
      <div class="overview-card"><div class="label">현장</div><div class="value">동탄냉장 물류센터</div></div>
      <div class="overview-card"><div class="label">상시근로자</div><div class="value">16명 (오전조 6 · 오후조 9 · 겸무 1)</div></div>
      <div class="overview-card"><div class="label">근무형태</div><div class="value">오전조·오후조 2교대</div></div>
      <div class="overview-card"><div class="label">현장 총괄책임자</div><div class="value">김수호 센터장</div></div>
      <div class="overview-card"><div class="label">관리감독자</div><div class="value">이혜원 과장</div></div>
    </div>
  </section>

  <section class="block" id="checklist">
    <h2><span class="num">2</span>평가항목 체크리스트</h2>
    <div class="checklist">
      ${SCORE_ROWS.map((row) => checklistRow(row, documents)).join('\n      ')}
    </div>
  </section>

  <section class="block" id="documents">
    <h2><span class="num">3</span>제출서류 (31건)</h2>
    <div class="filter-bar">
      <input type="search" id="doc-search" placeholder="문서명·번호로 검색…">
      <button class="filter-chip active" data-filter="all">전체</button>
      ${CATEGORY_ORDER.map((c) => `<button class="filter-chip" data-filter="${esc(c)}">${esc(c)}</button>`).join('\n      ')}
    </div>
    ${categorySections}
  </section>

<section class="block field-block" id="december">
    <h2><span class="num">4</span>12/30 현장 평가 대비 · 현장 작성 및 취합</h2>
    <p class="field-lead">HL 안전환경팀 현장 방문 평가 <b>12/30(수)</b> · 현장 자료 마감 <b>12/22(화)</b> · 담당 김수호 센터장(총괄) · 이혜원 과장(관리감독자)</p>
    <div class="field-links">
      <a class="field-btn" href="status.html">📊 2026-12-16 통합현황판 열기</a>
      <a class="field-btn" href="https://drive.google.com/drive/folders/1d3nqafhHpIkTyLVbzAw81fhBpblU8qmM" target="_blank" rel="noopener">📁 현장 작성 양식 폴더</a>
      <a class="field-btn" href="https://drive.google.com/file/d/171mWFgePl6Ex8cfjFE3teSiiYC11ItEt/view" target="_blank" rel="noopener">👥 근무자 명단 (12/14, 24명)</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1wrg4ahbUGARGxFcykRen1xaXfkvdpZyqmehKXagGuHA/edit" target="_blank" rel="noopener">00 작성·제출 목록</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1INiZ8wPy6beSqv9FYGQAx6b7GgAK10MnuW6ubZhE9gk/edit" target="_blank" rel="noopener">01 TBM일지</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1g48mN_FZTcsy2YNaZ7RBcmUBsUwLRN7PwGK_aXcjLhQ/edit" target="_blank" rel="noopener">02 지게차 점검표</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1wp39nBjOilf7ebb4vEAwSu0zPTwwI-_TlFsm3SGqpQU/edit" target="_blank" rel="noopener">03 교육일지·서명지</a>
      <a class="field-btn" href="https://docs.google.com/document/d/1uMgZb3EiuX83rSiAcs5KxtP5Jnnvbe2dEEuXThxgKC0/edit" target="_blank" rel="noopener">04 4분기 교안</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/12Y2xJFyJhm03ygkXzr72H8FfTlu4-o_sONAXDe_sB9c/edit" target="_blank" rel="noopener">05 동절기 위험성평가</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/12M-lTigNJS6632hkwkIOs2CV17xNbHY1cabtmfaVYvY/edit" target="_blank" rel="noopener">06 순회점검일지</a>
      <a class="field-btn" href="https://docs.google.com/document/d/1v91HGtbsCP4ie6hCyAHcY0GLXMAp0WOGwpse33n-qTQ/edit" target="_blank" rel="noopener">07 작업중지 절차</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1IQ_02AN5Ku6nvceEMDcQ9kcGCnJFkVZ3zURWN1pwoz8/edit" target="_blank" rel="noopener">08 건강검진 대상·검진 현황 (작성)</a>
<a class="field-btn" href="https://docs.google.com/spreadsheets/d/1IQ_02AN5Ku6nvceEMDcQ9kcGCnJFkVZ3zURWN1pwoz8/export?format=pdf&amp;gid=607157435&amp;size=A4&amp;portrait=false&amp;fitw=true&amp;gridlines=false&amp;printtitle=false&amp;sheetnames=false&amp;pagenum=CENTER&amp;fzr=true&amp;horizontal_alignment=CENTER&amp;top_margin=0.4&amp;bottom_margin=0.4&amp;left_margin=0.3&amp;right_margin=0.3" target="_blank" rel="noopener">08 건강검진 현황표 출력 (A4 가로·서명용)</a>
    </div>
    <div class="up-pin"><label>올리기 확인 번호 <input type="password" inputmode="numeric" id="up-pin" autocomplete="off" maxlength="8"></label></div>
    <div class="field-folders">
      <div class="field-folder">
        <div class="field-folder-head"><h3>✍️ 서명 완료본 스캔</h3><a href="https://drive.google.com/drive/folders/1E7V_ODSzzSBDzYthPW-rQRJZB1mCGRI0" target="_blank" rel="noopener">폴더 열기 · 올리기 ↗</a></div>
        <div class="uploader" data-target="sign">
          <input type="file" multiple accept="image/*,application/pdf" hidden>
          <button type="button" class="up-btn">＋ 파일 선택</button>
          <span class="up-hint">또는 여기로 끌어다 놓기 · PDF·사진 20MB 이하</span>
          <ul class="up-list"></ul>
        </div>
        <iframe title="서명 완료본 스캔 폴더" src="https://drive.google.com/embeddedfolderview?id=1E7V_ODSzzSBDzYthPW-rQRJZB1mCGRI0#list" loading="lazy"></iframe>
      </div>
      <div class="field-folder">
        <div class="field-folder-head"><h3>📷 사진 올리는 곳</h3><a href="https://drive.google.com/drive/folders/1Ic7JV-woI-EA0G2f7IX9GBAUnVmjMH0n" target="_blank" rel="noopener">폴더 열기 · 올리기 ↗</a></div>
        <div class="uploader" data-target="photo">
          <input type="file" multiple accept="image/*,application/pdf" hidden>
          <button type="button" class="up-btn">＋ 파일 선택</button>
          <span class="up-hint">또는 여기로 끌어다 놓기 · 사진 20MB 이하</span>
          <ul class="up-list"></ul>
        </div>
        <iframe title="현장 사진 폴더" src="https://drive.google.com/embeddedfolderview?id=1Ic7JV-woI-EA0G2f7IX9GBAUnVmjMH0n#grid" loading="lazy"></iframe>
      </div>
    </div>
    <p class="field-note">건강검진 결과지·보건증·자격증 사본은 개인정보라 이 폴더에 올리지 않고 본사(강석기)에 직접 보냅니다. 원청 제출 시 본인 동의서를 함께 받습니다.</p>
  </section>

<section class="block field-block" id="update-1230">
    <h2><span class="num">5</span>12월 업데이트 제출 자료 (12/30 평가용)</h2>
    <p class="field-lead">원청 별첨 양식(나·다·라)과 12월 보완 문서입니다. 현장 서명이 끝난 원본은 위 <b>서명 완료본 스캔</b> 폴더에 올라갑니다.</p>
    <h3 class="field-sub">원청 별첨</h3>
    <div class="field-links">
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1h02UWfjES-qrPeQDoqTwAububWNa8TZaa2MAOiVQTNo/edit" target="_blank" rel="noopener">[별첨 나] 안전보건수준평가표 (2026-12 작성본)</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1jIlOyNa5YXn3QBtGMD0ojuTH6NEF4n8im0hCvctP83M/edit" target="_blank" rel="noopener">[별첨 나] 원청 양식 원본</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1oFuUWEv94NqJgIH8yh8kY40O8Nsx5JpQfGZJbWbSBB4/edit" target="_blank" rel="noopener">[별첨 다] 2026 하반기 법규준수평가표</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1aTqku2Cyu3CSBZ7iMdWTJ-HSql_XnUxf7qT7k-smOqA/edit" target="_blank" rel="noopener">[별첨 라] 안전보건관리비 계획 대비 실적</a>
    </div>
    <h3 class="field-sub">12월 보완 문서</h3>
    <div class="field-links">
      <a class="field-btn" href="https://docs.google.com/document/d/1jdvN3jZtiraIgcRUOVx9AF-jDUwfwnQn1MyWuL3TWh0/edit" target="_blank" rel="noopener">[4-1] 위험성평가 실시 규정 Rev.1</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/12Y2xJFyJhm03ygkXzr72H8FfTlu4-o_sONAXDe_sB9c/edit" target="_blank" rel="noopener">[4-2] 12월 수시 위험성평가</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1INiZ8wPy6beSqv9FYGQAx6b7GgAK10MnuW6ubZhE9gk/edit" target="_blank" rel="noopener">[5-1] TBM일지 12월</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1g48mN_FZTcsy2YNaZ7RBcmUBsUwLRN7PwGK_aXcjLhQ/edit" target="_blank" rel="noopener">[5-5] 지게차 점검 체크리스트 12월</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/12M-lTigNJS6632hkwkIOs2CV17xNbHY1cabtmfaVYvY/edit" target="_blank" rel="noopener">[6-1] 순회점검일지·지적개선 12월</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1wp39nBjOilf7ebb4vEAwSu0zPTwwI-_TlFsm3SGqpQU/edit" target="_blank" rel="noopener">[7-2] 교육일지·참석자 서명지</a>
      <a class="field-btn" href="https://docs.google.com/document/d/1uMgZb3EiuX83rSiAcs5KxtP5Jnnvbe2dEEuXThxgKC0/edit" target="_blank" rel="noopener">[7-3] 4분기 정기교육 교안</a>
      <a class="field-btn" href="https://docs.google.com/document/d/1QkGjDunawm_O0Vyc1fU_nGHxoB6FrpXPgOJQ8Epr07A/edit" target="_blank" rel="noopener">[2-1] 하반기 안전보건 경영검토 회의록</a>
      <a class="field-btn" href="https://docs.google.com/document/d/131iY-bRc5MWMrxLFs2_S9kRZVutXAIDOyOZOc70gEBc/edit" target="_blank" rel="noopener">[9-1] 하반기 비상대피훈련 결과보고서</a>
      <a class="field-btn" href="https://docs.google.com/document/d/1v91HGtbsCP4ie6hCyAHcY0GLXMAp0WOGwpse33n-qTQ/edit" target="_blank" rel="noopener">[9-1 부속] 작업중지 요청 및 처리 절차</a>
    </div>
    <h3 class="field-sub">하반기 실시 증빙</h3>
    <div class="field-links">
      <a class="field-btn" href="https://drive.google.com/file/d/13BU7CD8Amf9cLtmzcEpvbpNJevkrMWcg/view" target="_blank" rel="noopener">2026 3분기 안전점검 결과 및 개선계획</a>
      <a class="field-btn" href="https://drive.google.com/file/d/1wBS8RGRWrINUyZnsTYDd-4SDvDf9Tldy/view" target="_blank" rel="noopener">11월 하반기 화재비상대피훈련 교육서명부</a>
      <a class="field-btn" href="https://drive.google.com/file/d/1RIGSx_dfCpcXQxLMILGzwrINxJxGi0zS/view" target="_blank" rel="noopener">9월 안전보건교육 교재</a>
      <a class="field-btn" href="https://drive.google.com/file/d/1DNAVPCw0htFbO2pZKkr1ltsnLpwbtFkm/view" target="_blank" rel="noopener">11월 교육자료 (소방안전)</a>
      <a class="field-btn" href="https://drive.google.com/file/d/18fxJRUuUYmQPQiXJDJb9tSTKtaiOtScI/view" target="_blank" rel="noopener">11월 교육자료 (한랭질환·뇌심혈관계)</a>
    </div>
  </section>

<section class="block field-block" id="certificates">
    <h2><span class="num">6</span>교육수료증 · 자격 · 선임 서류</h2>
    <div class="field-links">
      <a class="field-btn" href="docs/3-3.html">3-3 교육수료증·자격 편철 목록</a>
      <a class="field-btn" href="docs/3-2.html">3-2 직무책임자 선임증 (관리감독자 이혜원)</a>
      <a class="field-btn" href="docs/3-1.html">3-1 안전보건 조직도·업무분담</a>
      <a class="field-btn" href="docs/7-2.html">7-2 교육 실시대장·이수현황</a>
      <a class="field-btn" href="docs/8-2.html">8-2 건강진단 실적·사후관리</a>
    </div>
    <p class="field-note">재경물류 직원 교육수료증·지게차 자격증 사본은 현장에서 받는 대로 서명 완료본 스캔 폴더에 올라가며, 이 페이지 4번 칸에서 바로 보입니다. 개인정보(주민번호 뒷자리)는 가린 사본만 올립니다.</p>
  </section>

<section class="block field-block" id="partners">
    <h2><span class="num">7</span>관계수급업체(협력사)별 안전보건 자료</h2>
    <p class="field-lead">재경물류(1차) 아래 관계수급업체별 안전보건관리체계 서류입니다. 효명은 지사장 결정에 따라 재경물류 인원에 포함해 관리합니다.</p>
    <div class="field-links">
      <a class="field-btn" href="https://drive.google.com/file/d/1WDLR9vmgkcp0Zi8OCagjII5iuYOyMFRM/view" target="_blank" rel="noopener">협력업체 서류점검표 현황 (11-06)</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1H5mG72AmGOL8A8PszL_7CLrlOTtX4hfz_FKs29NXavc/edit" target="_blank" rel="noopener">관계수급업체별 안전보건관리체계 현황</a>
      <a class="field-btn" href="https://docs.google.com/spreadsheets/d/1BUw3y9dLBzKkFh2gudc1FfLdOPyR_IdxyWgbbK0rRrY/edit" target="_blank" rel="noopener">업체별 상시근로자 수 및 수행업무</a>
    </div>
    <div class="field-folders">
      <div class="field-folder">
        <div class="field-folder-head"><h3>두드림로지스</h3><a href="https://drive.google.com/drive/folders/1NM8gZo7rWK0LUuvcZmlypq7jg9v1Z6Qf" target="_blank" rel="noopener">폴더 열기 ↗</a></div>
        <iframe title="두드림로지스 폴더" src="https://drive.google.com/embeddedfolderview?id=1NM8gZo7rWK0LUuvcZmlypq7jg9v1Z6Qf#list" loading="lazy"></iframe>
      </div>
      <div class="field-folder">
        <div class="field-folder-head"><h3>에스비</h3><a href="https://drive.google.com/drive/folders/1ZdwpbfikmmU9TmxI-j7fE_Egpj5SjLV9" target="_blank" rel="noopener">폴더 열기 ↗</a></div>
        <iframe title="에스비 폴더" src="https://drive.google.com/embeddedfolderview?id=1ZdwpbfikmmU9TmxI-j7fE_Egpj5SjLV9#list" loading="lazy"></iframe>
      </div>
      <div class="field-folder">
        <div class="field-folder-head"><h3>빛가람</h3><a href="https://drive.google.com/drive/folders/1A-cnjb12KJoV6rZB_PCipfjFnaK6fDHH" target="_blank" rel="noopener">폴더 열기 ↗</a></div>
        <iframe title="빛가람 폴더" src="https://drive.google.com/embeddedfolderview?id=1A-cnjb12KJoV6rZB_PCipfjFnaK6fDHH#list" loading="lazy"></iframe>
      </div>
    </div>
  </section>

</main>
${siteFooter()}
<script src="assets/main.js"></script>
<script>window.HL_UPLOAD_URL="https://script.google.com/macros/s/AKfycbyGEX5Q-uQl4m7h2--sF3-KR71NUMTbMzTK2qDy66XbqLBdvLlyFn33c6mHICE4xt7W/exec";</script>
<script src="assets/upload.js"></script>
</body>
</html>`;
}

export function renderDocPage(doc, contentHtml, prevDoc, nextDoc) {
  const wordOrExcelUrl = exportUrl(doc, docKindFormat(doc));
  const pdfUrl = exportUrl(doc, 'pdf');
  const prevLink = prevDoc
    ? `<a class="side prev" href="${encodeURIComponent(prevDoc.no)}.html"><span class="dir">← 이전 문서</span>${esc(prevDoc.no)}. ${esc(prevDoc.title)}</a>`
    : '<span class="side"></span>';
  const nextLink = nextDoc
    ? `<a class="side next" href="${encodeURIComponent(nextDoc.no)}.html" style="text-align:right"><span class="dir">다음 문서 →</span>${esc(nextDoc.no)}. ${esc(nextDoc.title)}</a>`
    : '<span class="side"></span>';

  return `<!doctype html>
<html lang="ko">
<head>
${head(`${doc.no}. ${doc.title} - ${SITE_TITLE}`, doc.summary, '../')}
</head>
<body>
<div class="topbar">
  <div class="wrap">
    <a class="back" href="../index.html">← 목록으로</a>
    <div class="title"><span class="no">${esc(doc.no)} · ${esc(doc.category)}</span><span class="name">${esc(doc.title)}</span></div>
    <div class="actions">
      <a class="btn" href="${wordOrExcelUrl}">${docKindLabel(doc)} 받기</a>
      <a class="btn" href="${pdfUrl}">PDF 받기</a>
    </div>
  </div>
</div>
<div class="doc-page-body">
  <div class="wrap">
    <article class="doc-content">
${contentHtml}
    </article>
    <div class="doc-nav">${prevLink}${nextLink}</div>
  </div>
</div>
${siteFooter('../')}
</body>
</html>`;
}
