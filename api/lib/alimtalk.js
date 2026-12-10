// 카카오 알림톡(솔라피 SOLAPI API v4). 전자결재·공지·사내레터·재경톡·E-mail 이 모두 이 한 템플릿을 쓴다.
// 내용은 넣지 않는다. 무엇이 왔는지(구분·제목·보낸 사람)만 알리고 '열기' 버튼으로 그룹웨어 해당 화면을 연다.
// (로그인이 안 돼 있으면 로그인 화면을 거쳐 그 화면으로 돌아간다.)
//
// 비밀값(wrangler secret): SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_PFID(카카오 채널 발신프로필 ID),
//   SOLAPI_TEMPLATE_NOTIFY(검수 통과한 템플릿 ID), SOLAPI_SENDER(문자 대체발송용 등록 발신번호, 선택).
// 값이 하나라도 없으면 보내지 않는다(그룹웨어 기능은 그대로 동작).
//
// 솔라피에 등록할 템플릿 본문(#{} 는 변수, 그대로 복사):
//   [재경솔루션] #{구분} 알림
//
//   #{이름}님, #{안내}
//
//   ■ 제목: #{제목}
//   ■ 보낸 사람: #{보낸사람}
//
//   '열기'를 누르면 재경솔루션에서 바로 확인할 수 있습니다.
// 버튼: 웹링크, 이름 "열기", 모바일·PC 링크 https://jeakyung.com/groupware/#{경로}
import { all, batch, stmt, uuid } from './db.js';
import { sendPushToUsers } from './webpush.js';
import { sendKakaoToUsers } from './kakaoMemo.js';

const API = 'https://api.solapi.com/messages/v4/send-many/detail';
const NAME = "COALESCE(NULLIF(p.preferred_name,''),NULLIF(p.full_name,''),p.name)";

const templateId = (env) => env?.SOLAPI_TEMPLATE_NOTIFY || env?.SOLAPI_TEMPLATE_APPROVAL;
export function alimtalkConfigured(env) {
  return Boolean(env?.SOLAPI_API_KEY && env?.SOLAPI_API_SECRET && env?.SOLAPI_PFID && templateId(env));
}

export function normalizePhone(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  if (/^8210\d{8}$/.test(d)) return `0${d.slice(2)}`;
  return /^01[016789]\d{7,8}$/.test(d) ? d : null;
}

async function authHeader(env) {
  const date = new Date().toISOString();
  const salt = crypto.randomUUID().replace(/-/g, '');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SOLAPI_API_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(date + salt));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `HMAC-SHA256 apiKey=${env.SOLAPI_API_KEY}, date=${date}, salt=${salt}, signature=${hex}`;
}

const cut = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return [...t].length > n ? `${[...t].slice(0, n - 1).join('')}…` : t; };

// recipients: [{ phone, name, guide? }]  msg: { kind, guide, title, sender, path }
export async function sendAlimtalk(env, recipients, msg) {
  if (!alimtalkConfigured(env)) return { skipped: 'not_configured', count: 0 };
  const seen = new Set();
  const messages = [];
  for (const r of recipients) {
    const to = normalizePhone(r.phone);
    if (!to || seen.has(to)) continue;
    seen.add(to);
    const m = {
      to,
      kakaoOptions: {
        pfId: env.SOLAPI_PFID,
        templateId: templateId(env),
        disableSms: !env.SOLAPI_SENDER,
        variables: {
          '#{구분}': cut(msg.kind, 12),
          '#{이름}': cut(r.name || '담당자', 20),
          '#{안내}': cut(r.guide || msg.guide, 60),
          '#{제목}': cut(msg.title || '(제목 없음)', 50),
          '#{보낸사람}': cut(msg.sender || '-', 30),
          '#{경로}': String(msg.path || 'dashboard').replace(/^\/+/, ''),
        },
      },
    };
    if (env.SOLAPI_SENDER) m.from = String(env.SOLAPI_SENDER).replace(/\D/g, '');
    messages.push(m);
  }
  if (!messages.length) return { skipped: 'no_phone', count: 0 };
  const out = { ok: true, count: 0, failed: 0 };
  for (let i = 0; i < messages.length; i += 500) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: await authHeader(env) },
      body: JSON.stringify({ messages: messages.slice(i, i + 500) }),
    });
    const text = await res.text();
    if (!res.ok) return { error: `${res.status} ${text.slice(0, 300)}`, count: out.count };
    let body = null;
    try { body = JSON.parse(text); } catch { /* 무시 */ }
    out.count += Math.min(500, messages.length - i);
    out.failed += body?.failedMessageList?.length ?? 0;
  }
  return out;
}

// 받는 사람 정보(이름·휴대폰). 승인된 재직자만.
async function people(env, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    out.push(...await all(env, `SELECT p.id, ${NAME} AS name, COALESCE(NULLIF(p.mobile_phone,''),p.phone) AS phone FROM profiles p
      WHERE p.membership_status='approved' AND p.employment_status<>'resigned' AND p.id IN (${part.map(() => '?').join(',')})`, ...part));
  }
  return out;
}

// 같은 곳(예: 같은 대화방)에서 throttleMin 분 안에 이미 보낸 사람은 뺀다. audit_logs(target_type='alimtalk') 를 기록장으로 쓴다.
async function notRecent(env, channel, ref, ids, minutes) {
  if (!minutes || !ids.length) return ids;
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  const keep = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const keys = part.map((id) => `${channel}:${ref}:${id}`);
    const rows = await all(env, `SELECT target_id FROM audit_logs WHERE target_type='alimtalk' AND target_id IN (${keys.map(() => '?').join(',')}) AND created_at>?`, ...keys, since);
    const hit = new Set(rows.map((r) => r.target_id));
    keep.push(...part.filter((id, j) => !hit.has(keys[j])));
  }
  return keep;
}

// 한 번에: 대상 확인 → (중복 억제) → 휴대폰 웹 푸시 + 알림톡(설정돼 있으면) → 기록. 실패해도 예외를 밖으로 던지지 않는다.
// opts: { userIds, guides?(Map id→안내), kind, guide, title, sender, path, channel, ref, throttleMin, actorId }
export async function alimtalkNotify(env, opts) {
  try {
    const ids = [...new Set((opts.userIds ?? []).filter(Boolean))];
    if (!ids.length) return { count: 0 };
    const target = await notRecent(env, opts.channel, opts.ref, ids, opts.throttleMin);
    if (!target.length) return { skipped: 'throttled', count: 0 };
    const url = `/groupware/${String(opts.path || 'dashboard').replace(/^\/+/, '')}`;
    const line2 = [cut(opts.title || '(제목 없음)', 50), opts.sender ? cut(opts.sender, 20) : ''].filter(Boolean).join(' · ');
    const push = await sendPushToUsers(env, target, (uid) => ({
      title: `재경솔루션 · ${opts.kind}`,
      body: `${cut(opts.guides?.get(uid) || opts.guide, 60)}\n${line2}`,
      url, tag: `${opts.channel}:${opts.ref}`,
    })).catch((e) => ({ delivered: new Set(), error: String(e?.message ?? e) }));
    const kakao = await sendKakaoToUsers(env, target, (uid) => `[재경솔루션] ${opts.kind}\n${cut(opts.guides?.get(uid) || opts.guide, 60)}\n\n■ ${line2}`,
      `https://jeakyung.com${url}`).catch((e) => ({ delivered: new Set(), error: String(e?.message ?? e) }));
    let talk = { skipped: 'not_configured', count: 0 };
    let rows = [];
    if (alimtalkConfigured(env)) {
      rows = await people(env, target);
      talk = await sendAlimtalk(env, rows.map((r) => ({ phone: r.phone, name: r.name, guide: opts.guides?.get(r.id) })), opts);
    }
    const reached = new Set([...push.delivered, ...kakao.delivered]);
    if (talk.ok) for (const r of rows) if (normalizePhone(r.phone)) reached.add(r.id);
    const S = (sql, ...a) => stmt(env, sql, ...a);
    const logs = [S('INSERT INTO audit_logs (id,actor_user_id,action,target_type,target_id,metadata) VALUES (?,?,?,?,?,?)',
      uuid(), opts.actorId ?? null, `notify.${opts.channel}`, `notify_${opts.channel}`, String(opts.ref ?? ''),
      JSON.stringify({ kind: opts.kind, title: cut(opts.title, 50), targets: target.length, push: { sent: push.sent ?? 0, failed: push.failed ?? 0, devices: push.devices ?? 0, error: push.error }, kakao: { sent: kakao.sent ?? 0, linked: kakao.linked ?? 0, error: kakao.error }, alimtalk: talk, reached: reached.size }))];
    if (opts.throttleMin) {
      for (const id of reached) logs.push(S('INSERT INTO audit_logs (id,actor_user_id,action,target_type,target_id,metadata) VALUES (?,?,?,?,?,?)',
        uuid(), opts.actorId ?? null, 'notify.sent', 'alimtalk', `${opts.channel}:${opts.ref}:${id}`, '{}'));
    }
    await batch(env, logs);
    return { push: push.sent ?? 0, kakao: kakao.sent ?? 0, alimtalk: talk.count ?? 0, reached: reached.size };
  } catch (e) {
    console.error('notify failed', e?.message ?? e);
    return { error: String(e?.message ?? e) };
  }
}
