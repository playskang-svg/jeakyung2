// Worker 쪽에서 PresenceHub 를 부르는 헬퍼. 다른 도메인(결재 등)은 이것만 import 해서 쓴다.
//   import { notify } from '../do/hub-client.js';
//   ctx.execCtx.waitUntil(notify(ctx.env, userId, notificationRow));          // groupware_notifications INSERT
//   ctx.execCtx.waitUntil(notify(ctx.env, userId, row, { event: 'UPDATE' })); // 변경도 같은 채널로
// 무료 플랜: 연결 중인 사용자에게만 전달되고(미접속이면 그냥 버려짐) D1 쓰기는 없다. 알림 행 저장은 호출한 쪽 몫이다.
export const hubStub = (env) => env.PRESENCE_HUB.get(env.PRESENCE_HUB.idFromName('main'));

export async function pushToUser(env, userId, table, event, rec, old = null) {
  try {
    const res = await hubStub(env).fetch('https://hub/push', {
      method: 'POST', body: JSON.stringify({ userId, table, event, new: rec, old }),
    });
    return (await res.json()).delivered ?? 0;
  } catch (e) { console.error('hub push failed', e?.message); return 0; }
}

export const notify = (env, userId, payload, { event = 'INSERT' } = {}) =>
  pushToUser(env, userId, 'groupware_notifications', event, payload);

export async function onlineUserIds(env) {
  try { return (await (await hubStub(env).fetch('https://hub/online')).json()).map((u) => u.user_id); }
  catch { return []; }
}
