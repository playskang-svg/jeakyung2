// scripts/migrate/boards.mjs 의 변환·SQL 을 샘플 JSON 으로 검증한다: 실제 마이그레이션 스키마에 두 번 넣어도 같은 결과(멱등).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createEnv } from './d1shim.mjs';
import { TABLES, buildBoardsSql } from '../../scripts/migrate/boards.mjs';

const sampleDir = new URL('../../scripts/migrate/sample/boards/', import.meta.url);
const data = Object.fromEntries(Object.keys(TABLES).map((t) => [t, JSON.parse(fs.readFileSync(new URL(`${t}.json`, sampleDir), 'utf8'))]));
const root = new URL('../../d1/migrations/', import.meta.url);
const env = createEnv(['0001_core.sql', '0010_identity.sql', '0100_boards.sql', '0101_boards_seed.sql'].map((f) => new URL(f, root)));
const db = env.sqlite;
const U1 = 'a0000000-0000-4000-8000-000000000002';
const U2 = 'a0000000-0000-4000-8000-000000000003';
for (const [id, name] of [[U1, 'one'], [U2, 'two']]) {
  db.prepare('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)').run(id, `${name}@x.kr`, 'x');
  db.prepare("INSERT INTO profiles (id,name,email,membership_status) VALUES (?,?,?,'approved')").run(id, name, `${name}@x.kr`);
}
db.prepare("INSERT INTO departments (id,code,name) VALUES ('dddddddd-0000-4000-8000-000000000001','d1','x')").run();
const count = (table) => db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;

test('샘플 변환: 시드와 겹치는 board/group 은 이관 행으로 대체되고, 두 번 돌려도 같다', () => {
  const { sql, files, warnings } = buildBoardsSql(data);
  assert.deepEqual(warnings, []);
  assert.equal(count('boards'), 2, '시드 보드 2개(company-notice, consignment-work)');
  for (let run = 0; run < 2; run += 1) {
    db.exec(sql);
    assert.equal(count('board_groups'), 4 - 0, '시드 4개 중 company 만 같은 id → 4개 그대로');
    assert.equal(count('boards'), 3, 'company-notice 는 id 가 다른 이관 행으로 대체, consignment-work 는 남는다, gallery 추가');
    assert.equal(count('board_posts'), 3);
    assert.equal(count('board_attachments'), 3);
    assert.equal(count('board_comments'), 2);
    assert.equal(count('board_permission_rules'), 3 + 12, '시드 company-notice 규칙은 보드와 함께 지워지고 consignment-work 규칙 12개가 남는다');
  }
  assert.equal(db.prepare("SELECT id FROM boards WHERE slug='company-notice'").get().id, data.boards[0].id);
  assert.equal(db.prepare("SELECT settings FROM boards WHERE slug='gallery'").get().settings, JSON.stringify(data.boards[1].settings));
  assert.equal(db.prepare("SELECT is_active FROM boards WHERE slug='gallery'").get().is_active, 1);
  assert.equal(files.length, 2, '삭제 처리된 첨부의 파일은 R2 목록에 없다');
  assert.ok(files.every((f) => /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/(inline|general)\//.test(f.key)));
});

test('글: 큰 본문 조각 이어붙임, 따옴표, 대표 이미지, 썸네일 컬럼, 대댓글 순서', () => {
  const big = db.prepare("SELECT content, content_document FROM board_posts WHERE title='아주 긴 글'").get();
  assert.equal(big.content, data.board_posts[1].content);
  assert.deepEqual(JSON.parse(big.content_document), data.board_posts[1].content_document);
  const p = db.prepare("SELECT * FROM board_posts WHERE id=?").get(data.board_posts[0].id);
  assert.equal(p.title, "행사 '사진' 후기");
  assert.equal(p.cover_attachment_id, data.board_attachments[0].id);
  assert.equal(p.thumb_inline_attachment_id, data.board_attachments[0].id);
  assert.equal(p.thumb_youtube_id, 'dQw4w9WgXcQ');
  assert.equal(JSON.parse(p.content_document).content[1].attrs.size, 'full');
  const ext = db.prepare('SELECT thumb_external_image_src s, deleted_at d FROM board_posts WHERE id=?').get(data.board_posts[2].id);
  assert.equal(ext.s, 'https://example.com/a.jpg');
  assert.ok(ext.d);
  assert.equal(db.prepare('SELECT parent_comment_id p FROM board_comments WHERE id=?').get(data.board_comments[0].id).p, data.board_comments[1].id);
  assert.equal(db.prepare('SELECT visited_at v FROM board_recent_visits').get().v, '2026-10-02T01:02:03.456Z');
  assert.equal(db.prepare('SELECT viewed_on v FROM board_post_views').get().v, '2026-10-02');
});
