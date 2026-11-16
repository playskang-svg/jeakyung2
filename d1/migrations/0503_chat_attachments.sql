-- 직원 1:1 채팅 첨부(이미지·파일). 파일은 R2(`chat/<uuid>`)에 두고 메시지에는 그 키와 원래 이름·종류·크기만 적는다.
-- 첨부만 보낸 메시지는 content 에 파일 이름을 넣는다(content 가 비면 안 되는 제약이 있다).
-- 대화와 첨부는 30일이 지나면 매일 도는 정리 작업(purgeOldChat)이 지운다.
ALTER TABLE chat_messages ADD COLUMN attachment_key TEXT;
ALTER TABLE chat_messages ADD COLUMN attachment_name TEXT;
ALTER TABLE chat_messages ADD COLUMN attachment_type TEXT;
ALTER TABLE chat_messages ADD COLUMN attachment_size INTEGER;
CREATE INDEX chat_messages_created_idx ON chat_messages(created_at);
