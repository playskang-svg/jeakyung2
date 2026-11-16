// scripts/migrate/approval.mjs 변환 검증: 샘플 JSON → SQL → 진짜 SQLite(마이그레이션 적용본)에 두 번 적용.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createD1 } from './approval-d1.mjs';
import { buildApprovalSql, TABLES, SEED_ID_PREFIX } from '../../scripts/migrate/approval.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sample = path.join(root, 'scripts/migrate/sample/approval');
const data = Object.fromEntries(Object.keys(TABLES).map((t) => [t, fs.existsSync(path.join(sample, `${t}.json`)) ? JSON.parse(fs.readFileSync(path.join(sample, `${t}.json`), 'utf8')) : []]));
const U1 = '00000000-0000-4000-8000-0000000000a1'; const U2 = '00000000-0000-4000-8000-0000000000a2';

test('샘플 이관: 변환·멱등·FK·시드 교체·시퀀스·파일 목록', async () => {
  const DB = createD1(['0001_core', '0010_identity', '0200_approval_core', '0201_approval_seed'].map((n) => path.join(root, 'd1/migrations', `${n}.sql`)));
  const sqlite = DB.raw;
  for (const [id, key] of [[U1, 'u1'], [U2, 'u2']]) {
    sqlite.exec(`INSERT INTO users (id,email,password_hash) VALUES ('${id}','${key}@x.test','x')`);
    sqlite.exec(`INSERT INTO profiles (id,name,email,membership_status) VALUES ('${id}','${key}','${key}@x.test','approved')`);
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM approval_templates').get().n, 5); // 시드
  const { sql, files, stats, warnings } = buildApprovalSql(data);
  assert.ok(Math.max(...sql.split('\n').map((l) => Buffer.byteLength(l))) < 100_000, 'D1 문장 100KB 제한');
  assert.equal(stats.approval_documents, 1);
  assert.equal(warnings.length, 1); // 모르는 기안자 문서
  assert.deepEqual(files.map((f) => f.key), [
    `approval/attachments/00000000-0000-4000-8000-0000000000d1/${U1}/abc-file.txt`,
    `approval/credentials/${U2}/stamp.png`,
  ]);
  for (let round = 0; round < 2; round++) { // 멱등: 두 번 적용해도 같다
    sqlite.exec(sql);
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    const n = (t, where = '1') => sqlite.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${where}`).get().n;
    assert.equal(n('approval_templates'), 1); // 시드는 원본으로 교체
    assert.equal(n('approval_templates', `id LIKE '${SEED_ID_PREFIX}%'`), 0);
    assert.equal(n('approval_categories'), 1);
    assert.equal(n('approval_documents'), 1);
    assert.equal(n('approval_lines'), 1);
    assert.equal(n('approval_line_assignees'), 1);
    assert.equal(n('approval_actions'), 2);
    assert.equal(n('approval_attachments'), 2);
    assert.equal(n('approval_credentials'), 1);
    assert.equal(n('groupware_notifications'), 1);
  }
  const g = (s, ...a) => sqlite.prepare(s).get(...a);
  assert.equal(g('SELECT current_version_id v FROM approval_templates').v, '11111111-0000-4000-8000-000000000003');
  const d = g('SELECT * FROM approval_documents');
  assert.equal(d.current_revision_id, '11111111-0000-4000-8000-000000000006');
  assert.equal(d.title, "작은따옴표 ' 포함 제목");
  assert.equal(d.submitted_at, '2026-08-10T01:02:03.456Z');
  assert.equal(JSON.parse(g('SELECT body_json b FROM approval_document_revisions').b).text.length, 30000); // 큰 본문 조각 이어붙임
  assert.equal(g('SELECT is_blocking v FROM approval_lines').v, 1);
  assert.equal(g('SELECT is_default v FROM approval_credentials').v, 1);
  const seq = sqlite.prepare('SELECT * FROM approval_number_sequences').all();
  assert.equal(seq.length, 1);
  assert.equal(seq[0].last_number, 7); // 문서 번호 JR-2026-000007 보다 작지 않다
  assert.equal(seq[0].sequence_month, 0);
  assert.equal(g('SELECT route r FROM groupware_notifications').r, '/approval/documents/11111111-0000-4000-8000-000000000005');
  assert.equal(JSON.parse(g("SELECT credential_snapshot c FROM approval_actions WHERE action_type='approve'").c).credential_id, '11111111-0000-4000-8000-000000000014');
  // 자식 행이 있는 상태에서 다시 적용해도 자식이 사라지지 않는다(CASCADE 방지) — 위 round 2 가 이미 확인
});

test('원본 데이터가 없으면 시드를 건드리지 않는다', () => {
  const { sql } = buildApprovalSql({});
  assert.ok(!sql.includes('DELETE FROM'));
});
