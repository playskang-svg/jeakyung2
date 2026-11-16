// portal: 직원 검색(상단 검색창의 직원 자동완성 + 정보 팝업). 승인된 재직 직원이면 누구나 이름·부서·직급·직책으로 찾는다.
// 인사 정보(사번·입사일·권한·재직 상태 이력)는 내보내지 않고 연락·소개에 필요한 값만 돌려준다.
import { rpc } from '../lib/rpc.js';
import { all } from '../lib/db.js';
import { requireMember } from '../lib/auth.js';
import { PROFILE_SELECT } from '../lib/identity.js';

const MAX_RESULTS = 8;
const MAX_QUERY_CHARS = 40;

const toPerson = (r) => ({
  id: r.id,
  display_name: r.preferred_name || r.full_name || r.name,
  full_name: r.full_name || r.name,
  department_id: r.department_id,
  department_name: r.department_name,
  position_name: r.position_name,
  job_title_name: r.job_title_name,
  company_email: r.company_email,
  mobile_phone: r.mobile_phone,
  office_phone: r.office_phone,
  extension_number: r.extension_number,
  work_location: r.work_location,
  introduction: r.introduction,
  profile_photo_path: r.profile_photo_path,
});

export function registerDirectory() {
  // 조직도 화면용 전체 직원(승인된 재직자). 부서·직급 순서대로 준다.
  rpc('get_employee_directory', async (ctx) => {
    await requireMember(ctx);
    const rows = await all(ctx.env,
      `${PROFILE_SELECT}
        WHERE p.membership_status='approved' AND p.employment_status<>'resigned'
        ORDER BY d.sort_order, d.name, pos.sort_order, p.full_name`);
    return rows.map(toPerson);
  });

  rpc('search_employee_directory', async (ctx, p) => {
    await requireMember(ctx);
    const text = String(p?.p_query ?? '').trim().slice(0, MAX_QUERY_CHARS);
    if (!text) return [];
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await all(ctx.env,
      `${PROFILE_SELECT}
        WHERE p.membership_status='approved' AND p.employment_status<>'resigned'
          AND (p.full_name LIKE ?1 ESCAPE '\\' OR p.preferred_name LIKE ?1 ESCAPE '\\'
               OR d.name LIKE ?1 ESCAPE '\\' OR pos.name LIKE ?1 ESCAPE '\\' OR jt.name LIKE ?1 ESCAPE '\\')
        ORDER BY (p.full_name LIKE ?2 ESCAPE '\\' OR p.preferred_name LIKE ?2 ESCAPE '\\') DESC, p.full_name
        LIMIT ?3`, like, `${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, MAX_RESULTS);
    return rows.map(toPerson);
  });
}
