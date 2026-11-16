#!/usr/bin/env node
// portal 이관: Supabase(대시보드 위젯·버튼 박스·링크 페이지·페이지 이동 버튼·소식/칼럼 글·팝업·출퇴근·구글 활동 기록) → D1 upsert SQL + R2 업로드 목록.
//
//   라이브:  SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/migrate/portal.mjs [--download-media] [--out DIR]
//   샘플:    node scripts/migrate/portal.mjs --from-dir scripts/migrate/sample/portal [--out DIR]
//
// 출력(기본 .wrangler/migrate-out):
//   portal.sql           D1 에 넣을 SQL.  npx wrangler d1 execute DB --remote --file .wrangler/migrate-out/portal.sql
//   portal.r2.json       R2 업로드 목록 [{key, file, contentType, size}]  (공개 이미지: public-site-media 버킷 → R2 의 public-site-media/<folder>/<file>)
//   portal.r2.cmds.txt   wrangler r2 object put 명령 목록(--download-media 로 파일을 받아 둔 경우)
//
// 실행 순서: identity.mjs → boards.mjs → portal.mjs (boards 테이블의 id 를 link_page_items/button_box_items 가 참조한다. profiles 도 먼저 있어야 한다).
// 멱등: INSERT … ON CONFLICT(키) DO UPDATE 만 쓴다(INSERT OR REPLACE 는 삭제 후 삽입이라 자식 행이 CASCADE 로 사라진다).
// 이미지 주소: 원본 글·팝업·버튼 본문에 박힌 Supabase Storage 공개 주소(…/storage/v1/object/public/public-site-media/<folder>/<file>)는
//   사이트 내부 경로 /api/gw/public-media/<folder>/<file> 로 바꾸고, 해당 파일을 R2 목록에 넣는다.
// 큰 본문: D1 은 SQL 문 하나가 100KB 를 넘으면 받지 않는다. content_html 은 첫 조각만 넣고 나머지는 UPDATE … || '…' 로 이어 붙인다.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MEDIA_BUCKET = 'public-site-media';
const MEDIA_FOLDERS = ['articles', 'buttons'];
const R2_BUCKET = 'jeakyung2-files';
const R2_PREFIX = 'public-site-media/';
const PAGE = 1000;
const CHUNK_BYTES = 40_000; // SQL 문 하나(100KB 한도)에 안전하게 들어가는 크기. 한글은 3바이트라 글자 수가 아니라 바이트로 센다.

// ---- 변환 ----
export const toIso = (v) => {
  if (v == null || v === '') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const bool = (v) => (v ? 1 : 0);
const json = (v, fallback = null) => (v == null ? fallback : typeof v === 'string' ? v : JSON.stringify(v));
const dateOnly = (v) => (v == null || v === '' ? null : String(v).slice(0, 10));
const now = () => new Date().toISOString();

export function sqlValue(v) {
  if (v == null) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

// 문자열을 UTF-8 바이트 기준으로 잘라 조각 배열로(서로게이트 쌍을 쪼개지 않는다).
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

// longColumns: 긴 문자열 컬럼 이름들. 첫 조각으로 upsert 하고 나머지는 이어 붙인다.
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

// 공개 이미지 주소 바꾸기. 바꾼 파일은 media 에 모은다.
const MEDIA_URL = new RegExp(`https?://[^\\s"'<>)\\\\]+/storage/v1/object/(?:public|sign)/${MEDIA_BUCKET}/((?:${MEDIA_FOLDERS.join('|')})/[0-9A-Za-z._-]+)(?:\\?[^\\s"'<>)\\\\]*)?`, 'g');
function makeRewriter(media, warnings) {
  const rewrite = (value) => (typeof value === 'string'
    ? value.replace(MEDIA_URL, (_, objectPath) => { media.add(objectPath); return `/api/gw/public-media/${objectPath}`; })
    : value);
  const check = (value, where) => {
    if (typeof value === 'string' && value.includes(`/${MEDIA_BUCKET}/`) && !value.includes('/api/gw/public-media/')) {
      warnings.push(`${where}: public-site-media 주소를 옮기지 못했습니다(알 수 없는 폴더 또는 형식).`);
    }
  };
  return { rewrite, check };
}

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
export const mimeFor = (name) => MIME[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream';

// data: { dashboard_widgets, dashboard_widget_assignments, user_dashboard_preferences, button_boxes, button_box_items, link_pages,
//         link_page_items, quick_links, site_articles, popup_documents, attendance_records, google_activity_logs }  (Supabase REST 행 그대로)
export function buildPortalSql(data) {
  const warnings = [];
  const media = new Set();
  const { rewrite, check } = makeRewriter(media, warnings);
  // 바꾼 뒤에도 public-site-media 주소가 남아 있으면 경고(알 수 없는 폴더 등).
  const rw = (value, where) => { const out = rewrite(value ?? null); check(out, where); return out; };
  const g = (name) => data[name] ?? [];
  const out = ['PRAGMA defer_foreign_keys = on;\n'];
  const ts = (v) => toIso(v) ?? now();

  out.push(upsert('button_boxes', g('button_boxes').map((r) => ({
    id: r.id, title: r.title, style: r.style || 'cards', is_active: bool(r.is_active ?? true), created_by: r.created_by ?? null,
    created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'title', 'style', 'is_active', 'created_by', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('link_pages', g('link_pages').map((r) => ({
    id: r.id, title: r.title, slug: r.slug, description: r.description ?? null, is_active: bool(r.is_active ?? true), sort_order: r.sort_order ?? 0,
    button_box_id: r.button_box_id ?? null, visibility: r.visibility || 'all', created_by: r.created_by ?? null, created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'title', 'slug', 'description', 'is_active', 'sort_order', 'button_box_id', 'visibility', 'created_by', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('button_box_items', g('button_box_items').map((r) => {
    return {
      id: r.id, box_id: r.box_id, label: r.label, description: r.description ?? null, url: rewrite(r.url), link_type: r.link_type || 'external',
      board_id: r.board_id ?? null, target_page_id: r.target_page_id ?? null, thumbnail_url: rw(r.thumbnail_url, `button_box_items ${r.id}`),
      sort_order: r.sort_order ?? 0, created_at: ts(r.created_at), updated_at: ts(r.updated_at),
    };
  }), ['id', 'box_id', 'label', 'description', 'url', 'link_type', 'board_id', 'target_page_id', 'thumbnail_url', 'sort_order', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('link_page_items', g('link_page_items').map((r) => ({
    id: r.id, page_id: r.page_id, label: r.label, item_type: r.item_type || 'board', board_id: r.board_id ?? null, target_page_id: r.target_page_id ?? null,
    url: r.url ?? null, content: rewrite(json(r.content, '{}')), button_box_id: r.button_box_id ?? null, sort_order: r.sort_order ?? 0,
    created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'page_id', 'label', 'item_type', 'board_id', 'target_page_id', 'url', 'content', 'button_box_id', 'sort_order', 'created_at', 'updated_at'], ['id'], { longColumns: ['content'] }));

  out.push(upsert('dashboard_widgets', g('dashboard_widgets').map((r) => ({
    id: r.id, widget_type: r.widget_type, title: r.title, description: r.description ?? null, route: r.route ?? null, configuration: json(r.configuration, '{}'),
    size: r.size || 'medium', sort_order: r.sort_order ?? 0, is_required: bool(r.is_required), allow_user_hide: bool(r.allow_user_hide ?? true),
    allow_user_reorder: bool(r.allow_user_reorder ?? true), is_active: bool(r.is_active ?? true), archived_at: toIso(r.archived_at), created_by: r.created_by ?? null,
    created_at: ts(r.created_at), updated_at: ts(r.updated_at),
  })), ['id', 'widget_type', 'title', 'description', 'route', 'configuration', 'size', 'sort_order', 'is_required', 'allow_user_hide', 'allow_user_reorder', 'is_active', 'archived_at', 'created_by', 'created_at', 'updated_at'], ['id']));

  out.push(upsert('dashboard_widget_assignments', g('dashboard_widget_assignments').map((r) => ({
    id: r.id, widget_id: r.widget_id, target_type: r.target_type, target_id: r.target_id ?? null, effect: r.effect, created_by: r.created_by ?? null, created_at: ts(r.created_at),
  })), ['id', 'widget_id', 'target_type', 'target_id', 'effect', 'created_by', 'created_at'], ['id']));

  out.push(upsert('user_dashboard_preferences', g('user_dashboard_preferences').map((r) => ({
    user_id: r.user_id, widget_id: r.widget_id, custom_order: r.custom_order ?? null, is_hidden: bool(r.is_hidden), updated_at: ts(r.updated_at),
  })), ['user_id', 'widget_id', 'custom_order', 'is_hidden', 'updated_at'], ['user_id', 'widget_id']));

  out.push(upsert('quick_links', g('quick_links').map((r) => ({
    id: r.id, label: r.label, url: r.url, variant: r.variant || 'plain', size: r.size || 'md', open_in: r.open_in || 'frame', visibility: r.visibility || 'all',
    sort_order: r.sort_order ?? 100, is_active: bool(r.is_active ?? true), created_at: ts(r.created_at), updated_at: ts(r.updated_at),
    created_by: r.created_by ?? null, updated_by: r.updated_by ?? null,
  })), ['id', 'label', 'url', 'variant', 'size', 'open_in', 'visibility', 'sort_order', 'is_active', 'created_at', 'updated_at', 'created_by', 'updated_by'], ['id']));

  const articleCols = ['id', 'title', 'category', 'summary', 'author', 'thumbnail_url', 'content_mode', 'content_html', 'service_key', 'published_at', 'sort_order',
    'is_active', 'archived_at', 'created_by', 'updated_by', 'created_at', 'updated_at'];
  out.push(upsert('site_articles', g('site_articles').map((r) => {
    return {
      id: r.id, title: r.title, category: r.category ?? null, summary: r.summary ?? null, author: r.author ?? null, thumbnail_url: rw(r.thumbnail_url, `site_articles ${r.id} thumbnail`),
      content_mode: r.content_mode || 'editor', content_html: rw(r.content_html, `site_articles ${r.id} content`), service_key: r.service_key ?? null, published_at: ts(r.published_at),
      sort_order: r.sort_order ?? 100, is_active: bool(r.is_active ?? true), archived_at: toIso(r.archived_at), created_by: r.created_by ?? null, updated_by: r.updated_by ?? null,
      created_at: ts(r.created_at), updated_at: ts(r.updated_at),
    };
  }), articleCols, ['id'], { longColumns: ['content_html'] }));

  out.push(upsert('popup_documents', g('popup_documents').map((r) => {
    return {
      id: r.id, title: r.title, content_mode: r.content_mode || 'editor', content_html: rw(r.content_html, `popup_documents ${r.id}`), size: r.size || 'medium',
      targets: JSON.stringify(Array.isArray(r.targets) ? r.targets : []), starts_at: ts(r.starts_at), ends_at: toIso(r.ends_at), sort_order: r.sort_order ?? 100,
      is_active: bool(r.is_active ?? true), archived_at: toIso(r.archived_at), created_by: r.created_by ?? null, updated_by: r.updated_by ?? null,
      created_at: ts(r.created_at), updated_at: ts(r.updated_at),
    };
  }), ['id', 'title', 'content_mode', 'content_html', 'size', 'targets', 'starts_at', 'ends_at', 'sort_order', 'is_active', 'archived_at', 'created_by', 'updated_by', 'created_at', 'updated_at'], ['id'], { longColumns: ['content_html'] }));

  // 출퇴근은 한 번 적힌 시각을 D1 방아쇠가 고치지 못하게 한다. 이미 옮긴 뒤 같은 값으로 다시 돌리는 것은 문제없다.
  out.push(upsert('attendance_records', g('attendance_records').map((r) => ({
    id: r.id, profile_id: r.profile_id, work_date: dateOnly(r.work_date), checked_in_at: toIso(r.checked_in_at), checked_out_at: toIso(r.checked_out_at), created_at: ts(r.created_at),
  })), ['id', 'profile_id', 'work_date', 'checked_in_at', 'checked_out_at', 'created_at'], ['id']));

  out.push(upsert('google_activity_logs', g('google_activity_logs').map((r) => ({
    id: r.id, user_id: r.user_id ?? null, kind: r.kind, title: r.title, target_id: r.target_id ?? null, url: r.url ?? null, created_at: ts(r.created_at),
  })), ['id', 'user_id', 'kind', 'title', 'target_id', 'url', 'created_at'], ['id']));

  return { sql: out.join(''), media, warnings };
}

// ---- 입력 ----
const TABLES = {
  dashboard_widgets: 'id', dashboard_widget_assignments: 'id', user_dashboard_preferences: 'user_id,widget_id', button_boxes: 'id', button_box_items: 'id',
  link_pages: 'id', link_page_items: 'id', quick_links: 'id', site_articles: 'id', popup_documents: 'id', attendance_records: 'id', google_activity_logs: 'id',
};

function fileSource(dir) {
  const read = (name) => {
    const file = path.join(dir, `${name}.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  };
  return {
    table: async (name) => read(name),
    listMedia: async () => [],
    media: async (objectPath) => fs.readFileSync(path.join(dir, 'media', objectPath)),
  };
}

function liveSource(url, key) {
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const get = async (u, init = {}) => {
    const res = await fetch(u, { ...init, headers: { ...headers, ...(init.headers || {}) } });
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
    // 버킷에 있는 모든 공개 이미지(글에 아직 안 쓰인 것까지). 반환: [objectPath]
    async listMedia() {
      const found = [];
      for (const folder of MEDIA_FOLDERS) {
        for (let offset = 0; ; offset += PAGE) {
          const rows = await (await get(`${url}/storage/v1/object/list/${MEDIA_BUCKET}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: folder, limit: PAGE, offset }),
          })).json();
          found.push(...rows.filter((r) => r.id).map((r) => `${folder}/${r.name}`));
          if (rows.length < PAGE) break;
        }
      }
      return found;
    },
    async media(objectPath) {
      return Buffer.from(await (await get(`${url}/storage/v1/object/${MEDIA_BUCKET}/${objectPath.split('/').map(encodeURIComponent).join('/')}`)).arrayBuffer());
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const outDir = opt('out') || '.wrangler/migrate-out';
  const fromDir = opt('from-dir');
  const download = args.includes('--download-media');
  if (!fromDir && !(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)) {
    console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 환경변수를 설정하거나 --from-dir 로 샘플 JSON 폴더를 지정하세요.');
    process.exit(1);
  }
  const source = fromDir ? fileSource(fromDir) : liveSource(process.env.SUPABASE_URL.replace(/\/$/, ''), process.env.SUPABASE_SERVICE_ROLE_KEY);
  const data = {};
  for (const name of Object.keys(TABLES)) data[name] = await source.table(name);

  const { sql, media, warnings } = buildPortalSql(data);
  for (const objectPath of await source.listMedia()) media.add(objectPath);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'portal.sql'), sql);

  const manifest = [];
  const cmds = [];
  for (const objectPath of [...media].sort()) {
    const key = R2_PREFIX + objectPath;
    const file = path.join(outDir, 'r2', key);
    let size = null;
    if (download || fromDir) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        const bytes = await source.media(objectPath);
        fs.writeFileSync(file, bytes); size = bytes.length;
      } catch (e) { warnings.push(`이미지 ${objectPath} 을(를) 가져오지 못했습니다: ${e.message}`); continue; }
      cmds.push(`npx wrangler r2 object put ${R2_BUCKET}/${key} --file "${file}" --content-type ${mimeFor(objectPath)} --remote`);
    }
    manifest.push({ key, file: download || fromDir ? file : null, contentType: mimeFor(objectPath), size });
  }
  fs.writeFileSync(path.join(outDir, 'portal.r2.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(outDir, 'portal.r2.cmds.txt'), cmds.join('\n') + (cmds.length ? '\n' : ''));

  const counts = Object.keys(TABLES).map((n) => `${n} ${data[n].length}`).join(', ');
  console.log(counts);
  console.log(`공개 이미지 ${manifest.length}개`);
  warnings.forEach((w) => console.warn('경고:', w));
  console.log(`→ ${path.join(outDir, 'portal.sql')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch((e) => { console.error(e); process.exit(1); });
