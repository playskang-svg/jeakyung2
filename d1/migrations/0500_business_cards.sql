-- 명함관리: 사람마다 한 건. 예전에는 브라우저 localStorage 에만 있어 기기·주소가 바뀌면 사라졌다.
-- card 는 화면이 쓰는 명함 값 전체(JSON). 서버는 내용을 해석하지 않고 크기만 제한한다.
CREATE TABLE IF NOT EXISTS business_cards (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  card TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
