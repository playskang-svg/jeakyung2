// 실시간 도메인: 접속 현황(touch_presence 등), WebSocket 허브(/api/gw/ws/hub). 메신저(재경톡)는 chat.js.
import { rpc } from '../lib/rpc.js';
import { fail } from '../lib/http.js';
import { all, first, nowIso, placeholders } from '../lib/db.js';
import { requireMember, requireRole, getEffectiveRole, sha256Hex } from '../lib/auth.js';
import { hubStub, onlineUserIds } from '../do/hub-client.js';
import { touchPresenceRow, ONLINE_WINDOW_MS } from '../do/presence-db.js';
import { register as registerChat } from './chat.js';

// 표시 이름: 원본 get_online_profiles 와 같은 우선순위(preferred_name → full_name → name).
const DISPLAY = "COALESCE(NULLIF(p.preferred_name,''), NULLIF(p.full_name,''), p.name)";

// WebSocket 토큰: 브라우저는 헤더를 못 붙이므로 Sec-WebSocket-Protocol "gw.v1, tk.<token>" 로 받는다(쿼리스트링 ?token= 도 허용).
function wsToken(request, url) {
  const proto = (request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map((s) => s.trim());
  const tk = proto.find((p) => p.startsWith('tk.'));
  return tk ? tk.slice(3) : url.searchParams.get('token') || '';
}

async function wsUpgrade(ctx) {
  const { request, env, url } = ctx;
  if (request.headers.get('Upgrade') !== 'websocket') fail(426, 'WebSocket 연결이 필요합니다.', 'upgrade_required');
  const token = wsToken(request, url);
  if (!token) fail(401, '로그인이 필요합니다.', 'not_authenticated');
  const row = await first(env,
    `SELECT u.id, ${DISPLAY} AS name, d.name AS dept FROM sessions s JOIN users u ON u.id=s.user_id
       LEFT JOIN profiles p ON p.id=u.id LEFT JOIN departments d ON d.id=p.department_id
      WHERE s.token_hash=? AND s.expires_at>?`, await sha256Hex(token), nowIso());
  if (!row) fail(401, '로그인이 필요합니다.', 'not_authenticated');
  if (!(await getEffectiveRole(env, row.id))) fail(403, '승인된 직원만 사용할 수 있습니다.', 'forbidden');

  // 접속 기록(2분 이내 반복이면 읽기만 한다). 실패해도 연결은 막지 않는다.
  ctx.execCtx?.waitUntil(touchPresenceRow(env, row.id, request.headers.get('User-Agent')).catch(() => {}));

  // 클라이언트가 보낸 X-Gw-* 는 전부 버리고 서버가 확인한 값으로 새로 만든다.
  const h = new Headers();
  for (const k of ['Upgrade', 'Connection', 'Sec-WebSocket-Key', 'Sec-WebSocket-Version']) {
    const v = request.headers.get(k); if (v) h.set(k, v);
  }
  h.set('Sec-WebSocket-Protocol', 'gw.v1');
  h.set('X-Gw-Uid', row.id);
  h.set('X-Gw-Name', encodeURIComponent(row.name || row.id.slice(0, 8)));
  h.set('X-Gw-Dept', encodeURIComponent(row.dept || ''));
  return hubStub(env).fetch('https://hub/ws', { headers: h });
}

export function register(router) {
  router.add('GET', '/api/gw/ws/hub', wsUpgrade);

  registerChat(router); // 재경톡(대화방·첨부)은 chat.js

  // ----- 접속 현황 -----
  rpc('touch_presence', async (ctx, p) => {
    const { user } = await requireMember(ctx);
    await touchPresenceRow(ctx.env, user.id, p.p_user_agent);
    return null;
  });

  rpc('get_online_profiles', async (ctx) => {
    const { user } = await requireMember(ctx);
    const ids = new Set(await onlineUserIds(ctx.env));
    const since = new Date(Date.now() - ONLINE_WINDOW_MS).toISOString();
    // 소켓 없이 하트비트만 보내는 접속(폴백)도 포함한다.
    for (const r of await all(ctx.env, "SELECT id FROM profiles WHERE last_seen_at>? AND membership_status='approved'", since)) ids.add(r.id);
    if (!ids.size) return [];
    const list = [...ids].slice(0, 90);
    const rows = await all(ctx.env,
      `SELECT p.id AS profile_id, ${DISPLAY} AS display_name, d.name AS department_name FROM profiles p
         LEFT JOIN departments d ON d.id=p.department_id
        WHERE p.membership_status='approved' AND p.id IN (${placeholders(list.length)})`, ...list);
    return rows.map((r) => ({ ...r, is_me: r.profile_id === user.id }))
      .sort((a, b) => (b.is_me - a.is_me) || a.display_name.localeCompare(b.display_name, 'ko'));
  });

  // 관리자(원본 is_membership_admin = 승인된 admin/super_admin)
  rpc('get_member_login_summary', async (ctx) => {
    await requireRole(ctx, 'admin');
    const live = new Set(await onlineUserIds(ctx.env));
    const since = Date.now() - ONLINE_WINDOW_MS;
    const rows = await all(ctx.env,
      `SELECT p.id AS profile_id, ${DISPLAY} AS display_name, d.name AS department_name, p.employee_number,
              p.last_seen_at,
              (SELECT MAX(e.signed_in_at) FROM login_events e WHERE e.profile_id=p.id) AS last_signed_in_at
         FROM profiles p LEFT JOIN departments d ON d.id=p.department_id
        WHERE p.membership_status='approved'`);
    return rows.map((r) => {
      const is_online = live.has(r.profile_id) || (!!r.last_seen_at && Date.parse(r.last_seen_at) > since);
      return { ...r, last_seen_at: live.has(r.profile_id) ? nowIso() : r.last_seen_at, is_online };
    }).sort((a, b) => (b.is_online - a.is_online) || String(b.last_seen_at || '').localeCompare(String(a.last_seen_at || ''))
      || a.display_name.localeCompare(b.display_name, 'ko'));
  });

  rpc('get_member_login_events', async (ctx, p) => {
    await requireRole(ctx, 'admin');
    const limit = Math.min(Math.max(parseInt(p.p_limit, 10) || 50, 1), 200);
    return all(ctx.env,
      'SELECT signed_in_at,last_seen_at,user_agent FROM login_events WHERE profile_id=? ORDER BY signed_in_at DESC LIMIT ?',
      String(p.p_profile_id || ''), limit);
  });
}
