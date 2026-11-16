// Supabase → D1 이관: chat_messages, login_events (접속 이력). PORTING.md "데이터 이관" 규약.
//   실제:   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/migrate/chat.mjs
//   샘플:   node scripts/migrate/chat.mjs --input sample.json   (키: chat_messages, login_events, profiles[선택: 존재하는 회원 id])
//   출력:   .wrangler/migrate-out/chat.sql  → wrangler d1 execute DB --file .wrangler/migrate-out/chat.sql [--local --persist-to ...]
// INSERT OR REPLACE 라 여러 번 돌려도 결과가 같다(멱등). users/profiles 이관(identity)을 먼저 끝낸 뒤 실행한다.
// 회원 목록(profiles)을 알 수 있으면(실제 실행 또는 --input 의 profiles) 없는 회원의 행은 건너뛴다(FK 위반 방지).
// 비밀: 키는 환경변수로만 받고 파일/로그에 쓰지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const iso = (v) => { if (v === null || v === undefined || v === '') return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
const bool = (v) => (v === true || v === 't' || v === 1 || v === 'true' ? 1 : 0);

// 순수 변환: { chat_messages, login_events, profiles? } → { sql, stats }
export function buildSql(data) {
  const known = Array.isArray(data.profiles) ? new Set(data.profiles.map((p) => (typeof p === 'string' ? p : p.id))) : null;
  const stats = { chat_messages: 0, login_events: 0, skipped: 0 };
  const out = ['-- chat 이관 (자동 생성)', 'PRAGMA defer_foreign_keys = on;'];

  for (const m of data.chat_messages || []) {
    const content = m.content == null ? '' : String(m.content);
    const ok = m.id && m.sender_id && m.receiver_id && content.length >= 1 && (!known || (known.has(m.sender_id) && known.has(m.receiver_id)));
    if (!ok) { stats.skipped++; continue; }
    out.push(`INSERT OR REPLACE INTO chat_messages (id,sender_id,receiver_id,content,is_read,created_at) VALUES (${q(m.id)},${q(m.sender_id)},${q(m.receiver_id)},${q(content)},${bool(m.is_read)},${q(iso(m.created_at) ?? new Date(0).toISOString())});`);
    stats.chat_messages++;
  }
  for (const e of data.login_events || []) {
    if (!e.id || !e.profile_id || (known && !known.has(e.profile_id))) { stats.skipped++; continue; }
    const signed = iso(e.signed_in_at) ?? new Date(0).toISOString();
    out.push(`INSERT OR REPLACE INTO login_events (id,profile_id,signed_in_at,last_seen_at,user_agent) VALUES (${q(e.id)},${q(e.profile_id)},${q(signed)},${q(iso(e.last_seen_at) ?? signed)},${q(e.user_agent)});`);
    stats.login_events++;
  }
  return { sql: out.join('\n') + '\n', stats };
}

async function fetchAll(base, key, table, select = '*', order = 'id') {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${base}/rest/v1/${table}?select=${select}&order=${order}.asc&limit=1000&offset=${from}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!res.ok) throw new Error(`${table} 읽기 실패: HTTP ${res.status}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

async function main() {
  const argIdx = process.argv.indexOf('--input');
  let data;
  if (argIdx > 0) {
    data = JSON.parse(fs.readFileSync(process.argv[argIdx + 1], 'utf8'));
  } else {
    const base = process.env.SUPABASE_URL?.replace(/\/$/, '');
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!base || !key) { console.error('SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 환경변수를 터미널에 설정하세요(--input 으로 샘플 JSON 도 가능).'); process.exit(1); }
    data = {
      profiles: await fetchAll(base, key, 'profiles', 'id'),
      chat_messages: await fetchAll(base, key, 'chat_messages'),
      login_events: await fetchAll(base, key, 'login_events'),
    };
  }
  const { sql, stats } = buildSql(data);
  const outFile = path.resolve('.wrangler/migrate-out/chat.sql');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, sql);
  console.log(`${outFile}\nchat_messages ${stats.chat_messages}건, login_events ${stats.login_events}건, 건너뜀 ${stats.skipped}건`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
