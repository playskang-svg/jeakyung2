-- boards: 게시판·글·댓글·첨부·권한(팝업 문서 표는 0300_portal.sql). Supabase 최종 스키마(202607310001/2/3/5/7, 202608050001, 202609020005/14, 202611030001/3)에서 옮겼다. 컬럼 이름은 그대로 둔다.
-- 규칙: id=TEXT(uuid), 시각=TEXT(ISO8601 UTC), boolean=INTEGER 0/1, jsonb/배열=TEXT(JSON).
-- 원본의 RLS·SECURITY DEFINER 검사는 api/lib/boardAccess.js 와 api/routes/boards.js 가 서버 코드로 강제한다.

CREATE TABLE board_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  code TEXT NOT NULL UNIQUE,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_system INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE boards (
  id TEXT PRIMARY KEY,
  group_id TEXT REFERENCES board_groups(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  board_type TEXT NOT NULL DEFAULT 'general'
    CHECK (board_type IN ('general','notice','files','anonymous','qna','gallery','project','department','free','custom','discussion')),
  settings TEXT NOT NULL DEFAULT '{"show_in_sidebar":true,"allow_comments":true,"allow_replies":true,"allow_attachments":false,"allow_images":false,"allow_anonymous":false,"show_views":true,"allow_reactions":false,"show_post_number":true,"search_enabled":true,"page_size":20,"default_sort":"latest","max_file_size_mb":20,"max_inline_image_size_mb":10,"max_inline_images":20,"max_total_attachment_mb":50,"preserve_image_originals":false}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX boards_group_sort_idx ON boards(group_id, sort_order, name);

CREATE TABLE board_categories (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  code TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (board_id, code)
);

CREATE TABLE board_permission_rules (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('sidebar_view','list_read','detail_read','post_create','own_post_update','own_post_delete','other_post_update','other_post_delete','comment_create','own_comment_update','own_comment_delete','other_comment_update','other_comment_delete','attachment_view','attachment_download','attachment_upload','notice_manage','pin_manage','category_manage','permission_manage','board_setting_manage','archive_manage','board_delete')),
  target_type TEXT NOT NULL CHECK (target_type IN ('all','role','department','position','job_title','user','board_manager','author')),
  target_id TEXT,
  effect TEXT NOT NULL CHECK (effect IN ('allow','deny')),
  created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT board_permission_target CHECK (
    (target_type IN ('all','board_manager','author') AND target_id IS NULL)
    OR (target_type NOT IN ('all','board_manager','author') AND target_id IS NOT NULL)),
  CONSTRAINT board_permission_author_action CHECK (
    target_type <> 'author' OR action IN ('own_post_update','own_post_delete','own_comment_update','own_comment_delete'))
);
CREATE INDEX board_rules_lookup_idx ON board_permission_rules(board_id, action, effect);

CREATE TABLE board_managers (
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  assigned_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (board_id, user_id)
);

CREATE TABLE board_favorites (
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (board_id, user_id)
);

CREATE TABLE board_recent_visits (
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  visited_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (board_id, user_id)
);
CREATE INDEX board_recent_visits_user_idx ON board_recent_visits(user_id, visited_at DESC);

CREATE TABLE board_posts (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  category_id TEXT REFERENCES board_categories(id) ON DELETE SET NULL,
  author_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 240),
  content TEXT NOT NULL DEFAULT '',
  content_document TEXT NOT NULL DEFAULT '{"type":"doc","content":[{"type":"paragraph"}]}',
  post_prefix TEXT,
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  is_notice INTEGER NOT NULL DEFAULT 0,
  is_important INTEGER NOT NULL DEFAULT 0,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  view_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  attachment_count INTEGER NOT NULL DEFAULT 0,
  cover_attachment_id TEXT REFERENCES board_attachments(id) ON DELETE SET NULL,
  -- 목록 썸네일용 비정규 컬럼(원본은 get_board_posts 가 jsonb_path_query_first 로 매번 본문에서 뽑았다).
  -- 서버가 저장할 때마다 content_document 에서 다시 채운다. D1 은 목록마다 큰 본문을 읽지 않으려고 둔다.
  thumb_inline_attachment_id TEXT,
  thumb_external_image_src TEXT,
  thumb_youtube_id TEXT,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft','published','hidden','deleted')),
  published_at TEXT,
  edited_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX board_posts_list_idx ON board_posts(board_id, status, is_pinned DESC, created_at DESC);
CREATE INDEX board_posts_recent_idx ON board_posts(status, created_at DESC);
CREATE INDEX board_posts_author_idx ON board_posts(author_user_id);

CREATE TABLE board_comments (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES board_posts(id) ON DELETE CASCADE,
  parent_comment_id TEXT REFERENCES board_comments(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 5000),
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX board_comments_post_idx ON board_comments(post_id, created_at);

CREATE TABLE board_reactions (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES board_posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  reaction_type TEXT NOT NULL DEFAULT 'like' CHECK (reaction_type IN ('like','helpful','support')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (post_id, user_id, reaction_type)
);

CREATE TABLE board_post_views (
  post_id TEXT NOT NULL REFERENCES board_posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  viewed_on TEXT NOT NULL,                     -- YYYY-MM-DD
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (post_id, user_id, viewed_on)
);

-- storage_path 는 R2 키(FILES 버킷)다. 원본 Storage 경로와 같은 형식: <board>/<user>/<inline|general>/<post>/<uuid>[-name].
CREATE TABLE board_attachments (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  post_id TEXT REFERENCES board_posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES board_comments(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0 AND file_size <= 20971520),
  uploaded_by TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  purpose TEXT NOT NULL DEFAULT 'general_attachment' CHECK (purpose IN ('inline_image','general_attachment')),
  lifecycle_status TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_status IN ('pending','active','cleanup_candidate','deleted')),
  alt_text TEXT,
  caption TEXT,
  alignment TEXT CHECK (alignment IS NULL OR alignment IN ('left','center','right')),
  display_size TEXT CHECK (display_size IS NULL OR display_size IN ('original','small','medium','large','custom','full')),
  display_width INTEGER CHECK (display_width IS NULL OR display_width BETWEEN 80 AND 2560),
  sort_order INTEGER,
  image_width INTEGER CHECK (image_width IS NULL OR image_width > 0),
  image_height INTEGER CHECK (image_height IS NULL OR image_height > 0),
  image_format TEXT CHECK (image_format IS NULL OR image_format IN ('jpeg','png','webp','gif')),
  cleanup_after TEXT,
  removed_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT attachment_owner CHECK ((post_id IS NOT NULL) + (comment_id IS NOT NULL) = 1),
  CONSTRAINT board_inline_image_metadata CHECK (
    purpose <> 'inline_image' OR (
      mime_type IN ('image/jpeg','image/png','image/webp','image/gif')
      AND file_size <= 10485760
      AND image_width IS NOT NULL AND image_height IS NOT NULL AND image_format IS NOT NULL))
);
CREATE INDEX board_attachments_post_idx ON board_attachments(post_id) WHERE deleted_at IS NULL;
CREATE INDEX board_attachments_cleanup_idx ON board_attachments(lifecycle_status, cleanup_after)
  WHERE lifecycle_status = 'cleanup_candidate' AND deleted_at IS NULL;

-- 분류(탭)별·글별 열람자 목록. 한 줄도 없으면 게시판 권한만 따르고, 한 줄이라도 있으면 그 사람들만 본다.
CREATE TABLE board_category_access (
  category_id TEXT NOT NULL REFERENCES board_categories(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (category_id, user_id)
);

CREATE TABLE board_post_access (
  post_id TEXT NOT NULL REFERENCES board_posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (post_id, user_id)
);

-- 서명 URL 용 비밀값 등 서버 내부 값. 첫 사용 때 서버가 무작위로 만든다. 어떤 API 도 이 표를 내보내지 않는다.
CREATE TABLE IF NOT EXISTS internal_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
