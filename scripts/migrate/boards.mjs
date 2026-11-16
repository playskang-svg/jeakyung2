#!/usr/bin/env node
// boards 이관: Supabase(게시판·분류·권한·글·댓글·첨부·반응·열람 제한) → D1 upsert SQL + R2 업로드 목록.
//
//   라이브:  SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/migrate/boards.mjs [--download-files] [--out DIR]
//   샘플:    node scripts/migrate/boards.mjs --from-dir scripts/migrate/sample/boards [--out DIR]
//
// 출력(기본 .wrangler/migrate-out):
//   boards.sql           D1 에 넣을 SQL.  npx wrangler d1 execute DB --remote --file .wrangler/migrate-out/boards.sql
//   boards.r2.json       R2 업로드 목록 [{key, file, contentType, size}]. key 는 원본 Storage 경로 그대로(<board>/<user>/<inline|general>/<post>/<file>)
//   boards.r2.cmds.txt   wrangler r2 object put 명령 목록(--download-files 로 파일을 받아 둔 경우)
//
// 실행 순서: identity.mjs(profiles·departments…) → boards.mjs → portal.mjs. 글·댓글·첨부의 작성자가 profiles 를 참조한다.
// 멱등: INSERT … ON CONFLICT DO UPDATE 만 쓴다(INSERT OR REPLACE 는 삭제 후 삽입이라 자식 행이 CASCADE 로 사라진다).
//   시드(0101)가 만든 같은 slug/code 의 행은 id 가 다르면 먼저 지운다(자식인 시드 권한 규칙도 같이 지워진다).
// 순서: 외래키를 미루지 않아도 되도록 부모 → 자식 순으로 쓴다. 글의 대표 이미지(첨부를 가리킴)는 첨부를 넣은 뒤 UPDATE 로 채운다.
// 큰 본문: D1 은 SQL 문 하나가 100KB 를 넘으면 받지 않는다. 본문(content_document 최대 2MB)은 첫 조각만 넣고 나머지는 UPDATE … || '…' 로 이어 붙인다.
// 이관하지 않는 것: 삭제 처리가 끝난 첨부(deleted_at 있음)의 파일, 기록 없이 Storage 에 남은 파일(orphan).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { documentThumbnails } from '../../api/lib/boardDocument.js';

const BUCKET = 'groupware-board-attachments';
const R2_BUCKET = 'jeakyung2-files';
const PAGE = 1000;
const CHUNK_BYTES = 40_000;

// ---- 변환 ----
export const toIso = (v) => {
  if (v == null || v === '') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const bool = (v) => (v ? 1 : 0);
const now = () => new Date().toISOString();
const jsonText = (v, fallback) => (v == null ? fallback : typeof v === 'string' ? v : JSON.stringify(v));
const dateOnly = (v) => (v == null || v === '' ? null : String(v).slice(0, 10));

export function sqlValue(v) {
  if (v == null) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

export function chunkByBytes(text, maxBytes = CHUNK_BYTES) {
  const chunks = [];
  let current = '';
  let size = 0;
  for (const ch of String(text)) {
    const bytes = Buffer.byteLength(ch);
    if (size + bytes > maxBytes) { chunks.push(current); current = ''; size = 0; }
    current += ch; size += bytes;
  }
  chunks.push(current);
  return chunks;
}

function upsert(table, rows, cols, keys, { longColumns = [] } = {}) {
  if (!rows.length) return '';
  const upd = cols.filter((c) => !keys.includes(c)).map((c) => `${c}=excluded.${c}`);
  const conflict = upd.length ? `DO UPDATE SET ${upd.join(', ')}` : 'DO NOTHING';
  const where = (r) => keys.map((k) => `${k}=${sqlValue(r[k])}`).join(' AND ');
  let out = '';
  for (const row of rows) {
    const parts = {};
    const first = { ...row };
    for (const col of longColumns) {
      if (typeof row[col] === 'string' && Buffer.byteLength(row[col]) > CHUNK_BYTES) {
        const [head, ...rest] = chunkByBytes(row[col]);
        first[col] = head; parts[col] = rest;
      }
    }
    out += `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map((c) => sqlValue(first[c])).join(',')}) ON CONFLICT(${keys.join(',')}) ${conflict};\n`;
    for (const [col, rest] of Object.entries(parts)) {
      for (const piece of rest) out += `UPDATE ${table} SET ${col}=${col} || ${sqlValue(piece)} WHERE ${where(row)};\n`;
    }
  }
  return out;
}

// 자기 자신을 가리키는 행(대댓글)은 부모가 먼저 오도록 정렬한다.
function parentFirst(rows, parentKey) {
  const done = new Set();
  const pending = [...rows];
  const out = [];
  while (pending.length) {
    const before = pending.length;
    for (let i = 0; i < pending.length;) {
      const row = pending[i];
      if (!row[parentKey] || done.has(row[parentKey])) { out.push(row); done.add(row.id); pending.splice(i, 1); } else i += 1;
    }
    if (pending.length === before) { out.push(...pending); break; } // 부모가 없는 고아 — 그대로 둔다(외래키가 거부하면 경고로 드러난다).
  }
  return out;
}

export const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', txt: 'text/plain', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
export const mimeFor = (name) => MIME[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream';

// data: Supabase REST 행 그대로 { board_groups, boards, board_categories, board_permission_rules, board_managers, board_favorites,
//   board_recent_visits, board_posts, board_attachments, board_comments, board_reactions, board_post_views, board_category_access, board_post_access }
export function buildBoardsSql(data) {
  const warnings = [];
  const g = (name) => data[name] ?? [];
  const ts = (v) => toIso(v) ?? now();
  const out = ['PRAGMA defer_foreign_keys = on;\n'];

  // 시드 행과 slug/code 가 겹치는데 id 가 다르면 시드 행을 먼저 지운다.
  for (const r of g('board_groups')) out.push(`DELETE FROM board_groups WHERE code=${sqlValue(r.code)} AND id<>${sqlValue(r.id)};\n`);
  for (const r of g('boards')) out.push(`DELETE FROM boards WHERE slug=${sqlValue(r.slug)} AND id<>${sqlValue(r.id)};\n`);

  out.push(upsert('board_groups', g('board_groups').map((r) => ({
    id: r.id, name: r.name, code: r.code, description: r.description ?? null, sort_order: r.sort_order ?? 0, is_system: bool(r.is_system),
    is_active: bool(r.is_active ?? true), archived_at: toIso(r.archived_at), created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'name', 'code', 'description', 'sort_order', 'is_system', 'is_active', 'archived_at', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('boards', g('boards').map((r) => ({
    id: r.id, group_id: r.group_id ?? null, name: r.name, slug: r.slug, description: r.description ?? null, board_type: r.board_type || 'general',
    settings: jsonText(r.settings, '{}'), sort_order: r.sort_order ?? 0, is_active: bool(r.is_active ?? true), archived_at: toIso(r.archived_at),
    created_by: r.created_by ?? null, created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'group_id', 'name', 'slug', 'description', 'board_type', 'settings', 'sort_order', 'is_active', 'archived_at', 'created_by', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('board_categories', g('board_categories').map((r) => ({
    id: r.id, board_id: r.board_id, name: r.name, code: r.code, sort_order: r.sort_order ?? 0, is_active: bool(r.is_active ?? true),
    created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'board_id', 'name', 'code', 'sort_order', 'is_active', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('board_permission_rules', g('board_permission_rules').map((r) => ({
    id: r.id, board_id: r.board_id, action: r.action, target_type: r.target_type, target_id: r.target_id ?? null, effect: r.effect,
    created_by: r.created_by ?? null, created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'board_id', 'action', 'target_type', 'target_id', 'effect', 'created_by', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('board_managers', g('board_managers').map((r) => ({
    board_id: r.board_id, user_id: r.user_id, assigned_by: r.assigned_by ?? null, assigned_at: ts(r.assigned_at),
  })), ['board_id', 'user_id', 'assigned_by', 'assigned_at'], ['board_id', 'user_id']));

  out.push(upsert('board_favorites', g('board_favorites').map((r) => ({
    board_id: r.board_id, user_id: r.user_id, created_at: ts(r.created_at),
  })), ['board_id', 'user_id', 'created_at'], ['board_id', 'user_id']));

  out.push(upsert('board_recent_visits', g('board_recent_visits').map((r) => ({
    board_id: r.board_id, user_id: r.user_id, visited_at: ts(r.visited_at),
  })), ['board_id', 'user_id', 'visited_at'], ['board_id', 'user_id']));

  // 글: 대표 이미지는 첨부를 넣은 뒤에 채운다. 목록 썸네일 컬럼은 본문에서 계산한다.
  const posts = g('board_posts').map((r) => {
    const doc = jsonText(r.content_document, '{"type":"doc","content":[{"type":"paragraph"}]}');
    let thumbs = { thumb_inline_attachment_id: null, thumb_external_image_src: null, thumb_youtube_id: null };
    try { thumbs = documentThumbnails(JSON.parse(doc)); } catch { warnings.push(`board_posts ${r.id}: content_document 를 해석하지 못해 썸네일 컬럼을 비웠습니다.`); }
    return {
      id: r.id, board_id: r.board_id, category_id: r.category_id ?? null, author_user_id: r.author_user_id, title: r.title, content: r.content ?? '',
      content_document: doc, post_prefix: r.post_prefix ?? null, is_anonymous: bool(r.is_anonymous), is_notice: bool(r.is_notice),
      is_important: bool(r.is_important), is_pinned: bool(r.is_pinned), view_count: r.view_count ?? 0, comment_count: r.comment_count ?? 0,
      attachment_count: r.attachment_count ?? 0, cover_attachment_id: null, ...thumbs, status: r.status || 'published',
      published_at: toIso(r.published_at), edited_at: toIso(r.edited_at), deleted_at: toIso(r.deleted_at), created_at: ts(r.created_at), updated_at: ts(r.updated_at),
    };
  });
  out.push(upsert('board_posts', posts, ['id', 'board_id', 'category_id', 'author_user_id', 'title', 'content', 'content_document', 'post_prefix', 'is_anonymous',
    'is_notice', 'is_important', 'is_pinned', 'view_count', 'comment_count', 'attachment_count', 'cover_attachment_id', 'thumb_inline_attachment_id',
    'thumb_external_image_src', 'thumb_youtube_id', 'status', 'published_at', 'edited_at', 'deleted_at', 'created_at', 'updated_at'], ['id'],
  { longColumns: ['content', 'content_document'] }));

  const attachments = g('board_attachments');
  out.push(upsert('board_attachments', attachments.map((r) => ({
    id: r.id, board_id: r.board_id, post_id: r.post_id ?? null, comment_id: r.comment_id ?? null, storage_path: r.storage_path, original_name: r.original_name,
    mime_type: r.mime_type, file_size: r.file_size, uploaded_by: r.uploaded_by, purpose: r.purpose || 'general_attachment',
    lifecycle_status: r.lifecycle_status || 'active', alt_text: r.alt_text ?? null, caption: r.caption ?? null, alignment: r.alignment ?? null,
    display_size: r.display_size ?? null, display_width: r.display_width ?? null, sort_order: r.sort_order ?? null, image_width: r.image_width ?? null,
    image_height: r.image_height ?? null, image_format: r.image_format ?? null, cleanup_after: toIso(r.cleanup_after), removed_at: toIso(r.removed_at),
    deleted_at: toIso(r.deleted_at), created_at: ts(r.created_at),
  })), ['id', 'board_id', 'post_id', 'comment_id', 'storage_path', 'original_name', 'mime_type', 'file_size', 'uploaded_by', 'purpose', 'lifecycle_status', 'alt_text',
    'caption', 'alignment', 'display_size', 'display_width', 'sort_order', 'image_width', 'image_height', 'image_format', 'cleanup_after', 'removed_at', 'deleted_at',
    'created_at'], ['id']));
  for (const r of g('board_posts')) {
    if (r.cover_attachment_id) out.push(`UPDATE board_posts SET cover_attachment_id=${sqlValue(r.cover_attachment_id)} WHERE id=${sqlValue(r.id)};\n`);
  }

  out.push(upsert('board_comments', parentFirst(g('board_comments'), 'parent_comment_id').map((r) => ({
    id: r.id, board_id: r.board_id, post_id: r.post_id, parent_comment_id: r.parent_comment_id ?? null, author_user_id: r.author_user_id, content: r.content,
    is_anonymous: bool(r.is_anonymous), deleted_at: toIso(r.deleted_at), created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'board_id', 'post_id', 'parent_comment_id', 'author_user_id', 'content', 'is_anonymous', 'deleted_at', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('board_reactions', g('board_reactions').map((r) => ({
    id: r.id, board_id: r.board_id, post_id: r.post_id, user_id: r.user_id, reaction_type: r.reaction_type || 'like', created_at: ts(r.created_at),
  })), ['id', 'board_id', 'post_id', 'user_id', 'reaction_type', 'created_at'], ['id']));

  out.push(upsert('board_post_views', g('board_post_views').map((r) => ({
    post_id: r.post_id, user_id: r.user_id, viewed_on: dateOnly(r.viewed_on), created_at: ts(r.created_at),
  })), ['post_id', 'user_id', 'viewed_on', 'created_at'], ['post_id', 'user_id', 'viewed_on']));

  out.push(upsert('board_category_access', g('board_category_access').map((r) => ({
    category_id: r.category_id, user_id: r.user_id, created_at: ts(r.created_at),
  })), ['category_id', 'user_id', 'created_at'], ['category_id', 'user_id']));

  out.push(upsert('board_post_access', g('board_post_access').map((r) => ({
    post_id: r.post_id, user_id: r.user_id, created_at: ts(r.created_at),
  })), ['post_id', 'user_id', 'created_at'], ['post_id', 'user_id']));

  // R2: 삭제 처리가 끝나지 않은 첨부의 파일. 키는 원본 Storage 경로와 같다.
  const files = attachments.filter((r) => !r.deleted_at && r.storage_path)
    .map((r) => ({ key: r.storage_path, contentType: r.mime_type || mimeFor(r.storage_path), size: r.file_size ?? null }));
  return { sql: out.join(''), files, warnings };
}

// ---- 입력 ----
export const TABLES = {
  board_groups: 'id', boards: 'id', board_categories: 'id', board_permission_rules: 'id', board_managers: 'board_id,user_id', board_favorites: 'board_id,user_id',
  board_recent_visits: 'board_id,user_id', board_posts: 'id', board_attachments: 'id', board_comments: 'id', board_reactions: 'id',
  board_post_views: 'post_id,user_id,viewed_on', board_category_access: 'category_id,user_id', board_post_access: 'post_id,user_id',
};

function fileSource(dir) {
  return {
    table: async (name) => {
      const file = path.join(dir, `${name}.json`);
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    },
    file: async (key) => fs.readFileSync(path.join(dir, 'files', key)),
  };
}

function liveSource(url, key) {
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const get = async (u) => {
    const res = await fetch(u, { headers });
    if (!res.ok) throw new Error(`${res.status} ${u.split('?')[0]}: ${(await res.text()).slice(0, 200)}`);
    return res;
  };
  return {
    async table(name) {
      const all = [];
      for (let offset = 0; ; offset += PAGE) {
        const rows = await (await get(`${url}/rest/v1/${name}?select=*&order=${TABLES[name]}&limit=${PAGE}&offset=${offset}`)).json();
        all.push(...rows);
        if (rows.length < PAGE) return all;
      }
    },
    async file(storagePath) {
      return Buffer.from(await (await get(`${url}/storage/v1/object/${BUCKET}/${storagePath.split('/').map(encodeURIComponent).join('/')}`)).arrayBuffer());
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const outDir = opt('out') || '.wrangler/migrate-out';
  const fromDir = opt('from-dir');
  const download = args.includes('--download-files');
  if (!fromDir && !(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)) {
    console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 환경변수를 설정하거나 --from-dir 로 샘플 JSON 폴더를 지정하세요.');
    process.exit(1);
  }
  const source = fromDir ? fileSource(fromDir) : liveSource(process.env.SUPABASE_URL.replace(/\/$/, ''), process.env.SUPABASE_SERVICE_ROLE_KEY);
  const data = {};
  for (const name of Object.keys(TABLES)) data[name] = await source.table(name);

  const { sql, files, warnings } = buildBoardsSql(data);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'boards.sql'), sql);

  const manifest = [];
  const cmds = [];
  for (const item of files) {
    const file = path.join(outDir, 'r2', ...item.key.split('/'));
    let size = item.size;
    if (download || fromDir) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        const bytes = await source.file(item.key);
        fs.writeFileSync(file, bytes); size = bytes.length;
      } catch (e) { warnings.push(`파일 ${item.key} 을(를) 가져오지 못했습니다: ${e.message}`); continue; }
      cmds.push(`npx wrangler r2 object put ${R2_BUCKET}/${item.key} --file "${file}" --content-type "${item.contentType}" --remote`);
    }
    manifest.push({ key: item.key, file: download || fromDir ? file : null, contentType: item.contentType, size });
  }
  fs.writeFileSync(path.join(outDir, 'boards.r2.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(outDir, 'boards.r2.cmds.txt'), cmds.join('\n') + (cmds.length ? '\n' : ''));

  console.log(Object.keys(TABLES).map((n) => `${n} ${data[n].length}`).join(', '));
  console.log(`첨부 파일 ${manifest.length}개`);
  warnings.forEach((w) => console.warn('경고:', w));
  console.log(`→ ${path.join(outDir, 'boards.sql')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch((e) => { console.error(e); process.exit(1); });
