// 카카오톡 '나에게 보내기' 연결(직원별). 화면: 알림 안내 카드·내 프로필.
import { fail } from '../lib/http.js';
import { run, all } from '../lib/db.js';
import { requireMember, requireRole } from '../lib/auth.js';
import {
  ensureKakaoTables, kakaoConfig, saveKakaoConfig, signState, verifyState, redirectUri, exchangeCode, saveLink, sendKakaoToUsers,
} from '../lib/kakaoMemo.js';

export function register(router) {
  const P = '/api/gw/kakao';

  router.add('POST', `${P}/config`, async (ctx) => {
    await requireRole(ctx, 'admin');
    const b = await ctx.body();
    if (!/^[0-9a-f]{32}$/i.test(String(b.client_id || '').trim())) fail(400, 'REST API 키 형식이 아닙니다.', 'invalid_client_id');
    await saveKakaoConfig(ctx.env, b.client_id, b.client_secret);
    return { ok: true };
  });

  router.add('GET', `${P}/status`, async (ctx) => {
    const { user } = await requireMember(ctx);
    await ensureKakaoTables(ctx.env);
    const cfg = await kakaoConfig(ctx.env);
    const rows = await all(ctx.env, 'SELECT last_ok_at, created_at FROM kakao_links WHERE user_id=?', user.id);
    return { configured: Boolean(cfg?.client_id), linked: rows.length > 0, last_ok_at: rows[0]?.last_ok_at ?? null };
  });

  router.add('POST', `${P}/start`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const cfg = await kakaoConfig(ctx.env);
    if (!cfg?.client_id) fail(503, '카카오 알림 설정이 아직 없습니다. 관리자에게 문의하세요.', 'kakao_not_configured');
    const u = new URL('https://kauth.kakao.com/oauth/authorize');
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: cfg.client_id, redirect_uri: redirectUri(ctx.url.origin), state: await signState(ctx.env, user.id), scope: 'talk_message' })) u.searchParams.set(k, v);
    return { url: u.toString() };
  });

  router.add('GET', `${P}/callback`, async (ctx) => {
    const back = (r) => new Response(null, { status: 303, headers: { location: `/groupware/profile?kakao=${r}` } });
    const q = ctx.url.searchParams;
    const uid = await verifyState(ctx.env, q.get('state'));
    if (!uid) return back('expired');
    if (q.get('error') || !q.get('code')) return back('cancel');
    const t = await exchangeCode(ctx.env, ctx.url.origin, q.get('code')).catch(() => ({}));
    if (!t.access_token) { console.error('kakao token', JSON.stringify(t).slice(0, 200)); return back('fail'); }
    if (t.scope && !String(t.scope).includes('talk_message')) return back('noscope');
    await saveLink(ctx.env, uid, t);
    const r = await sendKakaoToUsers(ctx.env, [uid], () => '[재경솔루션] 카카오톡 알림이 연결되었습니다.\n이제 결재·공지·사내레터·재경톡·메일이 오면 여기로 알려 드립니다.', `${ctx.url.origin}/groupware/dashboard`);
    return back(r.sent ? 'ok' : 'sendfail');
  });

  router.add('POST', `${P}/unlink`, async (ctx) => {
    const { user } = await requireMember(ctx);
    await ensureKakaoTables(ctx.env);
    await run(ctx.env, 'DELETE FROM kakao_links WHERE user_id=?', user.id);
    return { ok: true };
  });

  router.add('POST', `${P}/test`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const r = await sendKakaoToUsers(ctx.env, [user.id], () => '[재경솔루션] 알림 시험\n카카오톡 알림이 잘 연결되어 있습니다.', `${ctx.url.origin}/groupware/dashboard`);
    return { sent: r.sent, linked: r.linked };
  });
}
