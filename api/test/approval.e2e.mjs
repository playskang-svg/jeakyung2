// workerd(실제 D1/R2 로컬 에뮬레이터) 위에서 결재 흐름을 한 바퀴 돈다. node --test 대상이 아니다(파일명에 .test 없음).
//   1) node api/test/approval.e2e.mjs seed > seed.sql   2) wrangler d1 execute DB --local --persist-to <dir> --file seed.sql
//   3) wrangler dev --local --persist-to <dir> --port 8799   4) node api/test/approval.e2e.mjs run http://127.0.0.1:8799
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const U = { drafter: 'e2e00000-0000-4000-8000-000000000001', b: 'e2e00000-0000-4000-8000-000000000002', c: 'e2e00000-0000-4000-8000-000000000003' };
const token = (k) => `e2e-token-${k}`;
const [mode, base] = process.argv.slice(2);

if (mode === 'seed') {
  const sql = [];
  for (const [k, id] of Object.entries(U)) {
    sql.push(`INSERT OR IGNORE INTO users (id,email,password_hash) VALUES ('${id}','${k}@e2e.test','x');`);
    sql.push(`INSERT OR IGNORE INTO profiles (id,name,full_name,email,membership_status) VALUES ('${id}','${k}','${k}','${k}@e2e.test','approved');`);
    sql.push(`INSERT OR IGNORE INTO user_role_assignments (user_id,role_code) VALUES ('${id}','${k === 'b' ? 'admin' : 'employee'}');`);
    sql.push(`INSERT OR REPLACE INTO sessions (token_hash,user_id,expires_at) VALUES ('${createHash('sha256').update(token(k)).digest('hex')}','${id}','2999-01-01T00:00:00Z');`);
  }
  console.log(sql.join('\n'));
} else if (mode === 'run') {
  const call = async (who, method, path, { body, headers = {}, raw } = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token(who)}`, ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const ct = res.headers.get('content-type') || '';
    return ct.includes('json') ? { status: res.status, ...(await res.json()) } : { status: res.status, res };
  };
  const rpc = (who, name, p = {}) => call(who, 'POST', `/api/gw/rpc/${name}`, { body: p });
  const ok = (r) => { assert.equal(r.error, undefined, JSON.stringify(r.error)); return r.data; };
  const line = (...ids) => ({ step_kind: 'approval', line_mode: 'sequential', assignee_user_ids: ids });

  const cat = ok(await rpc('drafter', 'get_approval_authoring_catalog'));
  const tpl = cat.templates.find((t) => t.code === 'TPL_DRAFT');
  const id = ok(await rpc('drafter', 'save_approval_draft', { p_document_id: null, p_template_id: tpl.id, p_title: 'e2e', p_body_json: {}, p_form_data: {}, p_line_schema_override: [line(U.b, U.c)] }));
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const attId = ok(await call('drafter', 'PUT', `/api/gw/approval/documents/${id}/attachments?name=${encodeURIComponent('한글 파일.png')}`, { raw: png, headers: { 'Content-Type': 'image/png' } }));
  ok(await rpc('drafter', 'submit_approval_document_v2', { p_document_id: id }));
  let d = ok(await call('drafter', 'GET', `/api/gw/approval/documents/${id}`));
  assert.match(d.document_number, /^DFT-\d{4}-\d{6}$/);
  assert.equal(d.attachments[0].id, attId);
  const dl = await call('drafter', 'GET', d.attachments[0].download_url);
  assert.equal(dl.status, 200);
  assert.equal((await dl.res.arrayBuffer()).byteLength, png.length);
  const cred = ok(await call('b', 'PUT', '/api/gw/approval/credentials?type=stamp&label=e2e&is_default=1', { raw: png, headers: { 'Content-Type': 'image/png' } }));
  const bAsg = d.lines[0].assignees.find((a) => a.assigned_user_id === U.b);
  const cAsg = d.lines[0].assignees.find((a) => a.assigned_user_id === U.c);
  // 같은 결재 동시 2건: 정확히 하나만 성공
  const race = await Promise.all([1, 2].map(() => rpc('b', 'process_signed_approval_action_v2', { p_document_id: id, p_assignee_id: bAsg.id, p_action: 'approve', p_opinion: '', p_credential_id: cred })));
  assert.equal(race.filter((r) => r.data).length, 1, JSON.stringify(race));
  assert.equal(race.find((r) => r.error).error.message, 'approval_action_state_conflict');
  ok(await rpc('c', 'process_approval_action_v2', { p_document_id: id, p_assignee_id: cAsg.id, p_action: 'approve' }));
  d = ok(await call('drafter', 'GET', `/api/gw/approval/documents/${id}`));
  assert.equal(d.status, 'approved');
  assert.equal(d.actions.filter((a) => a.action_type === 'approve').length, 2);
  // 번호 동시 발급
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(ok(await rpc('drafter', 'save_approval_draft', { p_document_id: null, p_template_id: tpl.id, p_title: `n${i}`, p_body_json: {}, p_form_data: {}, p_line_schema_override: [line(U.b)] })));
  const subs = await Promise.all(ids.map((x) => rpc('drafter', 'submit_approval_document_v2', { p_document_id: x })));
  subs.forEach((r) => ok(r));
  const nums = await Promise.all(ids.map(async (x) => ok(await call('drafter', 'GET', `/api/gw/approval/documents/${x}`)).document_number));
  assert.equal(new Set(nums).size, 5, nums.join(','));
  console.log('E2E OK', d.document_number, nums.join(' '));
}
