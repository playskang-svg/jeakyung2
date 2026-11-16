-- 재경사서함(사내 쪽지): 편집기로 쓴 글 + 첨부를 직원 여러 명에게 보낸다. 대화(재경톡)와 달리 글 한 통이 단위다.
--  - mail_messages: 보낸 쪽지. 본문은 게시판과 같은 편집기 문서(JSON). parent_id 는 답장한 원래 쪽지.
--  - mail_recipients: 받는 사람마다 한 줄. read_at=읽은 시각, deleted_at=그 사람이 자기 사서함에서 지운 시각.
--  - mail_attachments: 첨부. 서버(R2)에 10일 두고 jeakyungdrive01 구글 드라이브로 옮긴다(재경톡과 같은 규칙).
-- 보낸 사람·받는 사람이 모두 지운 쪽지와 보관 기간(365일)이 지난 쪽지는 매일 새벽 정리 작업이 지운다.
CREATE TABLE mail_messages (
  id TEXT PRIMARY KEY,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  body_json TEXT NOT NULL,
  body_text TEXT NOT NULL DEFAULT '',
  parent_id TEXT,
  created_at TEXT NOT NULL,
  sender_deleted_at TEXT
);
CREATE INDEX mail_messages_sender_idx ON mail_messages(sender_id, created_at);
CREATE INDEX mail_messages_created_idx ON mail_messages(created_at);

CREATE TABLE mail_recipients (
  message_id TEXT NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  read_at TEXT,
  deleted_at TEXT,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX mail_recipients_user_idx ON mail_recipients(user_id, created_at);

CREATE TABLE mail_attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  r2_key TEXT,
  drive_file_id TEXT,
  drive_url TEXT,
  created_at TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX mail_attachments_message_idx ON mail_attachments(message_id);
CREATE INDEX mail_attachments_unarchived_idx ON mail_attachments(created_at) WHERE r2_key IS NOT NULL;
