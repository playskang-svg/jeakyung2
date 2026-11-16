import { requireSupabase } from '../lib/supabase.js';

// 조직도용 전체 직원(승인된 재직자, 부서·직급 순).
export async function getEmployeeDirectory() {
  const { data, error } = await requireSupabase().rpc('get_employee_directory');
  if (error) throw error;
  return data ?? [];
}

// 이름·부서·직급·직책으로 직원을 찾는다(최대 8명). 빈 검색어는 빈 목록.
export async function searchEmployees(query) {
  const { data, error } = await requireSupabase().rpc('search_employee_directory', { p_query: query });
  if (error) throw error;
  return data ?? [];
}
