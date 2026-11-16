-- portal: 대시보드 위젯, 버튼 박스, 링크 페이지, 페이지 이동 버튼, 소식/칼럼 글, 팝업, 출퇴근, 구글 활동 기록.
-- 원본 Supabase 최종 스키마(202607310001, 202608050002, 202608150003, 202608230001, 202608231000, 202608290001,
-- 202608300001, 202608310001, 202608310005, 202608310006, 202609010001, 202609020009, 202609020012/13,
-- 202609030020/21, 202609110001, 202611030005)를 그대로 옮긴다. 시각은 ISO8601 UTC(밀리초 3자리) 문자열,
-- boolean=0/1, jsonb/배열=JSON 문자열. 패턴(정규식) 검사는 SQLite 에 없어 서버 코드(api/routes/portal*.js)가 한다.
-- boards(id) 는 boards 도메인 마이그레이션(0100~)이 먼저 만든다.

-- 대시보드 -----------------------------------------------------------------
CREATE TABLE dashboard_widgets (
  id TEXT PRIMARY KEY,
  widget_type TEXT NOT NULL CHECK (widget_type IN ('notices','approval_status','today_schedule','week_schedule','recent_posts','mail_link','quick_links','emergency_alert','custom_link','custom_notice','button_box')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT,
  route TEXT,
  configuration TEXT NOT NULL DEFAULT '{}',
  size TEXT NOT NULL DEFAULT 'medium' CHECK (size IN ('small','medium','large','full')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_required INTEGER NOT NULL DEFAULT 0,
  allow_user_hide INTEGER NOT NULL DEFAULT 1,
  allow_user_reorder INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE dashboard_widget_assignments (
  id TEXT PRIMARY KEY,
  widget_id TEXT NOT NULL REFERENCES dashboard_widgets(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('all','role','department','position','job_title','user')),
  target_id TEXT,
  effect TEXT NOT NULL CHECK (effect IN ('allow','deny')),
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((target_type = 'all' AND target_id IS NULL) OR (target_type <> 'all' AND target_id IS NOT NULL))
);
CREATE INDEX dashboard_assignments_widget_idx ON dashboard_widget_assignments(widget_id);

CREATE TABLE user_dashboard_preferences (
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  widget_id TEXT NOT NULL REFERENCES dashboard_widgets(id) ON DELETE CASCADE,
  custom_order INTEGER,
  is_hidden INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, widget_id)
);
CREATE INDEX user_dashboard_preferences_widget_idx ON user_dashboard_preferences(widget_id);

-- 버튼 박스 · 링크 페이지 ------------------------------------------------------
CREATE TABLE button_boxes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  style TEXT NOT NULL DEFAULT 'cards' CHECK (style IN ('cards','tiles','list','folders')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE link_pages (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,                       -- ^[a-z0-9][a-z0-9-]{1,62}$ (서버가 검사)
  description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  button_box_id TEXT REFERENCES button_boxes(id) ON DELETE SET NULL,
  visibility TEXT NOT NULL DEFAULT 'all' CHECK (visibility IN ('all','admin','super_admin')),
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE button_box_items (
  id TEXT PRIMARY KEY,
  box_id TEXT NOT NULL REFERENCES button_boxes(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  description TEXT,
  url TEXT NOT NULL,
  link_type TEXT NOT NULL DEFAULT 'external' CHECK (link_type IN ('board','page','external','embed')),
  board_id TEXT REFERENCES boards(id) ON DELETE SET NULL,
  target_page_id TEXT REFERENCES link_pages(id) ON DELETE SET NULL,
  thumbnail_url TEXT CHECK (thumbnail_url IS NULL OR length(thumbnail_url) <= 1000),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX button_box_items_box_idx ON button_box_items(box_id, sort_order);

CREATE TABLE link_page_items (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES link_pages(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'board' CHECK (item_type IN ('board','page','external','embed','html','richtext','buttons')),
  board_id TEXT REFERENCES boards(id) ON DELETE CASCADE,
  target_page_id TEXT REFERENCES link_pages(id) ON DELETE SET NULL,
  url TEXT,
  content TEXT NOT NULL DEFAULT '{}',
  button_box_id TEXT REFERENCES button_boxes(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (
    (item_type = 'board' AND board_id IS NOT NULL)
    OR (item_type = 'page' AND target_page_id IS NOT NULL)
    OR (item_type IN ('external','embed') AND coalesce(trim(url), '') <> '')
    OR item_type IN ('html','richtext','buttons')
  )
);
CREATE INDEX link_page_items_page_idx ON link_page_items(page_id, sort_order);

-- 대시보드 '페이지' 박스의 버튼 ------------------------------------------------
CREATE TABLE quick_links (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL CHECK (trim(label) <> '' AND length(label) <= 40),
  url TEXT NOT NULL CHECK (trim(url) <> '' AND length(url) <= 500),
  variant TEXT NOT NULL DEFAULT 'plain' CHECK (variant IN ('plain','primary','navy','mint','amber','rose','violet','green')),
  size TEXT NOT NULL DEFAULT 'md' CHECK (size IN ('sm','md','lg')),
  open_in TEXT NOT NULL DEFAULT 'frame' CHECK (open_in IN ('frame','tab')),
  visibility TEXT NOT NULL DEFAULT 'all' CHECK (visibility IN ('all','admin','super_admin')),
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX quick_links_order_idx ON quick_links(sort_order, label);

-- 공개 사이트 소식/정보 + 서비스 칼럼 (service_key 가 비면 소식/정보) -------------------
CREATE TABLE site_articles (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  category TEXT CHECK (category IS NULL OR length(category) BETWEEN 1 AND 40),
  summary TEXT CHECK (summary IS NULL OR length(summary) <= 500),
  author TEXT,
  thumbnail_url TEXT CHECK (thumbnail_url IS NULL OR length(thumbnail_url) <= 1000),
  content_mode TEXT NOT NULL DEFAULT 'editor' CHECK (content_mode IN ('editor','html')),
  content_html TEXT NOT NULL CHECK (length(content_html) BETWEEN 1 AND 200000),
  service_key TEXT,                                -- ^[a-z0-9_-]{1,40}$ (서버가 검사)
  published_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_active INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX site_articles_delivery_idx ON site_articles(is_active, published_at DESC, sort_order) WHERE archived_at IS NULL;
CREATE INDEX site_articles_service_key_idx ON site_articles(service_key, published_at DESC)
  WHERE service_key IS NOT NULL AND is_active = 1 AND archived_at IS NULL;

-- 팝업 문서 (targets 는 JSON 문자열 배열) ---------------------------------------
CREATE TABLE popup_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  content_mode TEXT NOT NULL DEFAULT 'editor' CHECK (content_mode IN ('editor','html')),
  content_html TEXT NOT NULL CHECK (length(content_html) BETWEEN 1 AND 200000),
  size TEXT NOT NULL DEFAULT 'medium' CHECK (size IN ('small','medium','large','full')),
  targets TEXT NOT NULL,
  starts_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ends_at TEXT,
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_active INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX popup_documents_delivery_idx ON popup_documents(is_active, starts_at, ends_at, sort_order) WHERE archived_at IS NULL;

-- 출퇴근. 한 번 적힌 시각은 고칠 수 없고 지울 수도 없다(원본 방아쇠와 동일). work_date 는 한국 시각 기준 YYYY-MM-DD.
CREATE TABLE attendance_records (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  work_date TEXT NOT NULL,
  checked_in_at TEXT,
  checked_out_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (profile_id, work_date),
  CHECK (checked_out_at IS NULL OR checked_in_at IS NULL OR checked_out_at >= checked_in_at)
);
CREATE INDEX attendance_records_profile_date_idx ON attendance_records(profile_id, work_date DESC);

CREATE TRIGGER attendance_records_no_edit BEFORE UPDATE ON attendance_records
BEGIN
  SELECT RAISE(ABORT, '출퇴근 기록의 주인과 날짜는 바꿀 수 없습니다.')
    WHERE NEW.profile_id IS NOT OLD.profile_id OR NEW.work_date IS NOT OLD.work_date;
  SELECT RAISE(ABORT, '출근 시각은 고칠 수 없습니다.')
    WHERE OLD.checked_in_at IS NOT NULL AND NEW.checked_in_at IS NOT OLD.checked_in_at;
  SELECT RAISE(ABORT, '퇴근 시각은 고칠 수 없습니다.')
    WHERE OLD.checked_out_at IS NOT NULL AND NEW.checked_out_at IS NOT OLD.checked_out_at;
END;

CREATE TRIGGER attendance_records_no_delete BEFORE DELETE ON attendance_records
BEGIN
  SELECT RAISE(ABORT, '출퇴근 기록은 지울 수 없습니다.');
END;

-- 그룹웨어에서 만든 구글 문서·일정 기록(Worker 가 작업 뒤에 남긴다) ----------------------
CREATE TABLE google_activity_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('doc_create','event_create','event_update','event_delete')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  target_id TEXT,
  url TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX google_activity_logs_created_idx ON google_activity_logs(created_at DESC);
