// 카카오 알림톡 발송 (솔라피 SOLAPI API v4).
// 비밀값(wrangler secret): SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_PFID(카카오 채널 발신프로필 ID),
//   SOLAPI_TEMPLATE_APPROVAL(검수 통과한 결재 알림 템플릿 ID), SOLAPI_SENDER(문자 대체발송용 등록 발신번호, 선택).
// 값이 하나라도 없으면 보내지 않고 { skipped } 를 돌려준다(그룹웨어 기능은 그대로 동작).
//
// 템플릿 본문(솔라피에 이 문구 그대로 등록, #{} 는 변수):
//   [재경솔루션 전자결재]
//   #{이름}님, #{구분} 문서가 등록되었습니다.
//
//   ■ 제목: #{제목}
//   ■ 기안자: #{기안자}
//   ■ 기안일: #{기안일}
//
//   아래 버튼을 눌러 문서를 확인해 주세요.
//   버튼(웹링크) "문서 확인": https://jeakyung.com/groupware/approval/documents/#{문서ID}

const API = 'https://api.solapi.com/messages/v4/send-many/detail';

export function alimtalkConfigured(env) {
  return Boolean(env?.SOLAPI_API_KEY && env?.SOLAPI_API_SECRET && env?.SOLAPI_PFID && env?.SOLAPI_TEMPLATE_APPROVAL);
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

const cut = (s, n) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// recipients: [{ phone, name, kind }]  kind = '결재 요청' | '결재 예정' | '참조'
// doc: { id, title, drafter_name, submitted_at }
export async function sendApprovalAlimtalk(env, recipients, doc) {
  if (!alimtalkConfigured(env)) return { skipped: 'not_configured', count: 0 };
  const seen = new Set();
  const day = new Date(doc.submitted_at || Date.now()).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' });
  const messages = [];
  for (const r of recipients) {
    const to = normalizePhone(r.phone);
    if (!to || seen.has(to)) continue;
    seen.add(to);
    const m = {
      to,
      kakaoOptions: {
        pfId: env.SOLAPI_PFID,
        templateId: env.SOLAPI_TEMPLATE_APPROVAL,
        disableSms: !env.SOLAPI_SENDER,
        variables: {
          '#{이름}': cut(r.name || '담당자', 20),
          '#{구분}': r.kind,
          '#{제목}': cut(doc.title, 60),
          '#{기안자}': cut(doc.drafter_name || '-', 20),
          '#{기안일}': day,
          '#{문서ID}': doc.id,
        },
      },
    };
    if (env.SOLAPI_SENDER) m.from = String(env.SOLAPI_SENDER).replace(/\D/g, '');
    messages.push(m);
  }
  if (!messages.length) return { skipped: 'no_phone', count: 0 };
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: await authHeader(env) },
    body: JSON.stringify({ messages }),
  });
  const text = await res.text();
  if (!res.ok) return { error: `${res.status} ${text.slice(0, 300)}`, count: messages.length };
  let body = null;
  try { body = JSON.parse(text); } catch { /* 무시 */ }
  return { ok: true, count: messages.length, groupId: body?.groupInfo?._id ?? body?.groupId ?? null, failed: body?.failedMessageList?.length ?? 0 };
}
