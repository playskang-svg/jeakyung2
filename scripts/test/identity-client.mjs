#!/usr/bin/env node
// 호환 클라이언트(source/src/groupware/lib/supabase.js) 검증. identity-run.mjs 가 서버를 띄운 뒤 부른다(BASE 기본 http://127.0.0.1:8793).
import assert from 'node:assert/strict';

const BASE = process.env.BASE || 'http://127.0.0.1:8793';
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
globalThis.localStorage = store();
globalThis.sessionStorage = store();
const location = new URL('http://localhost/groupware/reset-password/update?reset_token=bogus-token');
globalThis.location = location;
globalThis.window = { addEventListener() {}, location, history: { state: null, replaceState: (_s, _t, url) => { location.search = new URL(url, location).search; } } };
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => realFetch(String(url).startsWith('/') ? BASE + url : url, init);

const { supabase, requireSupabase, isSupabaseConfigured } = await import('../../source/src/groupware/lib/supabase.js');
assert.equal(isSupabaseConfigured, true); assert.equal(requireSupabase(), supabase);
assert.equal(location.search.includes('reset_token'), false, '주소창에서 토큰 제거');
assert.equal(supabase.auth.hasRecoveryToken(), true);

const events = [];
const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => events.push([event, !!session]));
let passed = 0;
const ok = (n) => { passed++; console.log(`  ok  ${n}`); };

// 복구 토큰이 있으면 updateUser 는 /auth/reset 으로 간다(가짜 토큰 → otp_expired).
const bad = await supabase.auth.updateUser({ password: 'N3w#Password' });
assert.equal(bad.error.code, 'otp_expired'); assert.equal(supabase.auth.hasRecoveryToken(), true); ok('recovery token path');
sessionStorage.removeItem('gw.auth.reset_token');

const email = 'client.test@example.com';
const up = await supabase.auth.signUp({ email, password: 'weak', options: { data: { name: '클라' } } });
assert.equal(up.error.code, 'weak_password'); assert.equal(up.error.error_code, 'weak_password'); ok('signUp weak_password error shape');
const su = await supabase.auth.signUp({ email, password: 'Str0ng#Pass', options: { data: { name: '클라' } } });
assert.ok(su.data.user.id); assert.equal(su.error, null);

const bad2 = await supabase.auth.signInWithPassword({ email, password: 'nope' });
assert.equal(bad2.error.code, 'invalid_credentials'); assert.equal(bad2.error.status, 400); assert.equal(bad2.data.session, null);
const si = await supabase.auth.signInWithPassword({ email, password: 'Str0ng#Pass' });
assert.ok(si.data.session.access_token); assert.equal(si.error, null); ok('signIn');
assert.deepEqual(events.at(-1), ['SIGNED_IN', true]);

const got = await supabase.auth.getSession();
assert.equal(got.data.session.user.email, email);
assert.equal((await supabase.auth.getUser()).data.user.id, su.data.user.id);
const rpc = await supabase.rpc('get_my_effective_access_context');
assert.equal(rpc.error, null); assert.equal(rpc.data.profile.membership_status, 'pending'); ok('getSession/getUser/rpc');
const nf = await supabase.rpc('does_not_exist');
assert.equal(nf.data, null); assert.equal(nf.error.code, 'rpc_not_found'); ok('rpc error shape');

// functions.invoke: FormData, 서버 오류는 error.context(Response) 를 갖는다.
const form = new FormData();
form.append('user_id', su.data.user.id);
form.append('file', new File([Buffer.from('not an image')], 'x.png', { type: 'image/png' }));
const inv = await supabase.functions.invoke('profile-photo-upload', { body: form });
assert.equal(inv.data, null); assert.equal(inv.error.message, 'profile_photo_signature_mismatch');
assert.equal((await inv.error.context.json()).error.code, 'profile_photo_signature_mismatch'); ok('functions.invoke error + context');

assert.equal((await supabase.auth.resetPasswordForEmail(email)).error, null);
assert.equal((await supabase.auth.updateUser({ password: 'weak' })).error.code, 'weak_password');
assert.equal((await supabase.auth.updateUser({ password: 'An0ther#Pass' })).error, null); ok('reset neutral / updateUser');
assert.throws(() => supabase.from('profiles'), /지원하지 않습니다/);

// 서버에서 세션이 폐기되면 다음 호출이 401 → 로컬 세션도 정리되고 SIGNED_OUT 이 발행된다.
const token = (await supabase.auth.getSession()).data.session.access_token;
await realFetch(`${BASE}/api/gw/auth/signout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
const after = await supabase.rpc('get_my_effective_access_context');
assert.equal(after.error.status, 401);
assert.equal((await supabase.auth.getSession()).data.session, null); assert.deepEqual(events.at(-1), ['SIGNED_OUT', false]); ok('401 clears local session');

await supabase.auth.signInWithPassword({ email, password: 'An0ther#Pass' });
assert.deepEqual((await supabase.auth.signOut()), { error: null });
assert.equal((await supabase.auth.getSession()).data.session, null);
subscription.unsubscribe();
ok('signOut');
console.log(`\n${passed} client checks passed`);
process.exit(0);
