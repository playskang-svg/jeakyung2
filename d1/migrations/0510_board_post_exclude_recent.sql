-- 게시글 '최근게시 미포함': 체크한 글은 최근 게시글 목록(대시보드 위젯·최근글 피드)에 나오지 않는다.
ALTER TABLE board_posts ADD COLUMN exclude_from_recent INTEGER NOT NULL DEFAULT 0;
