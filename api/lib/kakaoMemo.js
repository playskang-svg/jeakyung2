// 카카오톡 '나에게 보내기' 알림. 업체 가입 없이 직원 각자가 자기 카카오톡을 한 번 연결하면,
// 결재·공지·레터·톡·메일 알림이 그 사람 카카오톡 '나와의 채팅'으로 간다(제목 수준 + '열기' 버튼).
//  - 카카오 앱: 재경솔루션(ID 1687663). REST 키·클라이언트 시크릿은 관리자가 D1(app_keys 'kakao')에 넣는다.
//  - 사용자 토큰: kakao_links (access 6시간, refresh 2개월. 보낼 때 만료됐으면 갱신, 갱신 실패면 연결 해제).
import { all, first, run, nowIso } from './db.js';

const enc = new TextEncoder();
let ready = false;
export async function ensureKakaoTables(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS app_keys (name TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TEXT NOT NULL)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS kakao_links (user_id TEXT PRIMARY KEY, access_token TEXT NOT NULL, refresh_token TEXT,
      expires_at INTEGER NOT NULL, created_at TEXT NOT NULL, last_ok_at TEXT, fail_count INTEGER NOT NULL DEFAULT 0)`),
  ]);
  ready = true;
}

export async function kakaoConfig(env) {
  if (env.KAKAO_CLIENT_ID) return { client_id: env.KAKAO_CLIENT_ID, client_secret: env.KAKAO_CLIENT_SECRET || '' };
  await ensureKakaoTables(env);
  const row = await first(env, "SELECT value FROM app_keys WHERE name='kakao'");
  return row ? JSON.parse(row.value) : null;
}

export async function saveKakaoConfig(env, clientId, clientSecret) {
  await ensureKakaoTables(env);
  await run(env, `INSERT INTO app_keys (name,value,created_at) VALUES ('kakao',?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value`,
    JSON.stringify({ client_id: String(clientId).trim(), client_secret: String(clientSecret || '').trim() }), nowIso());
}

// state 서명용 비밀값(처음 쓸 때 만들어 D1 에 둔다).
async function stateKey(env) {
  await ensureKakaoTables(env);
  let row = await first(env, "SELECT value FROM app_keys WHERE name='oauth_state'");
  if (!row) {
    const b = crypto.getRandomValues(new Uint8Array(32));
    await run(env, 'INSERT OR IGNORE INTO app_keys (name,value,created_at) VALUES (?,?,?)', 'oauth_state', [...b].map((x) => x.toString(16).padStart(2, '0')).join(''), nowIso());
    row = await first(env, "SELECT value FROM app_keys WHERE name='oauth_state'");
  }
  return crypto.subtle.importKey('raw', enc.encode(row.value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function signState(env, userId) {
  const body = `${userId}.${Date.now() + 15 * 60_000}`;
  return `${body}.${hex(await crypto.subtle.sign('HMAC', await stateKey(env), enc.encode(body)))}`;
}
export async function verifyState(env, state) {
  const [uid, exp, sig] = String(state || '').split('.');
  if (!uid || !exp || !sig || Number(exp) < Date.now()) return null;
  const want = hex(await crypto.subtle.sign('HMAC', await stateKey(env), enc.encode(`${uid}.${exp}`)));
  return want === sig ? uid : null;
}

export const redirectUri = (origin) => `${origin}/api/gw/kakao/callback`;

export async function exchangeCode(env, origin, code) {
  const cfg = await kakaoConfig(env);
  const r = await fetch('https://kauth.kakao.com/oauth/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: cfg.client_id, redirect_uri: redirectUri(origin), code, ...(cfg.client_secret && { client_secret: cfg.client_secret }) }),
  });
  return r.json();
}

export async function saveLink(env, userId, t) {
  await ensureKakaoTables(env);
  await run(env, `INSERT INTO kakao_links (user_id,access_token,refresh_token,expires_at,created_at,fail_count) VALUES (?,?,?,?,?,0)
    ON CONFLICT(user_id) DO UPDATE SET access_token=excluded.access_token, refresh_token=COALESCE(excluded.refresh_token,kakao_links.refresh_token),
      expires_at=excluded.expires_at, fail_count=0`,
  userId, t.access_token, t.refresh_token ?? null, Date.now() + (t.expires_in || 21599) * 1000, nowIso());
}

async function freshToken(env, link) {
  if (link.expires_at - Date.now() > 60_000) return link.access_token;
  const cfg = await kakaoConfig(env);
  if (!cfg || !link.refresh_token) return null;
  const r = await fetch('https://kauth.kakao.com/oauth/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: cfg.client_id, refresh_token: link.refresh_token, ...(cfg.client_secret && { client_secret: cfg.client_secret }) }),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.access_token) {
    if (d.error === 'invalid_grant') await run(env, 'DELETE FROM kakao_links WHERE user_id=?', link.user_id);
    return null;
  }
  await saveLink(env, link.user_id, d);
  return d.access_token;
}

export async function sendMemo(env, link, text, url) {
  const token = await freshToken(env, link);
  if (!token) return false;
  const tpl = { object_type: 'text', text: [...text].slice(0, 200).join(''), link: { web_url: url, mobile_web_url: url }, button_title: '열기' };
  const r = await fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams({ template_object: JSON.stringify(tpl) }),
  });
  if (r.ok) { await run(env, 'UPDATE kakao_links SET last_ok_at=?, fail_count=0 WHERE user_id=?', nowIso(), link.user_id); return true; }
  const body = await r.text();
  console.error('kakao memo', r.status, body.slice(0, 200));
  // 연결 끊김·동의 철회면 연결 정보를 지운다.
  if (r.status === 401 || /-401|-402|-406/.test(body)) await run(env, 'DELETE FROM kakao_links WHERE user_id=?', link.user_id);
  else await run(env, 'UPDATE kakao_links SET fail_count=fail_count+1 WHERE user_id=?', link.user_id);
  return false;
}

// textFor(userId) → 본문, url 은 전체 주소. 돌려주는 값: 받은 사용자 id 집합.
export async function sendKakaoToUsers(env, userIds, textFor, url) {
  const delivered = new Set();
  const ids = [...new Set(userIds)].filter(Boolean);
  if (!ids.length) return { delivered, sent: 0 };
  await ensureKakaoTables(env);
  const links = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    links.push(...await all(env, `SELECT * FROM kakao_links WHERE user_id IN (${part.map(() => '?').join(',')})`, ...part));
  }
  await Promise.all(links.map(async (l) => {
    try { if (await sendMemo(env, l, textFor(l.user_id), url)) delivered.add(l.user_id); } catch (e) { console.error('kakao send', e?.message || e); }
  }));
  return { delivered, sent: delivered.size, linked: links.length };
}
