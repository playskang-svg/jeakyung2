-- 재경톡: 1:1 대화를 "대화방" 구조로 바꾼다. 1:1(direct)과 그룹(group)이 같은 테이블을 쓴다.
--  - chat_rooms: direct 방은 direct_key("작은id:큰id")가 유일해서 같은 두 사람은 방이 하나뿐이다.
--  - chat_room_members.last_read_at 보다 늦게 온 남의 메시지가 "안 읽은 메시지"다(메시지마다 읽음 표시를 쓰지 않는다).
--  - chat_messages 는 받는 사람(receiver_id)·읽음(is_read) 대신 room_id 를 가진다.
CREATE TABLE chat_rooms (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('direct','group')),
  name TEXT,
  direct_key TEXT UNIQUE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  last_message_at TEXT,
  last_message_preview TEXT
);
CREATE INDEX chat_rooms_last_idx ON chat_rooms(last_message_at);

CREATE TABLE chat_room_members (
  room_id TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL,
  last_read_at TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX chat_room_members_user_idx ON chat_room_members(user_id);

-- 기존 1:1 메시지가 있는 두 사람마다 direct 방을 만든다.
INSERT INTO chat_rooms (id, kind, direct_key, created_by, created_at, last_message_at, last_message_preview)
SELECT lower(hex(randomblob(16))), 'direct', k.key, NULL, k.first_at, k.last_at, NULL
  FROM (SELECT CASE WHEN sender_id < receiver_id THEN sender_id || ':' || receiver_id ELSE receiver_id || ':' || sender_id END AS key,
               MIN(created_at) AS first_at, MAX(created_at) AS last_at
          FROM chat_messages GROUP BY 1) k;

INSERT INTO chat_room_members (room_id, user_id, joined_at, last_read_at)
SELECT r.id, substr(r.direct_key, 1, instr(r.direct_key, ':') - 1), r.created_at, COALESCE(r.last_message_at, r.created_at) FROM chat_rooms r WHERE r.kind='direct'
UNION ALL
SELECT r.id, substr(r.direct_key, instr(r.direct_key, ':') + 1), r.created_at, COALESCE(r.last_message_at, r.created_at) FROM chat_rooms r WHERE r.kind='direct';

CREATE TABLE chat_messages_new (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK (length(content) >= 1),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  attachment_key TEXT,
  attachment_name TEXT,
  attachment_type TEXT,
  attachment_size INTEGER,
  drive_file_id TEXT,
  drive_url TEXT
);
INSERT INTO chat_messages_new (id, room_id, sender_id, content, created_at, attachment_key, attachment_name, attachment_type, attachment_size, drive_file_id, drive_url)
SELECT m.id, r.id, m.sender_id, m.content, m.created_at, m.attachment_key, m.attachment_name, m.attachment_type, m.attachment_size, m.drive_file_id, m.drive_url
  FROM chat_messages m
  JOIN chat_rooms r ON r.direct_key = CASE WHEN m.sender_id < m.receiver_id THEN m.sender_id || ':' || m.receiver_id ELSE m.receiver_id || ':' || m.sender_id END;

DROP TABLE chat_messages;
ALTER TABLE chat_messages_new RENAME TO chat_messages;
CREATE INDEX chat_messages_room_idx ON chat_messages(room_id, created_at);
CREATE INDEX chat_messages_sender_idx ON chat_messages(sender_id, created_at);
CREATE INDEX chat_messages_created_idx ON chat_messages(created_at);
CREATE INDEX chat_messages_unarchived_idx ON chat_messages(created_at) WHERE attachment_key IS NOT NULL;

-- 옮겨 온 방의 목록 미리보기(마지막 글).
UPDATE chat_rooms SET last_message_preview = (
  SELECT CASE WHEN m.attachment_name IS NOT NULL THEN '📎 ' || m.attachment_name ELSE substr(m.content, 1, 60) END
    FROM chat_messages m WHERE m.room_id = chat_rooms.id ORDER BY m.created_at DESC LIMIT 1
) WHERE last_message_at IS NOT NULL;
