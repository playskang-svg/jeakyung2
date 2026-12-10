// 휴대폰 웹 푸시(Web Push, RFC 8030/8291/8292). 외부 업체·계정 없이 브라우저(크롬·삼성인터넷·아이폰 홈 화면 앱)로 알림을 보낸다.
//  - 서버 키(VAPID)는 처음 쓸 때 만들어 D1(app_keys)에 저장한다. 비밀값 설정이 필요 없다.
//  - 구독(기기별)은 push_subscriptions 에 둔다. 만료(404/410)되면 지운다.
//  - 본문은 암호화(aes128gcm)해서 보낸다. 내용은 제목 수준만 담고, 누르면 그룹웨어 해당 화면이 열린다.
import { all, first, run, nowIso } from './db.js';

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

let ready = false;
export async function ensurePushTables(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      user_agent TEXT, created_at TEXT NOT NULL, last_ok_at TEXT, fail_count INTEGER NOT NULL DEFAULT 0)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS app_keys (name TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TEXT NOT NULL)'),
  ]);
  ready = true;
}

let vapidCache = null;
export async function getVapid(env) {
  if (vapidCache) return vapidCache;
  await ensurePushTables(env);
  let row = await first(env, "SELECT value FROM app_keys WHERE name='vapid'");
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const pub = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
    await run(env, 'INSERT OR IGNORE INTO app_keys (name,value,created_at) VALUES (?,?,?)', 'vapid', JSON.stringify({ jwk, pub }), nowIso());
    row = await first(env, "SELECT value FROM app_keys WHERE name='vapid'"); // 동시에 만들었으면 먼저 들어간 것을 쓴다
  }
  const v = JSON.parse(row.value);
  const { key_ops: _ops, ext: _ext, ...jwk } = v.jwk;
  vapidCache = { publicKey: v.pub, signKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
  return vapidCache;
}

async function vapidAuth(env, endpoint) {
  const v = await getVapid(env);
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:contact@jeakyung.com' })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.signKey, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.publicKey}`;
}

const hmac = async (key, data) => new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data));

// RFC 8291 aes128gcm
async function encrypt(sub, payload) {
  const uaPublic = unb64u(sub.p256dh);
  const authSecret = unb64u(sub.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const prkKey = await hmac(authSecret, shared);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

async function sendOne(env, sub, payload) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidAuth(env, sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
    body: await encrypt(sub, payload),
  });
  return res.status;
}

// payloadFor(userId) → { title, body, url, tag }. 돌려주는 값: 실제로 받은(전달 성공) 사용자 id 집합.
export async function sendPushToUsers(env, userIds, payloadFor) {
  const delivered = new Set();
  const ids = [...new Set(userIds)].filter(Boolean);
  if (!ids.length) return { delivered, sent: 0, failed: 0 };
  await ensurePushTables(env);
  const subs = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    subs.push(...await all(env, `SELECT * FROM push_subscriptions WHERE user_id IN (${part.map(() => '?').join(',')})`, ...part));
  }
  let sent = 0; let failed = 0;
  await Promise.all(subs.map(async (sub) => {
    try {
      const status = await sendOne(env, sub, JSON.stringify(payloadFor(sub.user_id)));
      if (status >= 200 && status < 300) {
        sent += 1; delivered.add(sub.user_id);
        await run(env, 'UPDATE push_subscriptions SET last_ok_at=?, fail_count=0 WHERE endpoint=?', nowIso(), sub.endpoint);
      } else if (status === 404 || status === 410) {
        failed += 1;
        await run(env, 'DELETE FROM push_subscriptions WHERE endpoint=?', sub.endpoint);
      } else {
        failed += 1;
        await run(env, 'UPDATE push_subscriptions SET fail_count=fail_count+1 WHERE endpoint=?', sub.endpoint);
        await run(env, 'DELETE FROM push_subscriptions WHERE endpoint=? AND fail_count>=20', sub.endpoint);
      }
    } catch (e) {
      failed += 1;
      console.error('push failed', e?.message || e);
    }
  }));
  return { delivered, sent, failed, devices: subs.length };
}

export { encrypt as encryptPushPayload };
