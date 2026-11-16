import { fetchBlobUrl } from '../lib/api.js';
import { requireSupabase } from '../lib/supabase.js';

export async function updateMyProfile(values) {
  const { data, error } = await requireSupabase().rpc('update_my_employee_profile', {
    p_preferred_name: values.preferredName || null,
    p_mobile_phone: values.mobilePhone || null,
    p_office_phone: values.officePhone || null,
    p_extension_number: values.extensionNumber || null,
    p_introduction: values.introduction || null,
  });
  if (error) throw error;
  return data;
}

export async function getEmployeeProfileCatalog({ search = '', departmentId = null } = {}) {
  const { data, error } = await requireSupabase().rpc('get_employee_profile_catalog', {
    p_search: search || null,
    p_department_id: departmentId || null,
  });
  if (error) throw error;
  return data ?? { employees: [], recent_changes: [] };
}

export async function updateEmployeeProfile(profile) {
  const { data, error } = await requireSupabase().rpc('update_employee_profile', {
    p_user_id: profile.id,
    p_full_name: profile.fullName,
    p_employee_number: profile.employeeNumber || null,
    p_department_id: profile.departmentId,
    // 직급은 선택이다. 빈 문자열을 그대로 보내면 uuid 로 못 읽는다.
    p_position_id: profile.positionId || null,
    p_job_title_id: profile.jobTitleId,
    p_hire_date: profile.hireDate || null,
    p_company_email: profile.companyEmail || null,
    p_mobile_phone: profile.mobilePhone || null,
    p_office_phone: profile.officePhone || null,
    p_extension_number: profile.extensionNumber || null,
    p_employment_status: profile.employmentStatus,
    p_work_location: profile.workLocation || null,
    p_roles: profile.roles,
    p_preferred_start_role: profile.preferredStartRole,
  });
  if (error) throw error;
  if (data?.ok === false) throw new Error(data.code || 'employee_profile_update_blocked');
  return data;
}

export async function uploadProfilePhoto({ userId, file }) {
  const form = new FormData();
  form.append('user_id', userId);
  form.append('file', file, file.name || 'profile.webp');
  const { data, error } = await requireSupabase().functions.invoke('profile-photo-upload', { body: form });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function uploadSignupProfilePhoto({ userId, uploadToken, file }) {
  const form = new FormData();
  form.append('user_id', userId);
  form.append('signup_token', uploadToken);
  form.append('file', file, file.name || 'profile.webp');
  const client = requireSupabase();
  const { data, error } = await client.functions.invoke('profile-photo-upload', {
    body: form,
    headers: { 'x-signup-photo': 'true' },
  });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}

// 사진은 로그인 확인 뒤에만 내려가므로 토큰을 실어 받아 object URL 로 쓴다(<img> 는 헤더를 못 보낸다). 경로별로 캐시한다.
export async function getProfilePhotoUrl(storagePath) {
  if (!storagePath) return null;
  return fetchBlobUrl(`/profile-photo?path=${encodeURIComponent(storagePath)}`);
}
