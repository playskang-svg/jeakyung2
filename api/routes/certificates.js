// 증명서 발급(재직증명서). 본인 인사 정보(사번·소속·직위·입사일)는 프로필에서 읽고,
// 회사 정보(유한회사 재경로지스·유한회사 재경물류)와 회사별 대표이사 직인은 certificate_settings 에서 읽는다.
// 발급할 때 회사를 고르고, 문서번호를 매겨 대장에 남긴다.
// 생년월일·주소는 프로필에 없어 화면에서 그때그때 적고, 대장에는 저장하지 않는다.
import { rpc } from '../lib/rpc.js';
import { all, first, run, uuid, nowIso, batch, stmt, parseJson } from '../lib/db.js';
import { requireMember, requireRole, roleAtLeast, audit } from '../lib/auth.js';
import { bad, seoulDate } from '../lib/portalUtil.js';
import { fail } from '../lib/http.js';

const TEXT_KEYS = ['company_name', 'ceo_name', 'company_address', 'business_no', 'company_phone'];
const MAX_SEAL_CHARS = 600_000;
const SEAL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

// 회사 목록 + 회사별 직인. 직인은 승인된 직원에게만 내려간다.
async function readCompanies(env) {
  const rows = await all(env, "SELECT key, value FROM certificate_settings WHERE key='companies' OR key LIKE 'seal:%'");
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const list = parseJson(map.companies, []);
  return (Array.isArray(list) ? list : []).map((c) => ({
    id: String(c.id),
    ...Object.fromEntries(TEXT_KEYS.map((k) => [k, c[k] ?? ''])),
    seal: map[`seal:${c.id}`] || null,
  }));
}

async function myProfile(env, userId) {
  return first(env,
    `SELECT p.id, COALESCE(NULLIF(p.full_name,''), p.name) AS full_name, p.employee_number, p.hire_date, p.employment_status,
            d.name AS department_name, ps.name AS position_name, jt.name AS job_title_name
       FROM profiles p
       LEFT JOIN departments d ON d.id = p.department_id
       LEFT JOIN positions ps ON ps.id = p.position_id
       LEFT JOIN job_titles jt ON jt.id = p.job_title_id
      WHERE p.id = ?`, userId);
}

const upsert = (env, key, value, now, userId) => stmt(env,
  `INSERT INTO certificate_settings (key, value, updated_at, updated_by) VALUES (?,?,?,?)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
  key, value, now, userId);

export function register() {
  rpc('get_my_certificate_context', async (ctx) => {
    const { user, role } = await requireMember(ctx);
    const [profile, companies, issues] = await Promise.all([
      myProfile(ctx.env, user.id),
      readCompanies(ctx.env),
      all(ctx.env, 'SELECT doc_no, cert_type, company_id, purpose, submit_to, issued_at FROM certificate_issues WHERE user_id=? ORDER BY issued_at DESC LIMIT 10', user.id),
    ]);
    return { profile, companies, issues, can_manage: roleAtLeast(role, 'admin'), today: seoulDate() };
  });

  rpc('issue_certificate', async (ctx, p) => {
    const { user } = await requireMember(ctx);
    const type = String(p?.p_type ?? 'employment');
    if (!['employment', 'appointment'].includes(type)) bad('지원하지 않는 증명서입니다.', 'invalid_certificate_type');
    const profile = await myProfile(ctx.env, user.id);
    if (!profile || profile.employment_status === 'resigned') fail(403, '재직 중인 직원만 발급할 수 있습니다.', 'forbidden');
    if (!profile.hire_date) bad('입사일이 등록되어 있지 않습니다. 관리자에게 입사일 등록을 요청해 주세요.', 'hire_date_missing');
    const companies = await readCompanies(ctx.env);
    const company = companies.find((c) => c.id === String(p?.p_company_id ?? '')) ?? (p?.p_company_id ? null : companies[0]);
    if (!company) bad('회사를 골라 주세요.', 'invalid_company');
    const purpose = clip(p?.p_purpose, 60);
    const submitTo = clip(p?.p_submit_to, 60);
    const today = seoulDate();
    const year = today.slice(0, 4);
    const snapshot = JSON.stringify({
      full_name: profile.full_name, employee_number: profile.employee_number, department_name: profile.department_name,
      position_name: profile.position_name, job_title_name: profile.job_title_name, hire_date: profile.hire_date,
      issue_date: today, company_name: company.company_name, ceo_name: company.ceo_name,
    });
    const row = await first(ctx.env, 'SELECT COUNT(*) AS n FROM certificate_issues WHERE doc_no LIKE ?', `JK-${year}-%`);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const docNo = `JK-${year}-${String((row?.n ?? 0) + 1 + attempt).padStart(4, '0')}`;
      try {
        const issuedAt = nowIso();
        await run(ctx.env,
          'INSERT INTO certificate_issues (id, doc_no, user_id, cert_type, company_id, purpose, submit_to, snapshot, issued_at) VALUES (?,?,?,?,?,?,?,?,?)',
          uuid(), docNo, user.id, type, company.id, purpose || null, submitTo || null, snapshot, issuedAt);
        return { doc_no: docNo, issued_at: issuedAt, issue_date: today, company_id: company.id };
      } catch (e) {
        if (!String(e?.message || e).includes('UNIQUE')) throw e;
      }
    }
    return fail(409, '문서번호를 매기지 못했습니다. 다시 시도해 주세요.', 'doc_no_conflict');
  });

  // p_company: {id, company_name, ...}, p_seal: undefined(그대로) | null(지움) | data: 주소
  rpc('save_certificate_company', async (ctx, p) => {
    const { user } = await requireRole(ctx, 'admin');
    const given = p?.p_company ?? {};
    const companies = await readCompanies(ctx.env);
    const index = companies.findIndex((c) => c.id === String(given.id ?? ''));
    if (index < 0) bad('회사를 찾을 수 없습니다.', 'invalid_company');
    const before = companies[index];
    const next = { id: before.id, ...Object.fromEntries(TEXT_KEYS.map((k) => [k, given[k] === undefined ? before[k] : clip(given[k], 200)])) };
    if (!next.company_name) bad('회사명을 적어 주세요.', 'invalid_company');
    const list = companies.map((c, i) => (i === index ? next : Object.fromEntries([['id', c.id], ...TEXT_KEYS.map((k) => [k, c[k]])])));
    const now = nowIso();
    const writes = [upsert(ctx.env, 'companies', JSON.stringify(list), now, user.id)];
    if (p?.p_seal !== undefined) {
      const seal = p.p_seal === null ? null : String(p.p_seal);
      if (seal && (!SEAL_RE.test(seal) || seal.length > MAX_SEAL_CHARS)) bad('직인 이미지는 PNG·JPG·WEBP 400KB 이하만 올릴 수 있습니다.', 'invalid_seal_image');
      writes.push(upsert(ctx.env, `seal:${next.id}`, seal, now, user.id));
    }
    await batch(ctx.env, writes);
    const { seal: _seal, ...beforeText } = before;
    await audit(ctx.env, user.id, 'certificate.company.updated', 'certificate_company', next.id, beforeText, next, { seal_changed: p?.p_seal !== undefined });
    return readCompanies(ctx.env);
  });

  rpc('get_certificate_issue_log', async (ctx, p) => {
    await requireRole(ctx, 'admin');
    const limit = Math.min(Math.max(Number(p?.p_limit) || 50, 1), 200);
    return all(ctx.env,
      `SELECT i.doc_no, i.cert_type, i.company_id, i.purpose, i.submit_to, i.issued_at, json_extract(i.snapshot,'$.company_name') AS company_name,
              COALESCE(NULLIF(pr.full_name,''), pr.name) AS full_name
         FROM certificate_issues i LEFT JOIN profiles pr ON pr.id = i.user_id ORDER BY i.issued_at DESC LIMIT ?`, limit);
  });
}
