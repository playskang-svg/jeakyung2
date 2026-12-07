// 증명서 발급: 내 정보는 프로필에서, 문서번호는 연도별 일련번호, 설정은 관리자만. 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv } from './d1shim.mjs';
import { getRpc } from '../lib/rpc.js';
import '../routes/certificates.js';
import { register } from '../routes/certificates.js';

register();
const root = new URL('../../d1/migrations/', import.meta.url);
const env = createEnv(['0001_core.sql', '0010_identity.sql', '0100_boards.sql', '0300_portal.sql', '0510_board_post_exclude_recent.sql', '0511_board_exclude_recent_default.sql', '0512_certificates.sql'].map((f) => new URL(f, root)));
const exec = (sql, ...a) => env.sqlite.prepare(sql).run(...a);

const ids = { admin: 'c0000000-0000-4000-8000-000000000001', emp: 'c0000000-0000-4000-8000-000000000002', nohire: 'c0000000-0000-4000-8000-000000000003' };
const roleOf = { admin: 'admin', emp: 'employee', nohire: 'employee' };
for (const [name, id] of Object.entries(ids)) {
  exec('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)', id, `${name}@x.kr`, 'x');
  exec('INSERT INTO profiles (id,name,full_name,email,membership_status,employee_number,hire_date) VALUES (?,?,?,?,?,?,?)',
    id, name, `홍${name}`, `${name}@x.kr`, 'approved', name === 'nohire' ? null : `2026${name.length}`, name === 'nohire' ? null : '2020-03-02');
  exec('INSERT INTO user_role_assignments (user_id,role_code) VALUES (?,?)', id, roleOf[name]);
}
const ctxOf = (who) => ({ env, params: {}, query: {}, _user: { id: ids[who] }, user: async () => ({ id: ids[who] }), request: new Request('http://x/', { method: 'POST' }), body: async () => ({}) });
const call = (who, name, params = {}) => getRpc(name)(ctxOf(who), params);

test('재직증명서: 프로필 값·회사 기본값·문서번호·관리자 설정', async () => {
  const ctx = await call('emp', 'get_my_certificate_context');
  assert.equal(ctx.profile.full_name, '홍emp');
  assert.equal(ctx.profile.hire_date, '2020-03-02');
  assert.deepEqual(ctx.companies.map((c) => c.company_name), ['유한회사 재경로지스', '유한회사 재경물류']);
  assert.equal(ctx.can_manage, false);
  assert.equal(ctx.companies[1].seal, null);

  const a = await call('emp', 'issue_certificate', { p_type: 'employment', p_company_id: 'mulryu', p_purpose: '금융기관 제출', p_submit_to: '은행' });
  const b = await call('emp', 'issue_certificate', { p_type: 'employment', p_purpose: '', p_submit_to: '' });
  assert.match(a.doc_no, /^JK-\d{4}-0001$/);
  assert.match(b.doc_no, /^JK-\d{4}-0002$/);
  assert.equal((await call('emp', 'get_my_certificate_context')).issues.length, 2);
  await assert.rejects(call('nohire', 'issue_certificate', { p_type: 'employment' }), /입사일/);
  await assert.rejects(call('emp', 'issue_certificate', { p_type: 'career' }), /지원하지 않는/);
  await assert.rejects(call('emp', 'issue_certificate', { p_type: 'employment', p_company_id: 'nope' }), /회사/);
  assert.equal(b.company_id, 'logis');

  await assert.rejects(call('emp', 'save_certificate_company', { p_company: { id: 'logis', company_name: 'x' } }), /권한/);
  const seal = 'data:image/png;base64,iVBORw0KGgo=';
  const saved = await call('admin', 'save_certificate_company', { p_company: { id: 'mulryu', business_no: '123-45-67890' }, p_seal: seal });
  assert.equal(saved[1].business_no, '123-45-67890');
  assert.equal(saved[1].company_name, '유한회사 재경물류');
  assert.equal(saved[1].seal, seal);
  assert.equal(saved[0].seal, null);
  assert.equal((await call('emp', 'get_my_certificate_context')).companies[1].seal, seal);
  await assert.rejects(call('admin', 'save_certificate_company', { p_company: { id: 'mulryu' }, p_seal: 'data:text/html;base64,AAAA' }), /직인/);
  const kept = await call('admin', 'save_certificate_company', { p_company: { id: 'mulryu', company_phone: '02-1' } });
  assert.equal(kept[1].seal, seal);
  assert.equal((await call('admin', 'get_certificate_issue_log')).length, 2);
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM quick_links WHERE url='/certificates'").get().n, 1);
});
