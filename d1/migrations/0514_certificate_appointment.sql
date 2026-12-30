-- 임명장(appointment) 발급 허용: certificate_issues.cert_type CHECK 확장
CREATE TABLE certificate_issues_new (
  id TEXT PRIMARY KEY,
  doc_no TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cert_type TEXT NOT NULL CHECK (cert_type IN ('employment', 'appointment')),
  company_id TEXT,
  purpose TEXT,
  submit_to TEXT,
  snapshot TEXT,
  issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO certificate_issues_new (id, doc_no, user_id, cert_type, company_id, purpose, submit_to, snapshot, issued_at)
  SELECT id, doc_no, user_id, cert_type, company_id, purpose, submit_to, snapshot, issued_at FROM certificate_issues;
DROP TABLE certificate_issues;
ALTER TABLE certificate_issues_new RENAME TO certificate_issues;
CREATE INDEX IF NOT EXISTS certificate_issues_user_idx ON certificate_issues(user_id, issued_at DESC);
