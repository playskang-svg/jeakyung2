// 공개 사이트 "지금문의하기": 접수 → D1 저장 → 담당자 휴대폰으로 문자(솔라피 Solapi).
// 비밀값(wrangler secret): SOLAPI_API_KEY, SOLAPI_API_SECRET. 일반 변수: SMS_FROM(솔라피에 사전 등록한 발신번호), SMS_TO(받을 휴대폰).
// 넷 중 하나라도 없으면 status 가 available:false 이고 화면은 예전 카카오톡 안내로 돌아간다(문의 단추가 죽지 않는다).
import { first, run, uuid, nowIso } from '../api/lib/db.js';

const HOURLY_PER_IP = 3;
const DAILY_TOTAL = 60; // 문자 비용·도배 방지용 하루 전체 상한
const NAME_MAX = 30;
const MESSAGE_MIN = 5;
const MESSAGE_MAX = 500;
const PHONE_RE = /^0\d{8,10}$/;
const SOLAPI_URL = 'https://api.solapi.com/messages/v4/send';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

export const inquiryConfigured = (env) => Boolean(env.SOLAPI_API_KEY && env.SOLAPI_API_SECRET && env.SMS_FROM && env.SMS_TO);

export function handleInquiryStatus(request, env) {
  if (request.method !== 'GET') return json({ error: '허용되지 않은 요청입니다.' }, 405);
  return json({ available: inquiryConfigured(env) });
}

const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function sha256Hex(text) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))); }
// 줄바꿈·탭 말고 제어문자는 걷어낸다(문자 본문과 DB 에 그대로 들어가므로).
const clean = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();

async function solapiSend(env, text) {
  const date = new Date().toISOString();
  const salt = crypto.randomUUID().replace(/-/g, '');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SOLAPI_API_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(date + salt)));
  const res = await fetch(SOLAPI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `HMAC-SHA256 apiKey=${env.SOLAPI_API_KEY}, date=${date}, salt=${salt}, signature=${signature}` },
    body: JSON.stringify({ message: { to: String(env.SMS_TO).replace(/\D/g, ''), from: String(env.SMS_FROM).replace(/\D/g, ''), text } }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`solapi_${res.status}${body.errorCode ? `_${body.errorCode}` : ''}`);
  }
}

export async function handleInquiry(request, env) {
  if (request.method !== 'POST') return json({ error: '허용되지 않은 요청입니다.' }, 405);
  if (!inquiryConfigured(env)) return json({ error: 'not_configured' }, 503);

  // 다른 사이트의 화면에서 몰래 보내는 요청을 막는다(Origin 이 있으면 같은 주소여야 한다).
  const origin = request.headers.get('Origin');
  if (origin) {
    let sameHost = false;
    try { sameHost = new URL(origin).host === new URL(request.url).host; } catch { /* 잘못된 Origin */ }
    if (!sameHost) return json({ error: 'forbidden' }, 403);
  }

  let body;
  try { body = await request.json(); } catch { return json({ error: 'invalid_json' }, 400); }
  if (!body || typeof body !== 'object') return json({ error: 'invalid_json' }, 400);

  // 사람 눈에 안 보이는 칸에 값이 있으면 봇이다. 성공한 것처럼 답하고 저장·발송은 하지 않는다.
  if (clean(body.website)) return json({ ok: true });

  const name = clean(body.name);
  const message = clean(body.message);
  const phone = String(body.phone ?? '').replace(/\D/g, '');
  if (body.consent !== true) return json({ error: 'consent_required' }, 400);
  if (!name || [...name].length > NAME_MAX) return json({ error: 'invalid_name' }, 400);
  if (!PHONE_RE.test(phone)) return json({ error: 'invalid_phone' }, 400);
  if ([...message].length < MESSAGE_MIN || [...message].length > MESSAGE_MAX) return json({ error: 'invalid_message' }, 400);

  const ipHash = await sha256Hex(`${request.headers.get('CF-Connecting-IP') || 'local'}|inquiry`);
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const [perIp, total] = await Promise.all([
    first(env, 'SELECT count(*) AS n FROM inquiries WHERE ip_hash=? AND created_at>?', ipHash, hourAgo),
    first(env, 'SELECT count(*) AS n FROM inquiries WHERE created_at>?', dayAgo),
  ]);
  if (perIp.n >= HOURLY_PER_IP || total.n >= DAILY_TOTAL) return json({ error: 'rate_limited' }, 429);

  const id = uuid();
  await run(env, 'INSERT INTO inquiries (id,name,phone,message,ip_hash,user_agent,created_at) VALUES (?,?,?,?,?,?,?)',
    id, name, phone, message, ipHash, (request.headers.get('User-Agent') || '').slice(0, 200), nowIso());

  try {
    await solapiSend(env, `[재경 홈페이지 문의]\n이름: ${name}\n연락처: ${phone}\n내용: ${message}`);
    await run(env, "UPDATE inquiries SET sms_status='sent' WHERE id=?", id);
    return json({ ok: true });
  } catch (error) {
    await run(env, "UPDATE inquiries SET sms_status='failed', sms_error=? WHERE id=?", String(error.message).slice(0, 200), id);
    return json({ error: 'sms_failed' }, 502);
  }
}

// 보유 기간(6개월)이 지난 접수를 지운다. 매일 도는 정리 작업(scheduled)에서 부른다.
export async function purgeOldInquiries(env) {
  const cutoff = new Date(Date.now() - 183 * 86_400_000).toISOString();
  await run(env, 'DELETE FROM inquiries WHERE created_at<?', cutoff);
}
