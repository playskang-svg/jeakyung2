-- identity: 0001_core 의 profiles/roles 를 Supabase 최종 스키마(202607310006, 202608150002, 202609030016, 202609030022)에 맞춘다.
-- SQLite 의 ADD COLUMN 은 괄호 표현식 기본값을 못 쓰므로 updated_at/last_seen_at 등은 NULL 허용으로 두고 서버 코드가 채운다.

ALTER TABLE profiles ADD COLUMN full_name TEXT NOT NULL DEFAULT '';
ALTER TABLE profiles ADD COLUMN preferred_name TEXT;
ALTER TABLE profiles ADD COLUMN employee_number TEXT;
ALTER TABLE profiles ADD COLUMN hire_date TEXT;                    -- YYYY-MM-DD
ALTER TABLE profiles ADD COLUMN company_email TEXT;
ALTER TABLE profiles ADD COLUMN mobile_phone TEXT;
ALTER TABLE profiles ADD COLUMN office_phone TEXT;
ALTER TABLE profiles ADD COLUMN extension_number TEXT;
ALTER TABLE profiles ADD COLUMN employment_status TEXT NOT NULL DEFAULT 'active'
  CHECK (employment_status IN ('active','leave','resigned'));
ALTER TABLE profiles ADD COLUMN work_location TEXT;
ALTER TABLE profiles ADD COLUMN introduction TEXT;
ALTER TABLE profiles ADD COLUMN profile_photo_path TEXT;           -- R2 키(FILES). 형식: <user_id>/<uuid>.<ext>
ALTER TABLE profiles ADD COLUMN preferred_start_role TEXT REFERENCES roles(code);
ALTER TABLE profiles ADD COLUMN requested_hire_date TEXT;
ALTER TABLE profiles ADD COLUMN requested_employee_number TEXT;
ALTER TABLE profiles ADD COLUMN organization_request_note TEXT;
ALTER TABLE profiles ADD COLUMN signup_photo_token_hash TEXT;
ALTER TABLE profiles ADD COLUMN signup_photo_token_expires_at TEXT;
ALTER TABLE profiles ADD COLUMN last_seen_at TEXT;

CREATE UNIQUE INDEX profiles_employee_number_unique ON profiles(lower(employee_number)) WHERE employee_number IS NOT NULL;

-- 역할 회수는 행 삭제가 아니라 is_active=0 + revoked_at (원본과 동일). 유효 역할은 is_active=1 AND revoked_at IS NULL 만 센다.
ALTER TABLE user_role_assignments ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE user_role_assignments ADD COLUMN revoked_at TEXT;
ALTER TABLE user_role_assignments ADD COLUMN updated_at TEXT;
CREATE INDEX user_role_assignments_role_idx ON user_role_assignments(role_code, user_id);

UPDATE roles SET name = '시스템 관리자' WHERE code = 'super_admin';

-- 권한 판단에는 더 이상 쓰이지 않지만(202608150002) 데이터 이관 호환을 위해 둔다.
CREATE TABLE user_active_roles (
  user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  active_role_code TEXT NOT NULL REFERENCES roles(code),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE profile_photo_files (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  file_size INTEGER NOT NULL CHECK (file_size > 0 AND file_size <= 5242880),
  uploaded_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  lifecycle_status TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_status IN ('active','cleanup_candidate')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  replaced_at TEXT
);
CREATE INDEX profile_photo_files_profile_idx ON profile_photo_files(profile_id, lifecycle_status, created_at);

CREATE TABLE login_events (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  signed_in_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_agent TEXT
);
CREATE INDEX login_events_profile_idx ON login_events(profile_id, signed_in_at);

-- 로그인/재설정/가입 무차별 대입 방어. key 예: 'login:e:<email>', 'login:i:<ip>', 'signup:i:<ip>'.
CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL,
  locked_until TEXT
);
