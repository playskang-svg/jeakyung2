-- 공개 사이트 "지금문의하기" 접수. 접수 즉시 저장하고, 담당자 휴대폰으로 문자를 보낸 결과를 sms_status 에 남긴다.
-- 개인정보(이름·연락처)라서 보유 기간(6개월)이 지나면 매일 도는 정리 작업이 지운다. 원 IP 는 저장하지 않고 해시만 둔다.
CREATE TABLE inquiries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  message TEXT NOT NULL,
  ip_hash TEXT,
  user_agent TEXT,
  sms_status TEXT NOT NULL DEFAULT 'pending' CHECK (sms_status IN ('pending','sent','failed')),
  sms_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX inquiries_ip_idx ON inquiries(ip_hash, created_at);
CREATE INDEX inquiries_created_idx ON inquiries(created_at);
