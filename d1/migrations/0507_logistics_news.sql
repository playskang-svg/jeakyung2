-- 물류동향: 물류 전문지 RSS 에서 제목·날짜·원문 링크를 모으고, 요약은 Workers AI 가 우리 말로 새로 쓴다.
-- 기사 본문·사진은 저장하지 않는다(신문사 저작권). 사진은 주제(topic)별로 우리가 준비한 무료 사진을 쓴다.
CREATE TABLE logistics_news (
  id TEXT PRIMARY KEY,
  source_key TEXT NOT NULL,
  source_name TEXT NOT NULL,
  link TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT,
  topic TEXT NOT NULL DEFAULT 'general',
  published_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX logistics_news_published_idx ON logistics_news(published_at);
