// 휴대폰 웹 푸시 구독 관리. 화면(PushSetup·내 정보)이 쓴다.
import { fail } from '../lib/http.js';
import { first, run, all, nowIso } from '../lib/db.js';
import { requireMember, requireRole } from '../lib/auth.js';
import { ensurePushTables, getVapid, sendPushToUsers } from '../lib/webpush.js';
import { ensureKakaoTables } from '../lib/kakaoMemo.js';

const MAX_DEVICES = 10;

export function register(router) {
  const P = '/api/gw/push';

  router.add('GET', `${P}/key`, async (ctx) => {
    await requireMember(ctx);
    return { publicKey: (await getVapid(ctx.env)).publicKey };
  });

  router.add('GET', `${P}/status`, async (ctx) => {
    const { user } = await requireMember(ctx);
    await ensurePushTables(ctx.env);
    const rows = await all(ctx.env, 'SELECT endpoint, user_agent, created_at, last_ok_at FROM push_subscriptions WHERE user_id=? ORDER BY created_at DESC', user.id);
    return { devices: rows.length, endpoints: rows.map((r) => r.endpoint) };
  });

  router.add('POST', `${P}/subscribe`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const body = await ctx.body();
    const sub = body.subscription ?? body;
    const endpoint = String(sub?.endpoint ?? '');
    const p256dh = String(sub?.keys?.p256dh ?? '');
    const auth = String(sub?.keys?.auth ?? '');
    let url;
    try { url = new URL(endpoint); } catch { fail(400, '구독 정보가 올바르지 않습니다.', 'invalid_subscription'); }
    if (url.protocol !== 'https:' || endpoint.length > 1000 || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) fail(400, '구독 정보가 올바르지 않습니다.', 'invalid_subscription');
    await ensurePushTables(ctx.env);
    const ua = (ctx.request.headers.get('user-agent') || '').slice(0, 300);
    await run(ctx.env, `INSERT INTO push_subscriptions (endpoint,user_id,p256dh,auth,user_agent,created_at,fail_count) VALUES (?,?,?,?,?,?,0)
      ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, user_agent=excluded.user_agent, fail_count=0`,
    endpoint, user.id, p256dh, auth, ua, nowIso());
    // 한 사람 기기가 너무 많으면 오래된 것부터 정리.
    await run(ctx.env, `DELETE FROM push_subscriptions WHERE user_id=? AND endpoint NOT IN (
      SELECT endpoint FROM push_subscriptions WHERE user_id=? ORDER BY created_at DESC LIMIT ${MAX_DEVICES})`, user.id, user.id);
    const n = await first(ctx.env, 'SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id=?', user.id);
    return { ok: true, devices: n?.n ?? 1 };
  });

  // 서비스 워커가 구독이 바뀌었을 때 부른다(로그인 토큰 없음): 옛 구독 주소를 아는 경우에만 새 주소로 바꾼다.
  router.add('POST', `${P}/renew`, async (ctx) => {
    const body = await ctx.body();
    const sub = body.subscription ?? {};
    const endpoint = String(sub.endpoint ?? '');
    if (!/^https:\/\//.test(endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) fail(400, '구독 정보가 올바르지 않습니다.', 'invalid_subscription');
    await ensurePushTables(ctx.env);
    await run(ctx.env, 'UPDATE push_subscriptions SET endpoint=?, p256dh=?, auth=?, fail_count=0 WHERE endpoint=?',
      endpoint, String(sub.keys.p256dh), String(sub.keys.auth), String(body.old_endpoint ?? ''));
    return { ok: true };
  });

  router.add('POST', `${P}/unsubscribe`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const body = await ctx.body();
    await ensurePushTables(ctx.env);
    await run(ctx.env, 'DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?', user.id, String(body.endpoint ?? ''));
    return { ok: true };
  });

  // 관리자: 직원별 알림 켜짐(등록 기기 수)·마지막 성공 시각.
  router.add('GET', `${P}/overview`, async (ctx) => {
    await requireRole(ctx, 'admin');
    await ensurePushTables(ctx.env);
    await ensureKakaoTables(ctx.env);
    return all(ctx.env, `SELECT p.id, EXISTS (SELECT 1 FROM kakao_links k WHERE k.user_id=p.id) AS kakao, COALESCE(NULLIF(p.preferred_name,''),NULLIF(p.full_name,''),p.name) AS name,
        (SELECT COUNT(*) FROM push_subscriptions s WHERE s.user_id=p.id) AS devices,
        (SELECT MAX(s.last_ok_at) FROM push_subscriptions s WHERE s.user_id=p.id) AS last_ok_at,
        (SELECT GROUP_CONCAT(substr(s.user_agent,1,60),' | ') FROM push_subscriptions s WHERE s.user_id=p.id) AS agents
      FROM profiles p WHERE p.membership_status='approved' AND p.employment_status<>'resigned' ORDER BY name`);
  });

  router.add('POST', `${P}/test`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const r = await sendPushToUsers(ctx.env, [user.id], () => ({
      title: '재경솔루션 · 알림 시험',
      body: '휴대폰 알림이 잘 연결되었습니다. 누르면 재경솔루션이 열립니다.',
      url: '/groupware/dashboard', tag: 'push-test',
    }));
    return { sent: r.sent, failed: r.failed, devices: r.devices ?? 0 };
  });
}
