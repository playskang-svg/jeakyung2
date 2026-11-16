// 접속 이력 D1 쓰기. Worker(rpc/WS 접속)와 Durable Object(소켓 종료)가 함께 쓴다.
// 무료 플랜 쓰기 한도(하루 10만 행) 때문에 THROTTLE_MS 이내 반복 호출은 읽기 1회만 하고 끝낸다.
import { first, batch, stmt, uuid } from '../lib/db.js';

export const THROTTLE_MS = 120_000;      // 같은 사용자의 D1 갱신 최소 간격
export const ONLINE_WINDOW_MS = 300_000; // 소켓 없이 하트비트만 있을 때 "접속 중"으로 보는 기간(3분→5분: 쓰기 간격 반영)
const SAME_VISIT_MS = 12 * 60_000;       // 이보다 오래 끊겼으면 새 로그인 이력 한 줄

export async function touchPresenceRow(env, userId, userAgent = null, force = false) {
  const now = Date.now();
  const cur = await first(env, 'SELECT last_seen_at FROM profiles WHERE id=?', userId);
  if (!cur) return false;
  if (!force && cur.last_seen_at && now - Date.parse(cur.last_seen_at) < THROTTLE_MS) return false;
  const iso = new Date(now).toISOString();
  const last = await first(env, 'SELECT id,last_seen_at FROM login_events WHERE profile_id=? ORDER BY signed_in_at DESC LIMIT 1', userId);
  const visit = last && now - Date.parse(last.last_seen_at) < SAME_VISIT_MS
    ? stmt(env, 'UPDATE login_events SET last_seen_at=? WHERE id=?', iso, last.id)
    : stmt(env, 'INSERT INTO login_events (id,profile_id,signed_in_at,last_seen_at,user_agent) VALUES (?,?,?,?,?)',
        uuid(), userId, iso, iso, userAgent ? String(userAgent).slice(0, 300) : null);
  await batch(env, [
    stmt(env, 'UPDATE profiles SET last_seen_at=? WHERE id=?', iso, userId),
    visit,
  ]);
  return true;
}
