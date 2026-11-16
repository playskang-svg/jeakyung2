-- 전자결재: Supabase 최종 스키마(202607310008~202608060010, 202609010003/4)를 D1 로 옮긴 것.
-- 규칙: id=TEXT(uuid), 시각=TEXT ISO8601(UTC), boolean=INTEGER 0/1, jsonb=TEXT(JSON). 컬럼명은 원본 그대로.
-- 순환 FK(templates<->template_versions, documents<->document_revisions)가 있으므로 데이터 이관/시드는
-- PRAGMA defer_foreign_keys=on 아래에서 넣는다. 서버 코드는 부모 행을 먼저 넣고 나중에 current_* 를 채운다.

CREATE TABLE approval_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  description TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  archived_at TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE approval_templates (
  id TEXT PRIMARY KEY,
  category_id TEXT REFERENCES approval_categories(id),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  description TEXT,
  document_prefix TEXT NOT NULL,
  settings TEXT DEFAULT '{}',                       -- JSON
  current_version_id TEXT REFERENCES approval_template_versions(id) ON DELETE SET NULL,
  is_active INTEGER DEFAULT 1,
  archived_at TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE approval_template_versions (
  id TEXT PRIMARY KEY,
  template_id TEXT REFERENCES approval_templates(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  form_schema TEXT NOT NULL,                         -- JSON {"fields":[...]}
  line_schema TEXT NOT NULL,                         -- JSON [...]
  settings_snapshot TEXT DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','retired')),
  published_by TEXT REFERENCES users(id),
  published_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX approval_template_versions_template_idx ON approval_template_versions(template_id, version_number);

-- 문서 번호 시퀀스. 원본은 UNIQUE(template_id, year, month) 에 month 가 NULL 이면 중복이 생길 수 있어
-- (PG 는 NULL 을 서로 다르게 본다) 최종 함수가 month=0 을 썼다. 여기서도 month 는 항상 0(연 단위)이고 NOT NULL.
CREATE TABLE approval_number_sequences (
  id TEXT NOT NULL,
  template_id TEXT NOT NULL REFERENCES approval_templates(id) ON DELETE CASCADE,
  sequence_year INTEGER NOT NULL,
  sequence_month INTEGER NOT NULL DEFAULT 0,
  last_number INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (template_id, sequence_year, sequence_month)
);

CREATE TABLE approval_documents (
  id TEXT PRIMARY KEY,
  template_id TEXT REFERENCES approval_templates(id),
  template_version_id TEXT REFERENCES approval_template_versions(id),
  document_number TEXT UNIQUE,
  title TEXT NOT NULL,
  drafter_user_id TEXT NOT NULL REFERENCES users(id),
  drafter_department_id TEXT REFERENCES departments(id),
  current_revision_id TEXT REFERENCES approval_document_revisions(id) ON DELETE SET NULL,
  current_step_order INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','in_progress','held','approved','rejected','recalled','canceled','archived')),
  submitted_at TEXT,
  completed_at TEXT,
  recalled_at TEXT,
  canceled_at TEXT,
  archived_at TEXT,
  draft_line_schema TEXT NOT NULL DEFAULT '[]',      -- JSON: save_approval_draft 가 해석해 둔 결재선
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_approval_docs_drafter ON approval_documents(drafter_user_id);
CREATE INDEX idx_approval_docs_status ON approval_documents(status);

CREATE TABLE approval_document_revisions (
  id TEXT PRIMARY KEY,
  document_id TEXT REFERENCES approval_documents(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  body_json TEXT,
  form_data TEXT,
  drafter_snapshot TEXT,
  change_reason TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- 동시 저장으로 같은 번호가 두 번 생기는 것을 막는다(원본은 행 잠금으로 막았다).
CREATE UNIQUE INDEX approval_revisions_doc_number_unique ON approval_document_revisions(document_id, revision_number);

CREATE TABLE approval_lines (
  id TEXT PRIMARY KEY,
  document_id TEXT REFERENCES approval_documents(id) ON DELETE CASCADE,
  revision_id TEXT REFERENCES approval_document_revisions(id) ON DELETE CASCADE,
  step_order INTEGER NOT NULL,
  step_kind TEXT NOT NULL CHECK (step_kind IN ('approval','agreement','cooperation')),
  line_mode TEXT NOT NULL CHECK (line_mode IN ('sequential','parallel_all','parallel_required_count')),
  required_count INTEGER DEFAULT 1,
  is_blocking INTEGER DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','active','approved','rejected','held','skipped','canceled')),
  activated_at TEXT,
  completed_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_approval_lines_doc_rev ON approval_lines(document_id, revision_id);

CREATE TABLE approval_line_assignees (
  id TEXT PRIMARY KEY,
  line_id TEXT REFERENCES approval_lines(id) ON DELETE CASCADE,
  assigned_user_id TEXT REFERENCES users(id),
  assignment_source TEXT NOT NULL,
  assigned_role_code TEXT,
  assigned_department_id TEXT REFERENCES departments(id),
  assignee_snapshot TEXT,                            -- JSON
  assignee_order INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','pending','approved','rejected','held','delegated','skipped')),
  acted_at TEXT,
  delegated_from_user_id TEXT REFERENCES users(id),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_approval_assignees_user ON approval_line_assignees(assigned_user_id);
CREATE INDEX idx_approval_assignees_line ON approval_line_assignees(line_id);

-- line_id/assignee_id 는 원본에서 ON DELETE 없음(삭제 시 오류)이었다. 같은 개정본을 되돌린 문서를
-- 다시 상신할 때 줄이 지워지므로 이력은 남기고 연결만 끊는다.
CREATE TABLE approval_actions (
  id TEXT PRIMARY KEY,
  document_id TEXT REFERENCES approval_documents(id) ON DELETE CASCADE,
  revision_id TEXT REFERENCES approval_document_revisions(id) ON DELETE CASCADE,
  line_id TEXT REFERENCES approval_lines(id) ON DELETE SET NULL,
  assignee_id TEXT REFERENCES approval_line_assignees(id) ON DELETE SET NULL,
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  action_type TEXT NOT NULL CHECK (action_type IN ('submit','approve','reject','hold','release_hold','recall','resubmit','cancel','skip','delegate','final_approve','admin_override')),
  opinion TEXT,
  actor_snapshot TEXT,                               -- JSON
  delegation_id TEXT,
  credential_snapshot TEXT,                          -- JSON {credential_id,credential_type,label,storage_path,signed_at}
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX approval_actions_doc_idx ON approval_actions(document_id, created_at);

CREATE TABLE approval_references (
  id TEXT PRIMARY KEY,
  document_id TEXT REFERENCES approval_documents(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  reference_type TEXT NOT NULL CHECK (reference_type IN ('reference','reader')),
  added_by TEXT REFERENCES users(id),
  read_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX approval_references_document_user_type_unique ON approval_references(document_id, user_id, reference_type);
CREATE INDEX approval_references_user_idx ON approval_references(user_id);

CREATE TABLE approval_comments (
  id TEXT PRIMARY KEY,
  document_id TEXT REFERENCES approval_documents(id) ON DELETE CASCADE,
  revision_id TEXT REFERENCES approval_document_revisions(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL REFERENCES users(id),
  content TEXT NOT NULL,
  is_internal INTEGER DEFAULT 0,
  author_snapshot TEXT,                              -- JSON
  deleted_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX approval_comments_doc_idx ON approval_comments(document_id, created_at);

-- storage_path 는 원본 Storage 경로 "<document_id>/<user_id>/<uuid>-<name>" 그대로. R2 키는 'approval/attachments/' + storage_path.
CREATE TABLE approval_attachments (
  id TEXT PRIMARY KEY,
  document_id TEXT REFERENCES approval_documents(id) ON DELETE CASCADE,
  revision_id TEXT REFERENCES approval_document_revisions(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL REFERENCES users(id),
  attachment_type TEXT NOT NULL DEFAULT 'general' CHECK (attachment_type IN ('general','inline_image','supporting_document')),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX approval_attachments_doc_idx ON approval_attachments(document_id);

CREATE TABLE approval_delegations (
  id TEXT PRIMARY KEY,
  delegator_user_id TEXT NOT NULL REFERENCES users(id),
  delegate_user_id TEXT NOT NULL REFERENCES users(id),
  scope_type TEXT NOT NULL DEFAULT 'all' CHECK (scope_type IN ('all','template','department')),
  template_id TEXT REFERENCES approval_templates(id),
  department_id TEXT REFERENCES departments(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','active','expired','revoked')),
  created_by TEXT REFERENCES users(id),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT,
  CONSTRAINT check_delegation_dates CHECK (starts_at < ends_at),
  CONSTRAINT check_self_delegation CHECK (delegator_user_id <> delegate_user_id)
);
CREATE INDEX idx_approval_delegations_active ON approval_delegations(status, starts_at, ends_at);
CREATE INDEX approval_delegations_delegator_idx ON approval_delegations(delegator_user_id);
CREATE INDEX approval_delegations_delegate_idx ON approval_delegations(delegate_user_id);

-- 전결 규칙: 원본에서 테이블만 있고 쓰는 코드가 없다(이식도 테이블만).
CREATE TABLE approval_authority_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  template_id TEXT REFERENCES approval_templates(id),
  department_id TEXT REFERENCES departments(id),
  role_code TEXT,
  amount_field_key TEXT,
  minimum_amount REAL,
  maximum_amount REAL,
  can_final_approve INTEGER DEFAULT 0,
  priority INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  created_by TEXT REFERENCES users(id),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE approval_saved_lines (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  line_schema TEXT NOT NULL,
  is_default INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- 서명/도장 이미지. storage_path = "<user_id>/<uuid>.<ext>", R2 키는 'approval/credentials/' + storage_path.
CREATE TABLE approval_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_type TEXT NOT NULL CHECK (credential_type IN ('signature','stamp')),
  label TEXT NOT NULL,
  storage_path TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png','image/jpeg','image/webp')),
  file_size INTEGER NOT NULL CHECK (file_size BETWEEN 1 AND 2097152),
  is_default INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX approval_credentials_user_idx ON approval_credentials(user_id, archived_at);

CREATE TABLE groupware_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  route TEXT CHECK (route IS NULL OR length(route) <= 2000),
  related_entity_type TEXT,
  related_entity_id TEXT,
  read_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_notifications_user_unread ON groupware_notifications(user_id) WHERE read_at IS NULL;
CREATE INDEX idx_notifications_user_created ON groupware_notifications(user_id, created_at);

-- 서버 내부 값(서명 URL 비밀 등). boards 마이그레이션(0100)도 같은 표를 만든다 — 먼저 만든 쪽이 이긴다.
CREATE TABLE IF NOT EXISTS internal_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
