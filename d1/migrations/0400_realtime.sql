-- 실시간 도메인: 메신저(chat_messages).
-- 접속 이력(login_events)과 profiles.last_seen_at 은 0010_identity.sql 에 있다("지금 접속 중"은 Durable Object PresenceHub 소켓이 기준).
CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK (length(content) >= 1),
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- 두 사람 사이 대화(양방향) 조회, 안 읽은 메시지 갱신, 전송 속도 제한 조회용
CREATE INDEX chat_messages_pair_idx ON chat_messages(sender_id, receiver_id, created_at);
CREATE INDEX chat_messages_receiver_idx ON chat_messages(receiver_id, is_read, created_at);
