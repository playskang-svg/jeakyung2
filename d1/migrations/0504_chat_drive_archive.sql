-- 채팅 첨부 보관: 10일이 지난 첨부는 jeakyungdrive01 구글 드라이브로 옮기고 서버(R2)에서는 지운다.
-- 옮기면 attachment_key 는 NULL 이 되고 drive_file_id·drive_url 이 채워진다(이름·종류·크기는 그대로 남아 채팅에 표시된다).
ALTER TABLE chat_messages ADD COLUMN drive_file_id TEXT;
ALTER TABLE chat_messages ADD COLUMN drive_url TEXT;
CREATE INDEX chat_messages_unarchived_idx ON chat_messages(created_at) WHERE attachment_key IS NOT NULL;
