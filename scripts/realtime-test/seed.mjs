// 로컬 검증용 시드(가짜 사용자/세션 토큰). 사용법은 verify.mjs 머리말 참고.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
const h = (t) => createHash('sha256').update(t).digest('hex');
const tok = { alice: 'tok_alice_AAAA', bob: 'tok_bob_BBBB', pending: 'tok_pending_CCCC', expired: 'tok_expired_DDDD', admin: 'tok_admin_EEEE' };
const exp = new Date(Date.now() + 864e5).toISOString(), old = new Date(Date.now() - 864e5).toISOString();
const users = [['ua','alice@x.kr','알리스','approved','employee',tok.alice,exp],['ub','bob@x.kr','밥','approved','employee',tok.bob,exp],
  ['up','pending@x.kr','대기','pending',null,tok.pending,exp],['ue','exp@x.kr','만료','approved','employee',tok.expired,old],['uadm','admin@x.kr','관리자','approved','admin',tok.admin,exp]];
let sql = '';
for (const [id,email,name,st,role,t,e] of users) {
  sql += `INSERT OR REPLACE INTO users (id,email,password_hash) VALUES ('${id}','${email}','x');\n`;
  sql += `INSERT OR REPLACE INTO profiles (id,name,email,membership_status,department_id) VALUES ('${id}','${name}','${email}','${st}','00000000-0000-4000-8000-000000000001');\n`;
  if (role) sql += `INSERT OR REPLACE INTO user_role_assignments (user_id,role_code) VALUES ('${id}','${role}');\n`;
  sql += `INSERT OR REPLACE INTO sessions (token_hash,user_id,expires_at) VALUES ('${h(t)}','${id}','${e}');\n`;
}
fs.writeFileSync(new URL('./seed.sql', import.meta.url), sql);
fs.writeFileSync(new URL('./tokens.json', import.meta.url), JSON.stringify(tok));
