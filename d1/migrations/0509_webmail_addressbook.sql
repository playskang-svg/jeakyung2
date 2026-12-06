-- E-mail 주소록(직원별). 기존 webmail_contacts 는 '수집된 수신자'(보낸 주소 자동 수집)로 그대로 쓴다.
--  - webmail_address_groups: 내가 만든 그룹(거래처·법무 등)
--  - webmail_address_book: 연락처. group_id 가 없으면 '개인 주소'에만 보인다.
CREATE TABLE webmail_address_groups (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX webmail_address_groups_name_idx ON webmail_address_groups(user_id, name);

CREATE TABLE webmail_address_book (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id TEXT REFERENCES webmail_address_groups(id) ON DELETE SET NULL,
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL COLLATE NOCASE,
  company TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  mobile TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  starred INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX webmail_address_book_email_idx ON webmail_address_book(user_id, email);
CREATE INDEX webmail_address_book_group_idx ON webmail_address_book(user_id, group_id, name);
