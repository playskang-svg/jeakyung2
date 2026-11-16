#!/usr/bin/env node
// identity 이관: Supabase(auth.users 이메일 + profiles + 조직 + 역할 + 배정 + 사진) → D1 upsert SQL + R2 업로드 목록.
//
//   라이브:  SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/migrate/identity.mjs [--download-photos] [--out DIR]
//   샘플:    node scripts/migrate/identity.mjs --from-dir scripts/migrate/sample/identity [--out DIR]
//
// 출력(기본 .wrangler/migrate-out):
//   identity.sql           D1 에 넣을 SQL.  npx wrangler d1 execute DB --remote --file .wrangler/migrate-out/identity.sql
//   identity.r2.json       R2 업로드 목록 [{key, file, contentType, size}]
//   identity.r2.cmds.txt   wrangler r2 object put 명령 목록(--download-photos 로 파일을 받아 둔 경우)
//
// 멱등: INSERT … ON CONFLICT DO UPDATE 만 쓴다. INSERT OR REPLACE 는 삭제 후 삽입이라 users 를 갈아 끼우면
//   profiles/sessions 가 ON DELETE CASCADE 로 같이 지워지므로 쓰지 않는다(PORTING.md 와 다른 점).
// 비밀번호: 옮기지 않는다. users.password_hash='' → 첫 로그인에 Worker 가 원본 Supabase 로 확인하고 PBKDF2 로 저장한다.
//   재실행해도 이미 이관된(비어있지 않은) 해시는 덮어쓰지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PHOTO_BUCKET = 'groupware-profile-photos';
const R2_PREFIX = 'profile-photos/';
const R2_BUCKET = 'jeakyung2-files';
const PAGE = 1000;

// ---- 변환 ----
export const toIso = (v) => {
  if (v == null || v === '') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const bool = (v) => (v ? 1 : 0);
const json = (v) => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v));
const dateOnly = (v) => (v == null || v === '' ? null : String(v).slice(0, 10));

export function sqlValue(v) {
  if (v == null) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

function upsert(table, rows, cols, keys, { keepIfSet = [] } = {}) {
  if (!rows.length) return '';
  const upd = cols.filter((c) => !keys.includes(c)).map((c) => (keepIfSet.includes(c)
    ? `${c}=CASE WHEN ${table}.${c} IS NULL OR ${table}.${c}='' THEN excluded.${c} ELSE ${table}.${c} END`
    : `${c}=excluded.${c}`));
  const conflict = upd.length ? `DO UPDATE SET ${upd.join(', ')}` : 'DO NOTHING';
  return rows.map((r) => `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map((c) => sqlValue(r[c])).join(',')}) ON CONFLICT(${keys.join(',')}) ${conflict};`).join('\n') + '\n';
}

// 부모 부서가 먼저 오도록 정렬(self FK). 순환/누락 부모는 뒤에 둔다.
function sortParentsFirst(rows) {
  const ids = new Set(rows.map((r) => r.id));
  const done = new Set();
  const out = [];
  let pending = [...rows];
  while (pending.length) {
    const next = pending.filter((r) => !r.parent_id || !ids.has(r.parent_id) || done.has(r.parent_id));
    if (!next.length) { out.push(...pending); break; }
    next.forEach((r) => { done.add(r.id); out.push(r); });
    pending = pending.filter((r) => !done.has(r.id));
  }
  return out;
}

// data: { authUsers, departments, positions, job_titles, roles, profiles, user_role_assignments, user_active_roles,
//         profile_photo_files, login_events, audit_logs }  (Supabase REST 행 그대로)
export function buildIdentitySql(data) {
  const warnings = [];
  const authUsers = (data.authUsers ?? []).filter((u) => u?.id && u.email);
  const userIds = new Set(authUsers.map((u) => u.id));
  const profiles = (data.profiles ?? []).filter((p) => {
    if (userIds.has(p.id)) return true;
    warnings.push(`profile ${p.id} 에 대응하는 auth.users 가 없어 건너뜁니다.`);
    return false;
  });
  const profileIds = new Set(profiles.map((p) => p.id));
  const out = ['PRAGMA defer_foreign_keys = on;\n'];

  out.push(upsert('users', authUsers.map((u) => ({
    id: u.id, email: String(u.email).trim().toLowerCase(), password_hash: '',
    created_at: toIso(u.created_at) ?? new Date().toISOString(), updated_at: toIso(u.updated_at ?? u.created_at) ?? new Date().toISOString(),
    last_sign_in_at: toIso(u.last_sign_in_at),
  })), ['id', 'email', 'password_hash', 'created_at', 'updated_at', 'last_sign_in_at'], ['id'], { keepIfSet: ['password_hash'] }));

  // 기본 시드('unconfirmed')의 id 가 원본과 다르면 code UNIQUE 가 부딪힌다 — 같은 code 의 다른 id 행을 먼저 치운다(새 DB 가정).
  const orgTables = [['departments', data.departments], ['positions', data.positions], ['job_titles', data.job_titles]];
  for (const [table, rows] of orgTables) {
    if (!rows?.length) continue;
    out.push(`DELETE FROM ${table} WHERE code IN (${rows.map((r) => sqlValue(r.code)).join(',')}) AND id NOT IN (${rows.map((r) => sqlValue(r.id)).join(',')});\n`);
  }
  out.push(upsert('departments', sortParentsFirst((data.departments ?? []).map((d) => ({
    id: d.id, code: d.code, name: d.name, parent_id: d.parent_id ?? null, head_user_id: d.head_user_id ?? null, sort_order: d.sort_order ?? 0,
    is_active: bool(d.is_active ?? true), archived_at: toIso(d.archived_at), created_at: toIso(d.created_at) ?? new Date().toISOString(),
    updated_at: toIso(d.updated_at) ?? new Date().toISOString(),
  }))), ['id', 'code', 'name', 'parent_id', 'head_user_id', 'sort_order', 'is_active', 'archived_at', 'created_at', 'updated_at'], ['id']));
  for (const table of ['positions', 'job_titles']) {
    out.push(upsert(table, (data[table] ?? []).map((r) => ({
      id: r.id, code: r.code, name: r.name, sort_order: r.sort_order ?? 0, is_active: bool(r.is_active ?? true),
      created_at: toIso(r.created_at) ?? new Date().toISOString(), updated_at: toIso(r.updated_at) ?? new Date().toISOString(),
    })), ['id', 'code', 'name', 'sort_order', 'is_active', 'created_at', 'updated_at'], ['id']));
  }
  out.push(upsert('roles', (data.roles ?? []).map((r) => ({ code: r.code, name: r.name, sort_order: r.sort_order })), ['code', 'name', 'sort_order'], ['code']));

  const profileCols = ['id', 'name', 'full_name', 'preferred_name', 'email', 'company_email', 'phone', 'mobile_phone', 'office_phone', 'extension_number',
    'membership_status', 'employment_status', 'department_id', 'position_id', 'job_title_id', 'requested_department_id', 'requested_position_id',
    'requested_job_title_id', 'employee_number', 'hire_date', 'work_location', 'introduction', 'profile_photo_path', 'preferred_start_role',
    'requested_hire_date', 'requested_employee_number', 'organization_request_note', 'signup_photo_token_hash', 'signup_photo_token_expires_at',
    'rejection_reason', 'approved_at', 'approved_by', 'locked_at', 'resigned_at', 'last_seen_at', 'created_at', 'updated_at'];
  out.push(upsert('profiles', profiles.map((p) => ({
    ...p,
    full_name: p.full_name || p.name, hire_date: dateOnly(p.hire_date), requested_hire_date: dateOnly(p.requested_hire_date),
    employment_status: p.employment_status || 'active', company_email: p.company_email ?? p.email, mobile_phone: p.mobile_phone ?? p.phone,
    signup_photo_token_expires_at: toIso(p.signup_photo_token_expires_at), approved_at: toIso(p.approved_at), locked_at: toIso(p.locked_at),
    resigned_at: toIso(p.resigned_at), last_seen_at: toIso(p.last_seen_at), created_at: toIso(p.created_at) ?? new Date().toISOString(),
    updated_at: toIso(p.updated_at) ?? new Date().toISOString(),
  })), profileCols, ['id']));

  const roleRows = (data.user_role_assignments ?? []).filter((r) => profileIds.has(r.user_id));
  out.push(upsert('user_role_assignments', roleRows.map((r) => ({
    user_id: r.user_id, role_code: r.role_code, assigned_by: r.assigned_by ?? null, assigned_at: toIso(r.assigned_at) ?? new Date().toISOString(),
    is_active: bool(r.is_active ?? true), revoked_at: toIso(r.revoked_at), updated_at: toIso(r.updated_at),
  })), ['user_id', 'role_code', 'assigned_by', 'assigned_at', 'is_active', 'revoked_at', 'updated_at'], ['user_id', 'role_code']));

  out.push(upsert('user_active_roles', (data.user_active_roles ?? []).filter((r) => profileIds.has(r.user_id)).map((r) => ({
    user_id: r.user_id, active_role_code: r.active_role_code, updated_at: toIso(r.updated_at) ?? new Date().toISOString(),
  })), ['user_id', 'active_role_code', 'updated_at'], ['user_id']));

  const photos = (data.profile_photo_files ?? []).filter((r) => profileIds.has(r.profile_id));
  out.push(upsert('profile_photo_files', photos.map((r) => ({
    id: r.id, profile_id: r.profile_id, storage_path: r.storage_path, mime_type: r.mime_type, file_size: Number(r.file_size),
    uploaded_by: r.uploaded_by && profileIds.has(r.uploaded_by) ? r.uploaded_by : null, lifecycle_status: r.lifecycle_status || 'active',
    created_at: toIso(r.created_at) ?? new Date().toISOString(), replaced_at: toIso(r.replaced_at),
  })), ['id', 'profile_id', 'storage_path', 'mime_type', 'file_size', 'uploaded_by', 'lifecycle_status', 'created_at', 'replaced_at'], ['id']));

  out.push(upsert('login_events', (data.login_events ?? []).filter((r) => profileIds.has(r.profile_id)).map((r) => ({
    id: r.id, profile_id: r.profile_id, signed_in_at: toIso(r.signed_in_at), last_seen_at: toIso(r.last_seen_at), user_agent: r.user_agent ?? null,
  })), ['id', 'profile_id', 'signed_in_at', 'last_seen_at', 'user_agent'], ['id']));

  out.push(upsert('audit_logs', (data.audit_logs ?? []).map((r) => ({
    id: r.id, actor_user_id: r.actor_user_id ?? null, action: r.action, target_type: r.target_type, target_id: r.target_id ?? null,
    before_data: json(r.before_data), after_data: json(r.after_data), metadata: json(r.metadata) ?? '{}', created_at: toIso(r.created_at) ?? new Date().toISOString(),
  })), ['id', 'actor_user_id', 'action', 'target_type', 'target_id', 'before_data', 'after_data', 'metadata', 'created_at'], ['id']));

  const r2 = photos.filter((r) => (r.lifecycle_status || 'active') === 'active').map((r) => ({
    key: R2_PREFIX + r.storage_path, storagePath: r.storage_path, contentType: r.mime_type, size: Number(r.file_size),
  }));
  return { sql: out.join(''), r2, warnings };
}

// ---- 입력 ----
const TABLES = {
  departments: 'id', positions: 'id', job_titles: 'id', roles: 'code', profiles: 'id', user_role_assignments: 'user_id',
  user_active_roles: 'user_id', profile_photo_files: 'id', login_events: 'id', audit_logs: 'id',
};

function fileSource(dir) {
  const read = (name) => {
    const file = path.join(dir, `${name}.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  };
  return { authUsers: async () => read('auth_users'), table: async (name) => read(name), photo: async (p) => fs.readFileSync(path.join(dir, 'photos', p)) };
}

function liveSource(url, key) {
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const get = async (u) => {
    const res = await fetch(u, { headers });
    if (!res.ok) throw new Error(`${res.status} ${u.split('?')[0]}: ${(await res.text()).slice(0, 200)}`);
    return res;
  };
  return {
    async authUsers() {
      const all = [];
      for (let page = 1; ; page++) {
        const body = await (await get(`${url}/auth/v1/admin/users?page=${page}&per_page=${PAGE}`)).json();
        all.push(...(body.users ?? []));
        if ((body.users ?? []).length < PAGE) return all;
      }
    },
    async table(name) {
      const all = [];
      for (let offset = 0; ; offset += PAGE) {
        const rows = await (await get(`${url}/rest/v1/${name}?select=*&order=${TABLES[name]}&limit=${PAGE}&offset=${offset}`)).json();
        all.push(...rows);
        if (rows.length < PAGE) return all;
      }
    },
    async photo(p) { return Buffer.from(await (await get(`${url}/storage/v1/object/${PHOTO_BUCKET}/${p.split('/').map(encodeURIComponent).join('/')}`)).arrayBuffer()); },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const outDir = opt('out') || '.wrangler/migrate-out';
  const fromDir = opt('from-dir');
  const download = args.includes('--download-photos');
  if (!fromDir && !(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)) {
    console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 환경변수를 설정하거나 --from-dir 로 샘플 JSON 폴더를 지정하세요.');
    process.exit(1);
  }
  const source = fromDir ? fileSource(fromDir) : liveSource(process.env.SUPABASE_URL.replace(/\/$/, ''), process.env.SUPABASE_SERVICE_ROLE_KEY);
  const data = { authUsers: await source.authUsers() };
  for (const name of Object.keys(TABLES)) data[name] = await source.table(name);

  const { sql, r2, warnings } = buildIdentitySql(data);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'identity.sql'), sql);

  const manifest = [];
  const cmds = [];
  for (const item of r2) {
    const file = path.join(outDir, 'r2', item.key);
    if (download || fromDir) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try { fs.writeFileSync(file, await source.photo(item.storagePath)); } catch (e) { warnings.push(`사진 ${item.storagePath} 을(를) 가져오지 못했습니다: ${e.message}`); continue; }
      cmds.push(`npx wrangler r2 object put ${R2_BUCKET}/${item.key} --file "${file}" --content-type ${item.contentType} --remote`);
    }
    manifest.push({ key: item.key, file: download || fromDir ? file : null, contentType: item.contentType, size: item.size });
  }
  fs.writeFileSync(path.join(outDir, 'identity.r2.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(outDir, 'identity.r2.cmds.txt'), cmds.join('\n') + (cmds.length ? '\n' : ''));

  console.log(`users ${data.authUsers.length}, profiles ${data.profiles.length}, departments ${data.departments.length}, role assignments ${data.user_role_assignments.length}, photos ${manifest.length}`);
  warnings.forEach((w) => console.warn('경고:', w));
  console.log(`→ ${path.join(outDir, 'identity.sql')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch((e) => { console.error(e); process.exit(1); });
