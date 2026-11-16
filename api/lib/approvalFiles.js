// 결재 첨부/서명 이미지의 서명 URL. 원본의 Storage createSignedUrl(1시간)과 같은 역할이다.
// <img src>/<a href> 는 Authorization 헤더를 못 붙이므로, 발급 시점에 권한을 확인하고 HMAC 으로 서명한 토큰을 URL 에 싣는다.
// 토큰에는 발급받은 사용자 id 가 들어 있고, 내려받을 때 라우트가 권한을 다시 확인한다.
import { first, run } from './db.js';

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const ATTACHMENT_PREFIX = 'approval/attachments/';
export const CREDENTIAL_PREFIX = 'approval/credentials/';
export const attachmentKey = (storagePath) => ATTACHMENT_PREFIX + storagePath;
export const credentialKey = (storagePath) => CREDENTIAL_PREFIX + storagePath;
export const FILE_URL_TTL_SEC = 3600;
export const fileUrl = (token) => `/api/gw/approval/files/${token}`;

// 비밀값: env.APPROVAL_FILE_SECRET 이 있으면 그것, 없으면 internal_secrets 에 처음 한 번 만들어 둔다(isolate 마다 캐시).
const keyCache = new WeakMap();
function hmacKey(env) {
  let p = keyCache.get(env.DB);
  if (!p) {
    p = (async () => {
      let secret = env.APPROVAL_FILE_SECRET;
      if (!secret) {
        const k = 'approval_file_url_secret';
        let row = await first(env, 'SELECT value FROM internal_secrets WHERE key=?', k);
        if (!row) {
          const rnd = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('');
          await run(env, 'INSERT OR IGNORE INTO internal_secrets (key,value) VALUES (?,?)', k, rnd);
          row = await first(env, 'SELECT value FROM internal_secrets WHERE key=?', k);
        }
        secret = row.value;
      }
      return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    })();
    p.catch(() => keyCache.delete(env.DB));
    keyCache.set(env.DB, p);
  }
  return p;
}

// kind: 'att'(첨부) | 'cred'(서명/도장), id: 행 id, uid: 발급받은 사용자
export async function signFileToken(env, { kind, id, uid, nowSec = Math.floor(Date.now() / 1000), ttl = FILE_URL_TTL_SEC }) {
  const payload = b64u(enc.encode(JSON.stringify({ k: kind, i: id, u: uid, e: nowSec + ttl })));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(payload));
  return `${payload}.${b64u(sig)}`;
}

export async function verifyFileToken(env, token, nowSec = Math.floor(Date.now() / 1000)) {
  const [payload, sig] = String(token ?? '').split('.');
  if (!payload || !sig) return null;
  try {
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(env), unb64u(sig), enc.encode(payload)))) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64u(payload)));
    return p.e > nowSec && p.k && p.i && p.u ? { kind: p.k, id: p.i, uid: p.u } : null;
  } catch { return null; }
}
