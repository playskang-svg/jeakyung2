-- 증명서 발급(재직증명서부터). 회사(유한회사 재경로지스·유한회사 재경물류) 정보는 certificate_settings 'companies'(JSON),
-- 회사별 대표이사 직인은 'seal:<회사id>' 에 data: 주소로 둔다(저장소의 공개 파일로 두지 않는다). 발급 대장은 certificate_issues.
CREATE TABLE IF NOT EXISTS certificate_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
INSERT OR IGNORE INTO certificate_settings (key, value) VALUES ('companies', json('[
  {"id":"logis","company_name":"유한회사 재경로지스","ceo_name":"염달성","company_address":"광주광역시 광산구 앰코로 35, 245호(쌍암동, 폭스존)","business_no":"","company_phone":""},
  {"id":"mulryu","company_name":"유한회사 재경물류","ceo_name":"염달성","company_address":"경기도 평택시 비전2로 79, 701호(비전동, 필그린타워)","business_no":"","company_phone":""}
]'));

CREATE TABLE IF NOT EXISTS certificate_issues (
  id TEXT PRIMARY KEY,
  doc_no TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cert_type TEXT NOT NULL CHECK (cert_type IN ('employment')),
  company_id TEXT,
  purpose TEXT,
  submit_to TEXT,
  snapshot TEXT,
  issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS certificate_issues_user_idx ON certificate_issues(user_id, issued_at DESC);

INSERT OR IGNORE INTO quick_links (id, label, url, open_in, sort_order) VALUES ('quick-certificates', '증명서 발급', '/certificates', 'frame', 37);
