-- 코어: 계정·세션·조직·역할. 다른 도메인 마이그레이션은 이 테이블을 참조한다.
-- 규칙: id=TEXT(uuid, crypto.randomUUID()), 시각=TEXT(ISO8601 UTC), boolean=INTEGER 0/1, jsonb=TEXT(JSON).
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,            -- pbkdf2$<iter>$<saltB64>$<hashB64>
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_sign_in_at TEXT
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,            -- SHA-256(token) hex. 토큰 원문은 저장하지 않는다.
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE departments (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES departments(id),
  head_user_id TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE positions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE job_titles (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- 기본 컬럼만. 사번·사진·고용상태 등 확장 컬럼은 0010_identity.sql 에서 추가한다.
CREATE TABLE profiles (
  id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  membership_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (membership_status IN ('pending','approved','rejected','locked','resigned')),
  department_id TEXT REFERENCES departments(id),
  position_id TEXT REFERENCES positions(id),
  job_title_id TEXT REFERENCES job_titles(id),
  requested_department_id TEXT REFERENCES departments(id),
  requested_position_id TEXT REFERENCES positions(id),
  requested_job_title_id TEXT REFERENCES job_titles(id),
  rejection_reason TEXT,
  approved_at TEXT,
  approved_by TEXT,
  locked_at TEXT,
  resigned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX profiles_membership_status_idx ON profiles(membership_status, created_at);

-- sort_order 가 작을수록 상위 권한. 유효 역할 = 보유 역할 중 sort_order 최소.
CREATE TABLE roles (
  code TEXT PRIMARY KEY CHECK (code IN ('super_admin','admin','department_head','team_lead','employee')),
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL
);

CREATE TABLE user_role_assignments (
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role_code TEXT NOT NULL REFERENCES roles(code),
  assigned_by TEXT,
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, role_code)
);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  before_data TEXT,
  after_data TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX audit_logs_target_idx ON audit_logs(target_type, target_id, created_at);

INSERT INTO roles (code,name,sort_order) VALUES
 ('super_admin','최고 관리자',10),('admin','관리자',20),('department_head','부서장',30),('team_lead','팀장',40),('employee','직원',50);
INSERT INTO departments (id,code,name,sort_order) VALUES ('00000000-0000-4000-8000-000000000001','unconfirmed','[미정] 소속 부서',999);
INSERT INTO positions (id,code,name,sort_order) VALUES ('00000000-0000-4000-8000-000000000002','unconfirmed','[미정] 직급',999);
INSERT INTO job_titles (id,code,name,sort_order) VALUES ('00000000-0000-4000-8000-000000000003','unconfirmed','[미정] 직책',999);
