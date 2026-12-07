import { requireSupabase } from '../lib/supabase.js';

async function rpc(name, params = {}) {
  const { data, error } = await requireSupabase().rpc(name, params);
  if (error) throw error;
  return data;
}

// 증명서 발급 화면에 필요한 값(내 인사 정보·회사 정보·직인·내 발급 이력).
export const getMyCertificateContext = () => rpc('get_my_certificate_context');
// 발급하면 문서번호를 받는다. 생년월일·주소는 보내지 않는다(화면 인쇄에만 쓴다).
export const issueCertificate = ({ type = 'employment', companyId, purpose, submitTo }) => rpc('issue_certificate', { p_type: type, p_company_id: companyId, p_purpose: purpose ?? '', p_submit_to: submitTo ?? '' });
// seal: undefined 면 직인은 그대로, null 이면 지움.
export const saveCertificateCompany = (company, seal) => rpc('save_certificate_company', seal === undefined ? { p_company: company } : { p_company: company, p_seal: seal });
export const getCertificateIssueLog = (limit = 50) => rpc('get_certificate_issue_log', { p_limit: limit });
