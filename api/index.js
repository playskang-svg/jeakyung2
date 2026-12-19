// /api/gw/* 진입점. worker.js 가 이 경로를 여기로 넘긴다.
// 도메인 모듈은 routes/*.js 에서 router.add(...) 또는 rpc(name, fn) 으로 등록한다.
import { createRouter } from './lib/router.js';
import { json, HttpError } from './lib/http.js';
import { getRpc } from './lib/rpc.js';
import { currentUser } from './lib/auth.js';

import { register as registerAuth } from './routes/auth.js';
import { register as registerIdentity } from './routes/identity.js';
import { register as registerBoards } from './routes/boards.js';
import { register as registerApproval } from './routes/approval.js';
import { register as registerPortal } from './routes/portal.js';
import { register as registerRealtime } from './routes/realtime.js';
import { register as registerMail } from './routes/mail.js';
import { register as registerWebmail } from './routes/webmail.js';
import { register as registerWebmailAddressbook } from './routes/webmailAddressbook.js';
import { register as registerCertificates } from './routes/certificates.js';
import { register as registerPush } from './routes/push.js';
import { register as registerKakao } from './routes/kakao.js';
import { register as registerHotline } from './routes/hotline.js';
import { register as registerActivity } from './routes/activity.js';
import { logApiActivity } from './lib/activityLog.js';

const router = createRouter();
[registerAuth, registerIdentity, registerBoards, registerApproval, registerPortal, registerRealtime, registerMail, registerWebmail, registerWebmailAddressbook, registerCertificates, registerPush, registerKakao, registerHotline, registerActivity]
  .forEach((register) => register(router));

// rpc 호환 엔드포인트: 프론트의 supabase.rpc(name, params) 가 그대로 여기로 온다.
router.add('POST', '/api/gw/rpc/:name', async (ctx) => {
  const fn = getRpc(ctx.params.name);
  if (!fn) throw new HttpError(404, `알 수 없는 함수: ${ctx.params.name}`, 'rpc_not_found');
  return json({ data: (await fn(ctx, await ctx.body())) ?? null });
});

export async function handleApi(request, env, execCtx) {
  const url = new URL(request.url);
  const found = router.match(request.method, url.pathname);
  if (!found) return json({ error: { message: '없는 경로입니다.', code: 'not_found' } }, 404);

  let parsedBody;
  const ctx = {
    request, env, execCtx, url,
    params: found.params,
    query: Object.fromEntries(url.searchParams),
    // body() 는 JSON 본문을 한 번만 파싱해 캐시한다. 본문이 없으면 {}.
    async body() {
      if (parsedBody === undefined) {
        try { parsedBody = await request.json(); } catch { parsedBody = {}; }
      }
      return parsedBody ?? {};
    },
    user: () => currentUser(ctx),
  };

  try {
    const res = await found.handler(ctx);
    const response = res instanceof Response ? res : json({ data: res ?? null });
    // 활동 로그: 성공한 업무 행동만 중앙에서 기록한다. 응답을 늦추지 않게 뒤로 미룬다.
    if (execCtx?.waitUntil) execCtx.waitUntil(logApiActivity(ctx, response.clone()));
    else logApiActivity(ctx, response.clone()).catch(() => {});
    return response;
  } catch (e) {
    if (e instanceof HttpError) return json({ error: { message: e.message, code: e.code } }, e.status);
    console.error('api error', e?.stack || e);
    return json({ error: { message: '서버 오류가 발생했습니다.', code: 'internal' } }, 500);
  }
}
