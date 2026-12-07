-- 일반업무·지입업무 게시판: 새 글 '최근게시 미포함'을 기본으로 체크하고, 이미 올라간 글도 최근 게시글에서 뺀다.
UPDATE boards SET settings = json_set(COALESCE(settings,'{}'), '$.exclude_recent_default', json('true'))
 WHERE name LIKE '일반업무%' OR name LIKE '지입업무%';
UPDATE board_posts SET exclude_from_recent = 1
 WHERE board_id IN (SELECT id FROM boards WHERE name LIKE '일반업무%' OR name LIKE '지입업무%');
