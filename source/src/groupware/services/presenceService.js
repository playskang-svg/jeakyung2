import { requireSupabase } from '../lib/supabase.js';
import { ensurePresence, isRealtimeOpen, getPresenceUsers, realtimeUserId } from '../lib/realtime.js';

// 접속 현황.
//
// 로그인한 동안 WebSocket(Durable Object PresenceHub) 하나가 열려 있으면 그것이 곧 "접속 중" 신호다.
// 그래서 AuthContext 의 주기적 touchPresence() 는 소켓이 살아 있으면 서버를 부르지 않는다(요청·D1 쓰기 절약).
// 소켓을 못 열면(네트워크/차단) 예전처럼 하트비트 rpc 로 되돌아간다.
async function rpc(name, params = {}) {
  const { data, error } = await requireSupabase().rpc(name, params);
  if (error) throw error;
  return data;
}

export async function touchPresence() {
  ensurePresence();
  if (isRealtimeOpen()) return;
  return rpc('touch_presence', { p_user_agent: navigator.userAgent?.slice(0, 300) ?? null });
}

export async function getOnlineProfiles() {
  ensurePresence();
  const users = await getPresenceUsers();
  if (users) {
    const me = realtimeUserId();
    return users
      .map((u) => ({ profile_id: u.user_id, display_name: u.name, department_name: u.department || null, is_me: u.user_id === me }))
      .sort((a, b) => (b.is_me - a.is_me) || a.display_name.localeCompare(b.display_name, 'ko'));
  }
  return (await rpc('get_online_profiles')) ?? [];
}

// 관리자 전용.
export const getMemberLoginSummary = () => rpc('get_member_login_summary').then((rows) => rows ?? []);
export const getMemberLoginEvents = (profileId, limit = 50) =>
  rpc('get_member_login_events', { p_profile_id: profileId, p_limit: limit }).then((rows) => rows ?? []);
