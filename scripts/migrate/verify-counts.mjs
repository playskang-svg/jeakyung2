// Supabase 의 모든 public 테이블 행 수와 원격 D1 의 같은 이름 테이블 행 수를 나란히 비교한다. 읽기 전용.
// 사용: SUPABASE_SERVICE_ROLE_KEY 를 설정한 PowerShell 에서  node scripts/migrate/verify-counts.mjs
import { execSync } from 'node:child_process';

const url = (process.env.SUPABASE_URL || 'https://vzswlvumcdxnryrfwkkl.supabase.co').replace(/\/$/, '');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.');
const headers = { apikey: key, Authorization: `Bearer ${key}` };

const spec = await (await fetch(`${url}/rest/v1/`, { headers })).json();
const tables = Object.keys(spec.definitions || spec.components?.schemas || {}).sort();

// Windows cmd 는 공백에서 인수를 끊으므로 SQL 전체를 큰따옴표로 감싼다(SQL 안의 큰따옴표는 \" 로).
const d1 = (sql) => JSON.parse(execSync(`npx wrangler d1 execute DB --remote --json --command "${sql.replace(/"/g, '\\"')}"`, { encoding: 'utf8', maxBuffer: 1 << 26 }))[0].results;
const d1Tables = new Set(d1("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name));

const rows = [];
for (const t of tables) {
  const res = await fetch(`${url}/rest/v1/${t}?select=*&limit=1`, { headers: { ...headers, Prefer: 'count=exact', Range: '0-0' } });
  const src = Number((res.headers.get('content-range') || '').split('/')[1]);
  const dst = d1Tables.has(t) ? d1(`SELECT count(*) n FROM "${t}"`)[0].n : null;
  const status = dst === null ? '없음(D1 에 같은 이름 테이블 없음)' : src === dst ? 'OK' : src > dst ? '부족' : '다름';
  rows.push({ table: t, supabase: Number.isFinite(src) ? src : '?', d1: dst ?? '-', status });
}
console.table(rows);
const bad = rows.filter((r) => r.status !== 'OK' && r.supabase !== 0);
console.log(bad.length ? `확인 필요 ${bad.length}개: ${bad.map((r) => r.table).join(', ')}` : '행이 있는 모든 테이블이 일치합니다.');
