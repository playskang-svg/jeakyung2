#!/usr/bin/env node
// identity 종단 검증: 가입 → 승인 → 로그인 → /me, 지연 이관 로그인, 권한 거부, 마지막 관리자 보호, 사진, 무차별 대입 제한, 재설정 링크.
// 사전 준비(저장소 루트):
//   rm -rf .wrangler/state-identity
//   npx wrangler d1 execute DB --local --persist-to .wrangler/state-identity --file d1/migrations/0001_core.sql
//   npx wrangler d1 execute DB --local --persist-to .wrangler/state-identity --file d1/migrations/0010_identity.sql
//   node scripts/migrate/identity.mjs --from-dir scripts/migrate/sample/identity --out .wrangler/migrate-out-identity
//   npx wrangler d1 execute DB --local --persist-to .wrangler/state-identity --file .wrangler/migrate-out-identity/identity.sql
//   npx wrangler dev --persist-to .wrangler/state-identity --port 8793 --var LEGACY_SUPABASE_URL:http://127.0.0.1:8792 --var LEGACY_SUPABASE_ANON_KEY:anon
// 실행: node scripts/test/identity-e2e.mjs   (BASE=http://127.0.0.1:8793)
import assert from 'node:assert/strict';
import http from 'node:http';

const BASE = process.env.BASE || 'http://127.0.0.1:8793';
const LEGACY_PORT = 8792;
const ADMIN = { email: 'admin@example.com', password: 'Legacy#Admin1' };
const KIM = { email: 'emp.kim@example.com', password: 'Legacy#Pass1' };
const NEW = { email: 'new.hire@example.com', password: 'Str0ng#Pass' };
const D_OPS = 'aaaaaaaa-0000-4000-8000-000000000002';
const J_LEAD = 'cccccccc-0000-4000-8000-000000000001';
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let legacyCalls = 0;
const legacy = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    legacyCalls++;
    const { email, password } = JSON.parse(body || '{}');
    const ok = [ADMIN, KIM].some((u) => u.email === email && u.password === password);
    res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(ok ? '{"access_token":"x"}' : '{"error":"invalid_grant"}');
  });
}).listen(LEGACY_PORT);

async function call(path, { method = 'POST', body, token, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}/api/gw${path}`, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const type = res.headers.get('content-type') || '';
  const json = type.includes('json') ? await res.json() : null;
  return { status: res.status, json, data: json?.data, error: json?.error, res };
}
const rpc = (name, params, token) => call(`/rpc/${name}`, { body: params ?? {}, token });
const signin = async ({ email, password }) => {
  const r = await call('/auth/signin', { body: { email, password } });
  return { ...r, token: r.data?.session?.access_token };
};
let passed = 0;
const ok = (name) => { passed++; console.log(`  ok  ${name}`); };

try {
  // --- 공개
  const opts = await rpc('get_signup_options');
  assert.equal(opts.status, 200);
  assert.ok(opts.data.departments.length >= 2 && opts.data.job_titles.length >= 1); ok('get_signup_options');

  // --- 가입
  const weak = await call('/auth/signup', { body: { email: NEW.email, password: 'password', options: { data: {} } } });
  assert.equal(weak.error?.code, 'weak_password'); ok('weak_password');
  const su = await call('/auth/signup', { body: { email: NEW.email, password: NEW.password, options: { data: {
    name: '신입', phone: '010-9999-0000', requested_department_id: D_OPS, requested_job_title_id: J_LEAD,
    requested_hire_date: '2026-12-01', requested_employee_number: 'E-777', organization_request_note: '메모', profile_photo_upload_token: 'tok-abc',
  } } } });
  assert.equal(su.status, 200); assert.ok(su.data.user.id); assert.equal(su.data.session, null); ok('signup');
  const newId = su.data.user.id;
  assert.equal((await call('/auth/signup', { body: { email: NEW.email.toUpperCase(), password: NEW.password } })).error?.code, 'user_already_exists'); ok('duplicate signup');

  // --- 가입 사진(가입 토큰)
  const form = new FormData();
  form.set('user_id', newId); form.set('signup_token', 'tok-abc'); form.set('file', new File([PNG_1X1], 'p.png', { type: 'image/png' }));
  const sp = await call('/fn/profile-photo-upload', { form });
  assert.equal(sp.status, 200, JSON.stringify(sp.json)); assert.match(sp.data.storage_path, new RegExp(`^${newId}/.+\\.png$`)); ok('signup photo upload');
  const badForm = new FormData();
  badForm.set('user_id', newId); badForm.set('signup_token', 'wrong'); badForm.set('file', new File([PNG_1X1], 'p.png', { type: 'image/png' }));
  assert.equal((await call('/fn/profile-photo-upload', { form: badForm })).status, 403); ok('signup photo bad token');

  // --- 대기 상태로 로그인, 권한 거부
  const pend = await signin(NEW);
  assert.ok(pend.token);
  const ctxPending = (await rpc('get_my_effective_access_context', {}, pend.token)).data;
  assert.equal(ctxPending.profile.membership_status, 'pending'); assert.equal(ctxPending.active_role, null);
  assert.equal(ctxPending.profile.requested_department_id, undefined); // 응답 키 형태는 원본과 동일
  assert.equal((await rpc('approve_membership', { p_user_id: newId, p_department_id: D_OPS, p_job_title_id: J_LEAD, p_role_code: 'employee' }, pend.token)).error?.message, 'membership_admin_required');
  assert.equal((await rpc('get_organization_directory', {}, pend.token)).status, 403);
  assert.equal((await rpc('get_my_effective_access_context', {})).data, null); ok('pending cannot act; anonymous context null');

  // --- 지연 이관 로그인(원본 Supabase 확인 → 새 해시 저장 → 다음엔 원본 호출 없음)
  const a1 = await signin(ADMIN);
  assert.ok(a1.token); assert.equal(legacyCalls, 1);
  const a2 = await signin(ADMIN);
  assert.ok(a2.token); assert.equal(legacyCalls, 1); ok('lazy migration login');
  assert.equal((await signin({ email: ADMIN.email, password: 'wrong' })).error?.code, 'invalid_credentials'); ok('invalid_credentials');
  const adminCtx = (await rpc('get_my_effective_access_context', {}, a1.token)).data;
  assert.equal(adminCtx.active_role, 'super_admin'); assert.deepEqual(adminCtx.roles.map((r) => r.code), ['super_admin', 'employee']);

  // --- 승인
  const pendingList = (await rpc('list_pending_memberships', {}, a1.token)).data;
  assert.ok(pendingList.some((p) => p.id === newId && p.requested_department.id === D_OPS && p.requested_employee_number === 'E-777')); ok('list_pending_memberships');
  assert.equal((await rpc('approve_membership', { p_user_id: newId, p_department_id: D_OPS, p_position_id: null, p_job_title_id: J_LEAD, p_role_code: 'employee', p_hire_date: null, p_employee_number: null }, a1.token)).data.membership_status, 'approved');
  assert.equal((await rpc('approve_membership', { p_user_id: newId, p_department_id: D_OPS, p_position_id: null, p_job_title_id: J_LEAD, p_role_code: 'employee' }, a1.token)).error?.message, 'membership_not_pending'); ok('approve_membership');
  const me = (await rpc('get_my_effective_access_context', {}, pend.token)).data;
  assert.equal(me.profile.membership_status, 'approved'); assert.equal(me.active_role, 'employee'); assert.equal(me.profile.employee_number, 'E-777');
  assert.equal(me.profile.department_name, '운영팀'); assert.equal(me.profile.display_name, '신입'); ok('signup -> approve -> login -> me');

  // --- 일반 직원은 관리 기능 불가, 본인 프로필은 수정 가능
  assert.equal((await rpc('upsert_organization_item', { p_entity: 'position', p_code: 'x', p_name: 'X' }, pend.token)).error?.message, 'membership_admin_required');
  assert.equal((await rpc('get_employee_profile_catalog', {}, pend.token)).status, 403);
  const upd = (await rpc('update_my_employee_profile', { p_preferred_name: '새내기', p_mobile_phone: '010-1', p_office_phone: null, p_extension_number: '12', p_introduction: '안녕' }, pend.token)).data;
  assert.equal(upd.profile.display_name, '새내기'); assert.equal((await rpc('update_my_employee_profile', { p_introduction: 'x'.repeat(301) }, pend.token)).error?.code, '22023'); ok('employee limits + self profile');

  // --- 조직 관리
  const dirBefore = (await rpc('get_organization_directory', {}, pend.token)).data;
  assert.ok(dirBefore.job_titles.length && dirBefore.roles.length === 5 && typeof dirBefore.departments[0].is_active === 'boolean');
  const created = await rpc('upsert_organization_item', { p_entity: 'department', p_id: null, p_code: ' Sales ', p_name: '영업팀', p_parent_id: D_OPS, p_sort_order: 5, p_is_active: true }, a1.token);
  assert.ok(created.data);
  const cyc = await rpc('upsert_organization_item', { p_entity: 'department', p_id: D_OPS, p_code: 'ops', p_name: '운영팀', p_parent_id: created.data, p_sort_order: 2, p_is_active: true }, a1.token);
  assert.equal(cyc.error?.message, 'department_parent_cycle');
  assert.equal((await rpc('upsert_organization_item', { p_entity: 'department', p_id: null, p_code: 'sales', p_name: 'dup' }, a1.token)).status, 409);
  await rpc('upsert_organization_item', { p_entity: 'department', p_id: created.data, p_code: 'sales', p_name: '영업팀', p_parent_id: D_OPS, p_sort_order: 5, p_is_active: false }, a1.token);
  assert.equal((await rpc('get_signup_options')).data.departments.some((d) => d.id === created.data), false); ok('organization upsert/cycle/archive');

  // --- 직원 프로필/역할
  const cat = (await rpc('get_employee_profile_catalog', { p_search: '신입' }, a1.token)).data;
  assert.equal(cat.employees.length, 1); assert.ok(cat.recent_changes.length >= 1);
  const adminBase = { p_user_id: adminCtx.profile.id, p_full_name: '관리자', p_employee_number: 'A-001', p_department_id: 'aaaaaaaa-0000-4000-8000-000000000001', p_position_id: null, p_job_title_id: J_LEAD, p_hire_date: '2020-01-02', p_company_email: null, p_mobile_phone: null, p_office_phone: null, p_extension_number: null, p_employment_status: 'active', p_work_location: null };
  const demote = await rpc('update_employee_profile', { ...adminBase, p_roles: ['employee'], p_preferred_start_role: 'employee' }, a1.token);
  assert.deepEqual(demote.data, { ok: false, code: 'last_super_admin_protected' }); ok('last super admin protected');
  const grantAdmin = await rpc('update_employee_profile', { ...adminBase, p_user_id: newId, p_full_name: '신입', p_employee_number: 'E-777', p_department_id: D_OPS, p_hire_date: '2026-12-01', p_roles: ['admin'], p_preferred_start_role: 'admin' }, a1.token);
  assert.equal(grantAdmin.data.ok, true); assert.equal(grantAdmin.data.active_role, 'admin');
  assert.equal((await rpc('get_employee_profile_catalog', {}, pend.token)).status, 200); // 이제 admin
  // admin 은 admin 계열 역할 변경 불가
  assert.equal((await rpc('update_employee_profile', { ...adminBase, p_user_id: newId, p_full_name: '신입', p_employee_number: 'E-777', p_department_id: D_OPS, p_hire_date: '2026-12-01', p_roles: ['employee'], p_preferred_start_role: 'employee' }, pend.token)).error?.message, 'super_admin_required_for_admin_role');
  assert.equal((await rpc('admin_issue_password_reset', { p_user_id: adminCtx.profile.id }, pend.token)).error?.message, 'super_admin_required_for_admin_role');
  await rpc('update_employee_profile', { ...adminBase, p_user_id: newId, p_full_name: '신입', p_employee_number: 'E-777', p_department_id: D_OPS, p_hire_date: '2026-12-01', p_roles: [], p_preferred_start_role: 'employee' }, a1.token);
  assert.equal((await rpc('get_employee_profile_catalog', {}, pend.token)).status, 403); ok('role grant/revoke applies immediately; admin cannot touch admin roles');
  assert.equal((await rpc('update_employee_profile', { ...adminBase, p_user_id: newId, p_employee_number: 'A-001', p_full_name: '신입', p_department_id: D_OPS, p_roles: [], p_preferred_start_role: 'employee' }, a1.token)).error?.code, '23505'); ok('employee number unique');

  // --- 사진: 본인/관리자 열람, 타인 거부
  const kim = await signin(KIM);
  assert.ok(kim.token);
  const kimPath = '22222222-2222-4222-8222-222222222222/55555555-5555-4555-8555-555555555555.png';
  assert.equal((await call(`/profile-photo?path=${encodeURIComponent(kimPath)}`, { method: 'GET', token: pend.token })).status, 403); ok('photo denied to other member');
  const f2 = new FormData();
  f2.set('user_id', newId); f2.set('file', new File([PNG_1X1], 'p.png', { type: 'image/png' }));
  const up = await call('/fn/profile-photo-upload', { form: f2, token: pend.token });
  assert.equal(up.status, 200, JSON.stringify(up.json));
  const got = await call(`/profile-photo?path=${encodeURIComponent(up.data.storage_path)}`, { method: 'GET', token: pend.token });
  assert.equal(got.status, 200); assert.equal(got.res.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await got.res.arrayBuffer()).length, PNG_1X1.length);
  assert.equal((await call(`/profile-photo?path=${encodeURIComponent(up.data.storage_path)}`, { method: 'GET', token: a1.token })).status, 200); // 관리자
  assert.equal((await call(`/profile-photo?path=${encodeURIComponent(up.data.storage_path)}`, { method: 'GET', token: kim.token })).status, 403);
  const f3 = new FormData(); f3.set('user_id', adminCtx.profile.id); f3.set('file', new File([PNG_1X1], 'p.png', { type: 'image/png' }));
  assert.equal((await call('/fn/profile-photo-upload', { form: f3, token: pend.token })).status, 403);
  const f4 = new FormData(); f4.set('user_id', newId); f4.set('file', new File([Buffer.from('not an image')], 'p.png', { type: 'image/png' }));
  assert.equal((await call('/fn/profile-photo-upload', { form: f4, token: pend.token })).status, 415);
  ok('photo upload/read rules');

  // --- 접속 현황
  await rpc('touch_presence', { p_user_agent: 'e2e' }, pend.token);
  const online = (await rpc('get_online_profiles', {}, pend.token)).data;
  assert.ok(online.some((p) => p.profile_id === newId && p.is_me));
  assert.ok((await rpc('get_member_login_summary', {}, a1.token)).data.length >= 2); ok('presence');

  // --- 비밀번호: 관리자 발급 재설정 링크, 일회용
  const issued = (await rpc('admin_issue_password_reset', { p_user_id: newId }, a1.token)).data;
  assert.ok(issued.token && issued.url.includes('reset_token='));
  assert.equal((await call('/auth/reset', { body: { token: issued.token, password: 'weak' } })).error?.code, 'weak_password');
  assert.equal((await call('/auth/reset', { body: { token: issued.token, password: 'N3w#Password' } })).status, 200);
  assert.equal((await call('/auth/reset', { body: { token: issued.token, password: 'N3w#Password2' } })).error?.code, 'otp_expired');
  assert.equal((await rpc('get_my_effective_access_context', {}, pend.token)).status, 401); // 기존 세션 폐기
  assert.equal((await signin(NEW)).error?.code, 'invalid_credentials');
  const re = await signin({ email: NEW.email, password: 'N3w#Password' });
  assert.ok(re.token);
  assert.equal((await call('/auth/password', { body: { password: 'weak' }, token: re.token })).error?.code, 'weak_password');
  assert.equal((await call('/auth/password', { body: { password: 'An0ther#Pass' }, token: re.token })).status, 200);
  assert.equal((await call('/auth/reset-request', { body: { email: 'nobody@example.com' } })).status, 200); ok('password reset/change');

  // --- 로그아웃, 무차별 대입 제한
  await call('/auth/signout', { token: re.token });
  assert.equal((await rpc('get_my_effective_access_context', {}, re.token)).status, 401); ok('signout');
  const target = { email: 'brute@example.com', password: 'x' };
  for (let i = 0; i < 5; i++) assert.equal((await signin(target)).error?.code, 'invalid_credentials');
  const locked = await signin({ email: 'brute@example.com', password: 'x' });
  assert.equal(locked.status, 429); assert.equal(locked.error?.code, 'over_request_rate_limit'); ok('login rate limit');

  console.log(`\n${passed} checks passed`);
} catch (e) {
  console.error('\nFAILED:', e);
  process.exitCode = 1;
} finally {
  legacy.close();
}
