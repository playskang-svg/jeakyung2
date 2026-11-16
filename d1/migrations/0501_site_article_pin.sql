-- 공개 사이트 소식/정보의 메인 상단 고정. 켜진 글은 목록 맨 앞에 서고 카드 썸네일에 핀이 붙는다.
ALTER TABLE site_articles ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0;
