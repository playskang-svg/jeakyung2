-- 홈페이지 게시판 글의 검색최적화(SEO·GEO·AEO) 항목.
-- slug: /board/<slug>/ 고유 주소(한글·영문 소문자·숫자·하이픈). seo_title: 검색 결과 제목(비우면 글 제목).
-- meta_description: 검색 결과 설명(비우면 요약). keywords: 쉼표로 나눈 핵심어. faq_json: [{"q":"","a":""}] → 본문 FAQ + FAQPage 구조화 데이터.
ALTER TABLE site_articles ADD COLUMN slug TEXT;
ALTER TABLE site_articles ADD COLUMN seo_title TEXT;
ALTER TABLE site_articles ADD COLUMN meta_description TEXT;
ALTER TABLE site_articles ADD COLUMN keywords TEXT;
ALTER TABLE site_articles ADD COLUMN faq_json TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS site_articles_slug_idx ON site_articles(slug) WHERE slug IS NOT NULL;
