// /api/gw/auth/* — 가입·로그인·세션·비밀번호. 응답은 router 가 { data } 로 감싼다.
// 오류 code 는 Supabase 와 같은 이름(invalid_credentials, weak_password …)을 쓴다 — authService.getSafeAuthMessage 가 이 값으로 문구를 고른다.
import { batch, first, nowIso, run, stmt, uuid } from '../lib/db.js';
import { fail } from '../lib/http.js';
import {
  bearer, createSession, currentUser, destroySession, hashPassword, requireUser, sha256Hex, verifyPassword,
} from '../lib/auth.js';
import {
  assertStrongPassword, auditStmt, cleanText, clientIp, isDate, isEmail, normalizeEmail, rateCheck, rateClear, rateFail,
} from '../lib/identity.js';
import { linkOnSignin } from './webmail.js';

const LOGIN_LIMIT = { max: 5, windowSec: 900, lockSec: 900 };      // 이메일당 15분 5회 실패 → 15분 잠금
const LOGIN_IP_LIMIT = { max: 30, windowSec: 900, lockSec: 900 };  // IP당 15분 30회
const SIGNUP_LIMIT = { max: 30, windowSec: 3600, lockSec: 3600 };
const RESET_LIMIT = { max: 10, windowSec: 3600, lockSec: 3600 };
const RESET_EMAIL_LIMIT = { max: 3, windowSec: 3600, lockSec: 3600 };

const SESSION_SECONDS = 30 * 86400;

const sessionBody = (user, session) => ({
  access_token: session.token,
  refresh_token: session.token,
  token_type: 'bearer',
  expires_in: SESSION_SECONDS,
  expires_at: Math.floor(Date.parse(session.expires_at) / 1000),
  user: { id: user.id, email: user.email },
});

// 이관 전 사용자(password_hash='')는 원본 Supabase 에서 비밀번호만 확인한다. 성공하면 호출자가 새 해시를 저장한다.
async function legacyPasswordOk(env, email, password) {
  if (!env.LEGACY_SUPABASE_URL || !env.LEGACY_SUPABASE_ANON_KEY) return false;
  try {
    const res = await fetch(`${String(env.LEGACY_SUPABASE_URL).replace(/\/$/, '')}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: env.LEGACY_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function signin(ctx) {
  const { env, request } = ctx;
  const body = await ctx.body();
  const email = normalizeEmail(body.email);
  const password = String(body.password ?? '');
  const ipKey = `login:i:${clientIp(request)}`;
  const emailKey = `login:e:${email}`;
  const existingKeys = await rateCheck(env, [ipKey, emailKey]);

  const invalid = async () => {
    await rateFail(env, emailKey, LOGIN_LIMIT);
    await rateFail(env, ipKey, LOGIN_IP_LIMIT);
    fail(400, 'Invalid login credentials', 'invalid_credentials');
  };
  if (!email || !password || password.length > 200) return invalid();

  const user = await first(env, 'SELECT id, email, password_hash FROM users WHERE email=?', email);
  if (!user) return invalid();

  if (user.password_hash === '') {
    if (!(await legacyPasswordOk(env, email, password))) return invalid();
    await run(env, 'UPDATE users SET password_hash=?, updated_at=? WHERE id=?', await hashPassword(env, password), nowIso(), user.id);
  } else {
    const check = await verifyPassword(env, password, user.password_hash);
    if (!check.ok) return invalid();
    if (check.needsRehash) await run(env, 'UPDATE users SET password_hash=?, updated_at=? WHERE id=?', await hashPassword(env, password), nowIso(), user.id);
  }

  if (existingKeys.length) await rateClear(env, existingKeys);
  const session = await createSession(env, user.id, request.headers.get('User-Agent') || '');
  // 회사 메일 비밀번호가 같으면 E-mail 을 자동으로 연결한다(로그인 응답은 기다리지 않는다).
  ctx.execCtx?.waitUntil(linkOnSignin(env, user, password));
  return { user: { id: user.id, email: user.email }, session: sessionBody(user, session) };
}

async function signup(ctx) {
  const { env, request } = ctx;
  const ipKey = `signup:i:${clientIp(request)}`;
  await rateCheck(env, [ipKey]);
  await rateFail(env, ipKey, SIGNUP_LIMIT); // 성공·실패 모두 센다(가입 신청 자체가 드문 작업).

  const body = await ctx.body();
  const meta = body.options?.data ?? {};
  const email = normalizeEmail(body.email);
  if (!isEmail(email)) fail(422, '사용할 수 없는 이메일 주소입니다.', 'email_address_invalid');
  assertStrongPassword(body.password);
  if (await first(env, 'SELECT 1 AS x FROM users WHERE email=?', email)) fail(422, '이미 가입된 이메일입니다.', 'user_already_exists');

  const activeId = async (table, id, extra = '') =>
    typeof id === 'string' && id
      ? (await first(env, `SELECT id FROM ${table} WHERE id=? AND is_active=1${extra}`, id))?.id ?? null
      : null;
  const name = cleanText(meta.name, 120) ?? email.split('@')[0].slice(0, 120);
  const phone = cleanText(meta.phone, 40);
  const photoToken = cleanText(meta.profile_photo_upload_token, 200);
  const id = uuid();
  const now = nowIso();

  await batch(env, [
    stmt(env, 'INSERT INTO users (id,email,password_hash,created_at,updated_at) VALUES (?,?,?,?,?)', id, email, await hashPassword(env, body.password), now, now),
    stmt(env,
      `INSERT INTO profiles (id,name,full_name,email,company_email,phone,mobile_phone,membership_status,
         requested_department_id,requested_position_id,requested_job_title_id,requested_hire_date,requested_employee_number,
         organization_request_note,signup_photo_token_hash,signup_photo_token_expires_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,'pending',?,?,?,?,?,?,?,?,?,?)`,
      id, name, name, email, email, phone, phone,
      await activeId('departments', meta.requested_department_id),
      await activeId('positions', meta.requested_position_id),
      await activeId('job_titles', meta.requested_job_title_id),
      isDate(meta.requested_hire_date) ? meta.requested_hire_date : null,
      cleanText(meta.requested_employee_number, 60),
      cleanText(meta.organization_request_note, 500),
      photoToken ? await sha256Hex(photoToken) : null,
      photoToken ? new Date(Date.now() + 24 * 3600e3).toISOString() : null,
      now, now),
  ]);
  return { user: { id, email }, session: null };
}

async function refresh(ctx) {
  const token = bearer(ctx.request);
  const user = await requireUser(ctx);
  // shortcut: 토큰을 돌리지 않고 만료만 연장한다(슬라이딩 30일). 토큰 탈취 대응이 필요해지면 회전 방식으로 바꾼다.
  const expires = new Date(Date.now() + SESSION_SECONDS * 1000).toISOString();
  await run(ctx.env, 'UPDATE sessions SET expires_at=? WHERE token_hash=?', expires, await sha256Hex(token));
  return { user, session: sessionBody(user, { token, expires_at: expires }) };
}

async function changePassword(ctx) {
  const user = await requireUser(ctx);
  const body = await ctx.body();
  assertStrongPassword(body.password);
  const row = await first(ctx.env, 'SELECT password_hash FROM users WHERE id=?', user.id);
  if (body.current_password !== undefined) {
    const ok = row?.password_hash && (await verifyPassword(ctx.env, String(body.current_password), row.password_hash)).ok;
    if (!ok) fail(400, 'Invalid login credentials', 'invalid_credentials');
  }
  const keep = await sha256Hex(bearer(ctx.request));
  await batch(ctx.env, [
    stmt(ctx.env, 'UPDATE users SET password_hash=?, updated_at=? WHERE id=?', await hashPassword(ctx.env, body.password), nowIso(), user.id),
    stmt(ctx.env, 'DELETE FROM sessions WHERE user_id=? AND token_hash<>?', user.id, keep),
    auditStmt(ctx.env, user.id, 'password.changed', 'profile', user.id),
  ]);
  ctx.execCtx?.waitUntil(linkOnSignin(ctx.env, user, String(body.password)));
  return { user };
}

// 이메일 서비스가 없다: 항상 같은 응답을 주고, 존재하는 계정이면 감사 로그에만 요청을 남겨 관리자가 재설정 링크를 발급하게 한다.
async function resetRequest(ctx) {
  const { env, request } = ctx;
  const email = normalizeEmail((await ctx.body()).email);
  const keys = [`reset:i:${clientIp(request)}`, `reset:e:${email}`];
  await rateCheck(env, keys);
  await rateFail(env, keys[0], RESET_LIMIT);
  await rateFail(env, keys[1], RESET_EMAIL_LIMIT);
  const user = isEmail(email) ? await first(env, 'SELECT id FROM users WHERE email=?', email) : null;
  if (user) await auditStmt(env, null, 'password.reset_requested', 'profile', user.id).run();
  return { ok: true };
}

async function resetConsume(ctx) {
  const { env, request } = ctx;
  const body = await ctx.body();
  const ipKey = `resetc:i:${clientIp(request)}`;
  await rateCheck(env, [ipKey]);
  const token = String(body.token ?? '');
  const hash = token ? await sha256Hex(token) : '';
  const row = hash && await first(env, 'SELECT user_id FROM password_resets WHERE token_hash=? AND used_at IS NULL AND expires_at>?', hash, nowIso());
  if (!row) {
    await rateFail(env, ipKey, { max: 10, windowSec: 900, lockSec: 900 });
    fail(400, '복구 링크가 만료되었거나 이미 사용되었습니다.', 'otp_expired');
  }
  assertStrongPassword(body.password);
  const used = await run(env, 'UPDATE password_resets SET used_at=? WHERE token_hash=? AND used_at IS NULL', nowIso(), hash);
  if (!used.meta.changes) fail(400, '복구 링크가 만료되었거나 이미 사용되었습니다.', 'otp_expired');
  await batch(env, [
    stmt(env, 'UPDATE users SET password_hash=?, updated_at=? WHERE id=?', await hashPassword(env, body.password), nowIso(), row.user_id),
    stmt(env, 'DELETE FROM sessions WHERE user_id=?', row.user_id),
    auditStmt(env, row.user_id, 'password.reset_completed', 'profile', row.user_id),
  ]);
  return { ok: true };
}

export function register(router) {
  router.add('POST', '/api/gw/auth/signin', signin);
  router.add('POST', '/api/gw/auth/signup', signup);
  router.add('POST', '/api/gw/auth/signout', async (ctx) => { await destroySession(ctx.env, bearer(ctx.request)); return { ok: true }; });
  router.add('GET', '/api/gw/auth/session', async (ctx) => ({ user: await currentUser(ctx) }));
  router.add('POST', '/api/gw/auth/refresh', refresh);
  router.add('POST', '/api/gw/auth/password', changePassword);
  router.add('POST', '/api/gw/auth/reset-request', resetRequest);
  router.add('POST', '/api/gw/auth/reset', resetConsume);
}
