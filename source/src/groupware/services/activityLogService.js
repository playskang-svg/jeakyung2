import { requireSupabase } from '../lib/supabase.js';

async function rpc(name, params = {}) {
  const { data, error } = await requireSupabase().rpc(name, params);
  if (error) throw error;
  return data;
}

// 페이지 이동 기록. 실패해도 화면 이동을 막지 않는다.
export function recordPageView(path) {
  return rpc('record_page_view', { p_path: path }).catch(() => null);
}

// 관리자 전용 조회.
export const getActivityLogs = (filters = {}) =>
  rpc('get_activity_logs', {
    p_user_id: filters.userId || null,
    p_kind: filters.kind || null,
    p_query: filters.query || null,
    p_from: filters.from || null,
    p_to: filters.to || null,
    p_limit: filters.limit || 100,
    p_offset: filters.offset || 0,
  });
