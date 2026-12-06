-- E-mail(웹메일): 그룹웨어 안에서 회사 메일(mail.jeakyung.com, IWINV)을 읽고 보낸다.
--  - webmail_accounts: 직원별 메일 연결. 비밀번호는 Worker 비밀값으로 암호화한 값(secret)만 둔다(원문 저장 안 함).
--    그룹웨어 로그인 때 같은 비밀번호로 메일 로그인이 되면 자동으로 연결되고, 다르면 E-mail 화면에서 한 번 연결한다.
--    last_uid/uid_validity: 받은메일함에서 마지막으로 알린 메일 번호(새 메일 알림용).
--  - webmail_contacts: 내가 메일을 보낸 주소(받는 사람 자동완성).
CREATE TABLE webmail_accounts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  secret TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','relink')),
  signature TEXT NOT NULL DEFAULT '',
  notify INTEGER NOT NULL DEFAULT 1,
  last_uid INTEGER NOT NULL DEFAULT 0,
  uid_validity INTEGER NOT NULL DEFAULT 0,
  unseen INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE webmail_contacts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address TEXT NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  used_count INTEGER NOT NULL DEFAULT 1,
  last_used_at TEXT NOT NULL,
  PRIMARY KEY (user_id, address)
);
CREATE INDEX webmail_contacts_rank_idx ON webmail_contacts(user_id, used_count DESC, last_used_at DESC);

-- 대시보드 '페이지' 줄의 재경메일(바깥 웹메일 새 탭) → 그룹웨어 안 E-mail 화면.
UPDATE quick_links SET label='E-mail', url='/webmail', open_in='frame', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE url LIKE '%mail.jeakyung.com%';
