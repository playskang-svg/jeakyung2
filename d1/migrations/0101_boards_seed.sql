-- 기본 게시판 시드(202607310001 말미 + 202608100001). 실데이터는 scripts/migrate/boards.mjs 가 같은 id 로 덮어쓴다
-- (INSERT OR REPLACE — code/slug 가 겹치면 이 시드 행이 지워지고 이관 행이 들어간다).
-- id 는 고정값이라 이 파일을 다시 적용해도(수동 실행 시) 중복되지 않는다.

INSERT OR IGNORE INTO board_groups (id, name, code, description, sort_order, is_system) VALUES
 ('679d0508-671c-4157-9727-1bdf66216b27','회사','company','전사 공지와 업무 게시판',10,1),
 ('00000000-0000-4000-8000-0000000b0002','부서','department','부서별 게시판',20,1),
 ('00000000-0000-4000-8000-0000000b0003','프로젝트','project','프로젝트 게시판',30,1),
 ('00000000-0000-4000-8000-0000000b0004','보관','archived','보관된 게시판',999,1);

-- 공지사항: 전 임직원 열람. 글쓰기는 board_permission_rules 에 없어 관리자(최고 관리자)만 쓴다.
INSERT OR IGNORE INTO boards (id, group_id, name, slug, description, board_type, settings, sort_order) VALUES
 ('00000000-0000-4000-8000-0000000b1001','679d0508-671c-4157-9727-1bdf66216b27','공지사항','company-notice','전 임직원 공지 게시판','notice',
  '{"show_in_sidebar":true,"allow_comments":true,"allow_replies":true,"allow_attachments":true,"allow_images":true,"allow_anonymous":false,"show_views":true,"allow_reactions":true,"show_post_number":true,"search_enabled":true,"page_size":20,"default_sort":"latest","max_file_size_mb":20,"max_inline_image_size_mb":10,"max_inline_images":20,"max_total_attachment_mb":50,"preserve_image_originals":false}',10),
 ('00000000-0000-4000-8000-0000000b1002','679d0508-671c-4157-9727-1bdf66216b27','지입관리업무','consignment-work','지입 차량과 계약 관리 업무를 공유하는 게시판입니다.','free',
  '{"show_in_sidebar":true,"allow_comments":true,"allow_replies":true,"allow_attachments":false,"allow_images":false,"allow_anonymous":false,"show_views":true,"allow_reactions":false,"show_post_number":true,"search_enabled":true,"page_size":20,"default_sort":"latest","max_file_size_mb":20,"max_inline_image_size_mb":10,"max_inline_images":20,"max_total_attachment_mb":50,"preserve_image_originals":false}',40);

INSERT OR IGNORE INTO board_permission_rules (id, board_id, action, target_type, target_id, effect)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))),2) || '-a' || substr(lower(hex(randomblob(2))),2) || '-' || lower(hex(randomblob(6))),
       b.id, a.value, 'all', NULL, 'allow'
FROM boards b
JOIN json_each('["sidebar_view","list_read","detail_read","comment_create","own_comment_update","own_comment_delete","attachment_view","attachment_download"]') a
WHERE b.slug = 'company-notice'
  AND NOT EXISTS (SELECT 1 FROM board_permission_rules r WHERE r.board_id = b.id);

INSERT OR IGNORE INTO board_permission_rules (id, board_id, action, target_type, target_id, effect)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))),2) || '-a' || substr(lower(hex(randomblob(2))),2) || '-' || lower(hex(randomblob(6))),
       b.id, a.value, 'all', NULL, 'allow'
FROM boards b
JOIN json_each('["sidebar_view","list_read","detail_read","post_create","own_post_update","own_post_delete","comment_create","own_comment_update","own_comment_delete","attachment_view","attachment_download","attachment_upload"]') a
WHERE b.slug = 'consignment-work'
  AND NOT EXISTS (SELECT 1 FROM board_permission_rules r WHERE r.board_id = b.id);
