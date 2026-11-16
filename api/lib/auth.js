import { first, run, nowIso, uuid } from './db.js';
import { fail } from './http.js';

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// shortcut: Workers 무료 플랜 CPU 10ms 한도 때문에 반복 횟수를 낮게 둔다. 해시에 횟수가 저장되므로
// 유료 전환 시 PBKDF2_ITER 를 올리고 로그인 때 needsRehash 로 다시 해시하면 된다.
const DEFAULT_ITER = 30000;

async function pbkdf2(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
}

export async function hashPassword(env, password) {
  const iter = Number(env.PBKDF2_ITER) || DEFAULT_ITER;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${iter}$${b64(salt)}$${b64(await pbkdf2(password, salt, iter))}`;
}

export async function verifyPassword(env, password, stored) {
  const [scheme, iterStr, saltB64, hashB64] = String(stored).split('$');
  if (scheme !== 'pbkdf2') return { ok: false };
  const iter = Number(iterStr);
  const got = b64(await pbkdf2(password, unb64(saltB64), iter));
  if (got.length !== hashB64.length) return { ok: false };
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ hashB64.charCodeAt(i);
  return { ok: diff === 0, needsRehash: diff === 0 && iter < (Number(env.PBKDF2_ITER) || DEFAULT_ITER) };
}

export const sha256Hex = async (text) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));

const SESSION_DAYS = 30;

export async function createSession(env, userId, userAgent = '') {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await run(env, 'INSERT INTO sessions (token_hash,user_id,expires_at,user_agent) VALUES (?,?,?,?)',
    await sha256Hex(token), userId, expires, userAgent.slice(0, 200));
  await run(env, 'UPDATE users SET last_sign_in_at=? WHERE id=?', nowIso(), userId);
  return { token, expires_at: expires };
}

export async function destroySession(env, token) {
  if (token) await run(env, 'DELETE FROM sessions WHERE token_hash=?', await sha256Hex(token));
}

export const bearer = (request) => {
  const h = request.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
};

// 로그인 사용자 {id,email} 또는 null. 요청당 한 번만 조회한다.
export async function currentUser(ctx) {
  if (ctx._user !== undefined) return ctx._user;
  const token = bearer(ctx.request);
  ctx._user = null;
  if (!token) return null;
  const row = await first(ctx.env,
    `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=? AND s.expires_at>?`, await sha256Hex(token), nowIso());
  ctx._user = row || null;
  return ctx._user;
}

export async function requireUser(ctx) {
  const u = await currentUser(ctx);
  if (!u) fail(401, '로그인이 필요합니다.', 'not_authenticated');
  return u;
}

// 유효 역할 = 승인된 재직자의 보유 역할 중 가장 높은(sort_order 최소) 것. 없으면 null.
export async function getEffectiveRole(env, userId) {
  const row = await first(env,
    `SELECT ura.role_code AS code FROM user_role_assignments ura
       JOIN roles r ON r.code=ura.role_code
       JOIN profiles p ON p.id=ura.user_id
      WHERE ura.user_id=? AND p.membership_status='approved'
        AND p.employment_status<>'resigned' AND ura.is_active=1 AND ura.revoked_at IS NULL
      ORDER BY r.sort_order LIMIT 1`, userId);
  return row?.code ?? null;
}

const RANK = { super_admin: 10, admin: 20, department_head: 30, team_lead: 40, employee: 50 };
export const roleAtLeast = (role, min) => role != null && RANK[role] <= RANK[min];

// requireRole(ctx, 'admin') → admin 이상만 통과. 통과하면 {user, role} 반환.
export async function requireRole(ctx, minRole) {
  const user = await requireUser(ctx);
  const role = await getEffectiveRole(ctx.env, user.id);
  if (!roleAtLeast(role, minRole)) fail(403, '권한이 없습니다.', 'forbidden');
  return { user, role };
}

// 승인된 직원이면 통과(역할 무관).
export async function requireMember(ctx) {
  const user = await requireUser(ctx);
  const role = await getEffectiveRole(ctx.env, user.id);
  if (!role) fail(403, '승인된 직원만 사용할 수 있습니다.', 'forbidden');
  return { user, role };
}

export async function audit(env, actorId, action, targetType, targetId, before = null, after = null, metadata = {}) {
  await run(env,
    `INSERT INTO audit_logs (id,actor_user_id,action,target_type,target_id,before_data,after_data,metadata) VALUES (?,?,?,?,?,?,?,?)`,
    uuid(), actorId, action, targetType, targetId == null ? null : String(targetId),
    before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), JSON.stringify(metadata));
}
