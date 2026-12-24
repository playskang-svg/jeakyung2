import { useEffect, useMemo, useState } from 'react';
import { getMyCertificateContext, issueCertificate, saveCertificateCompany, getCertificateIssueLog } from '../../services/certificateService.js';

// 증명서 발급. 왼쪽에서 증명서 종류를 고르고 용도·제출처를 적으면, 오른쪽에 A4 양식이 그대로 그려진다.
// '발급 후 인쇄'를 누르면 문서번호를 받아 대장에 남기고 바로 인쇄 창을 연다.
// 사번·소속·직위·입사일은 프로필에서 가져오고(직원이 고칠 수 없다), 생년월일·주소는 필요할 때만 적는다(저장 안 함).
const CERT_TYPES = [
  { key: 'employment', label: '재직증명서', ready: true },
  { key: 'appointment', label: '임명장', ready: true },
  { key: 'career', label: '경력증명서', ready: false },
  { key: 'retirement', label: '퇴직증명서', ready: false },
];

// 임명장 발급 대상. 임명 일자는 기존 직무책임자 선임증(붙임3, 2026-09-18 개정본)의 선임일을 따른다.
const APPOINTEES = [
  {
    key: 'kim-suho', name: '김수호', position: '센터장', role: '안전보건관리책임자',
    roleDetail: '동탄냉장 풀필먼트 안전보건관리책임자', department: 'HL홀딩스(주) 동탄냉장 풀필먼트',
    appointmentDate: '2026-09-15', basis: '산업안전보건법 제15조(안전보건관리책임자)',
  },
  {
    key: 'lee-hyewon', name: '이혜원', position: '과장', role: '관리감독자',
    roleDetail: '관리감독자 — 오전조 · 오후조 전 근무조', department: 'HL홀딩스(주) 동탄냉장 풀필먼트',
    appointmentDate: '2026-10-15', basis: '산업안전보건법 제16조(관리감독자)',
  },
];

const PURPOSES = ['금융기관 제출', '관공서 제출', '비자 발급', '어린이집·학교 제출', '기타'];

const ymd = (value) => {
  if (!value) return '';
  const [y, m, d] = String(value).slice(0, 10).split('-');
  return `${y}년 ${m}월 ${d}일`;
};

// 입사일부터 발급일까지 몇 년 몇 개월인지.
function tenure(hireDate, today) {
  if (!hireDate || !today) return '';
  const [hy, hm, hd] = hireDate.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  let months = (ty - hy) * 12 + (tm - hm) - (td < hd ? 1 : 0);
  if (months < 0) months = 0;
  const y = Math.floor(months / 12); const m = months % 12;
  if (y && m) return `${y}년 ${m}개월`;
  if (y) return `${y}년`;
  return `${m}개월`;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function EmploymentCertificate({ profile, company, form, docNo, issueDate }) {
  const seal = company?.seal;
  const position = profile?.position_name || profile?.job_title_name || '';
  return (
    <div className="gw-cert-paper" aria-label="재직증명서 미리보기">
      <div className="gw-cert-docno">문서번호 : {docNo || '(발급 시 부여)'}</div>
      <h2 className="gw-cert-title">재 직 증 명 서</h2>
      <table className="gw-cert-table">
        <colgroup><col style={{ width: '13%' }} /><col style={{ width: '15%' }} /><col style={{ width: '27%' }} /><col style={{ width: '15%' }} /><col style={{ width: '30%' }} /></colgroup>
        <tbody>
          <tr><th rowSpan={2} className="gw-cert-group">인적<br />사항</th><th>성 명</th><td>{profile?.full_name || ''}</td><th>생년월일</th><td>{form.birthDate ? ymd(form.birthDate) : ''}</td></tr>
          <tr><th>주 소</th><td colSpan={3}>{form.address}</td></tr>
          <tr><th rowSpan={4} className="gw-cert-group">재직<br />사항</th><th>회 사 명</th><td>{company?.company_name}</td><th>사 번</th><td>{profile?.employee_number || ''}</td></tr>
          <tr><th>소 속</th><td>{profile?.department_name || ''}</td><th>직 위</th><td>{position}</td></tr>
          <tr><th>재직기간</th><td colSpan={3}>{profile?.hire_date ? `${ymd(profile.hire_date)} ~ 현재 (${tenure(profile.hire_date, issueDate)})` : '입사일 미등록'}</td></tr>
          <tr><th>회사주소</th><td colSpan={3}>{company?.company_address}</td></tr>
          <tr><th className="gw-cert-group">발급<br />사항</th><th>용 도</th><td>{form.purpose}</td><th>제 출 처</th><td>{form.submitTo}</td></tr>
        </tbody>
      </table>
      <p className="gw-cert-statement">위 사람은 당사에 재직하고 있음을 증명합니다.</p>
      <p className="gw-cert-date">{ymd(issueDate) || ymd(new Date().toISOString().slice(0, 10))}</p>
      <div className="gw-cert-issuer">
        <p className="gw-cert-company">{company?.company_name || '유한회사 재경로지스'}</p>
        {company?.business_no && <p className="gw-cert-small">사업자등록번호 : {company.business_no}</p>}
        <p className="gw-cert-small">{company?.company_address}{company?.company_phone ? ` · ${company.company_phone}` : ''}</p>
        <p className="gw-cert-ceo">
          대표이사&nbsp;&nbsp;<strong>{(company?.ceo_name || '염달성').split('').join(' ')}</strong>
          <span className="gw-cert-in">(인){seal && <img className="gw-cert-seal" src={seal} alt="대표이사 직인" />}</span>
        </p>
      </div>
    </div>
  );
}

function AppointmentCertificate({ appointee, appointmentDate, company, docNo, issueDate }) {
  const seal = company?.seal;
  return (
    <div className="gw-cert-paper" aria-label="임명장 미리보기">
      <div className="gw-cert-docno">문서번호 : {docNo || '(발급 시 부여)'}</div>
      <h2 className="gw-cert-title">임 명 장</h2>
      <table className="gw-cert-table">
        <colgroup><col style={{ width: '13%' }} /><col style={{ width: '15%' }} /><col style={{ width: '27%' }} /><col style={{ width: '15%' }} /><col style={{ width: '30%' }} /></colgroup>
        <tbody>
          <tr><th rowSpan={2} className="gw-cert-group">인적<br />사항</th><th>성 명</th><td>{appointee.name}</td><th>직 위</th><td>{appointee.position}</td></tr>
          <tr><th>소 속</th><td colSpan={3}>{company?.company_name} / {appointee.department}</td></tr>
          <tr><th rowSpan={3} className="gw-cert-group">임명<br />사항</th><th>임명 직책</th><td colSpan={3}>{appointee.roleDetail}</td></tr>
          <tr><th>임명 일자</th><td colSpan={3}>{ymd(appointmentDate)}</td></tr>
          <tr><th>임명 근거</th><td colSpan={3}>{appointee.basis}</td></tr>
        </tbody>
      </table>
      <p className="gw-cert-statement">위 사람을 {appointee.role}로 임명합니다.</p>
      <p className="gw-cert-date">{ymd(issueDate) || ymd(new Date().toISOString().slice(0, 10))}</p>
      <div className="gw-cert-issuer">
        <p className="gw-cert-company">{company?.company_name || '유한회사 재경로지스'}</p>
        {company?.business_no && <p className="gw-cert-small">사업자등록번호 : {company.business_no}</p>}
        <p className="gw-cert-small">{company?.company_address}{company?.company_phone ? ` · ${company.company_phone}` : ''}</p>
        <p className="gw-cert-ceo">
          대표이사&nbsp;&nbsp;<strong>{(company?.ceo_name || '염달성').split('').join(' ')}</strong>
          <span className="gw-cert-in">(인){seal && <img className="gw-cert-seal" src={seal} alt="대표이사 직인" />}</span>
        </p>
      </div>
    </div>
  );
}

function SettingsPanel({ companies, onSaved }) {
  const [editId, setEditId] = useState(companies[0]?.id);
  const company = companies.find((c) => c.id === editId) ?? companies[0];
  const seal = company?.seal ?? null;
  const [draft, setDraft] = useState(company);
  const [sealDraft, setSealDraft] = useState(seal);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [log, setLog] = useState(null);
  useEffect(() => { setDraft(company); setSealDraft(seal); setMessage(''); }, [company, seal]);
  const field = (key, label) => (
    <label className="gw-field" key={key}><span>{label}</span><input value={draft?.[key] ?? ''} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} /></label>
  );
  const pickSeal = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 400 * 1024) { setMessage('직인 이미지는 400KB 이하로 올려 주세요(배경이 투명한 PNG 권장).'); return; }
    setSealDraft(await readFileAsDataUrl(file));
  };
  const save = async () => {
    setSaving(true); setMessage('');
    try {
      const { seal: _ignored, ...text } = draft;
      const next = await saveCertificateCompany(text, sealDraft !== seal ? (sealDraft || null) : undefined);
      onSaved(next);
      setMessage('저장했습니다.');
    } catch (e) { setMessage(e?.message || '저장하지 못했습니다.'); }
    setSaving(false);
  };
  const showLog = async () => {
    try { setLog(await getCertificateIssueLog(100)); } catch (e) { setMessage(e?.message || '대장을 불러오지 못했습니다.'); }
  };
  return (
    <details className="gw-cert-settings">
      <summary>회사 정보·직인 설정 (관리자)</summary>
      <div className="gw-cert-company-pick" role="tablist">
        {companies.map((c) => <button key={c.id} type="button" role="tab" aria-selected={c.id === company?.id} className={c.id === company?.id ? 'is-active' : undefined} onClick={() => setEditId(c.id)}>{c.company_name}</button>)}
      </div>
      <div className="gw-cert-settings-grid">
        {field('company_name', '회사명')}
        {field('ceo_name', '대표이사')}
        {field('company_address', '회사 주소')}
        {field('business_no', '사업자등록번호')}
        {field('company_phone', '대표 전화(선택)')}
      </div>
      <div className="gw-cert-seal-edit">
        <span>대표이사 직인</span>
        {sealDraft ? <img src={sealDraft} alt="직인 미리보기" /> : <em>등록된 직인이 없습니다.</em>}
        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={pickSeal} />
        {sealDraft && <button type="button" className="gw-secondary-button" onClick={() => setSealDraft(null)}>직인 지우기</button>}
      </div>
      <div className="gw-cert-actions">
        <button type="button" className="gw-primary-button" onClick={save} disabled={saving}>{saving ? '저장 중…' : '설정 저장'}</button>
        <button type="button" className="gw-secondary-button" onClick={showLog}>발급 대장 보기</button>
      </div>
      {message && <p className="gw-field-hint" role="status">{message}</p>}
      {log && (
        <table className="gw-cert-log">
          <thead><tr><th>문서번호</th><th>성명</th><th>회사</th><th>용도</th><th>제출처</th><th>발급일시</th></tr></thead>
          <tbody>{log.length === 0 ? <tr><td colSpan={6}>발급 이력이 없습니다.</td></tr> : log.map((r) => <tr key={r.doc_no}><td>{r.doc_no}</td><td>{r.full_name}</td><td>{r.company_name}</td><td>{r.purpose}</td><td>{r.submit_to}</td><td>{new Date(r.issued_at).toLocaleString('ko-KR')}</td></tr>)}</tbody>
        </table>
      )}
    </details>
  );
}

export default function CertificatesPage() {
  const [ctx, setCtx] = useState(null);
  const [error, setError] = useState('');
  const [type, setType] = useState('employment');
  const [form, setForm] = useState({ purpose: '금융기관 제출', submitTo: '', birthDate: '', address: '' });
  const [purposeChoice, setPurposeChoice] = useState('금융기관 제출');
  const [companyId, setCompanyId] = useState('');
  const [appointeeKey, setAppointeeKey] = useState(APPOINTEES[0].key);
  const [appointmentDate, setAppointmentDate] = useState(APPOINTEES[0].appointmentDate);
  const [issued, setIssued] = useState(null);
  const [busy, setBusy] = useState(false);
  const [printRequest, setPrintRequest] = useState(0);

  useEffect(() => {
    let alive = true;
    getMyCertificateContext().then((data) => { if (alive) setCtx(data); }).catch((e) => { if (alive) setError(e?.message || '정보를 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, []);

  // 문서번호가 화면에 그려진 다음 인쇄 창을 연다. 인쇄할 때는 양식만 보이게 body 에 표시를 단다.
  useEffect(() => {
    if (!printRequest) return undefined;
    const done = () => document.body.classList.remove('gw-cert-printing');
    document.body.classList.add('gw-cert-printing');
    window.addEventListener('afterprint', done, { once: true });
    const timer = setTimeout(() => { window.print(); setTimeout(done, 1000); }, 80);
    return () => clearTimeout(timer);
  }, [printRequest]);

  const issueDate = issued?.issue_date || ctx?.today;
  const company = ctx?.companies?.find((c) => c.id === companyId) ?? ctx?.companies?.[0];
  const change = (key) => (e) => { setForm({ ...form, [key]: e.target.value }); setIssued(null); };
  const missing = useMemo(() => {
    const p = ctx?.profile;
    if (!p) return [];
    return [[!p.employee_number, '사번'], [!p.department_name, '소속'], [!(p.position_name || p.job_title_name), '직위'], [!p.hire_date, '입사일']].filter(([m]) => m).map(([, n]) => n);
  }, [ctx]);

  const choosePurpose = (e) => {
    const value = e.target.value;
    setPurposeChoice(value);
    setForm({ ...form, purpose: value === '기타' ? '' : value });
    setIssued(null);
  };

  const appointee = APPOINTEES.find((a) => a.key === appointeeKey) ?? APPOINTEES[0];
  const chooseAppointee = (key) => {
    const next = APPOINTEES.find((a) => a.key === key) ?? APPOINTEES[0];
    setAppointeeKey(next.key);
    setAppointmentDate(next.appointmentDate);
    setIssued(null);
  };

  const issueAndPrint = async () => {
    setBusy(true); setError('');
    try {
      const purpose = type === 'appointment' ? `${appointee.role} 임명장` : form.purpose;
      const submitTo = type === 'appointment' ? appointee.name : form.submitTo;
      const result = await issueCertificate({ type, companyId: company?.id, purpose, submitTo });
      setIssued(result);
      setCtx((prev) => ({ ...prev, issues: [{ doc_no: result.doc_no, purpose, submit_to: submitTo, issued_at: result.issued_at }, ...(prev.issues ?? [])].slice(0, 10) }));
      setPrintRequest((n) => n + 1);
    } catch (e) {
      setError(e?.message || '발급하지 못했습니다.');
    }
    setBusy(false);
  };

  return (
    <article className="gw-page gw-cert" aria-labelledby="cert-title">
      <header className="gw-page-header">
        <div>
          <h1 id="cert-title">증명서 발급</h1>
          <p>증명서를 고르고 용도·제출처를 적은 뒤 &lsquo;발급 후 인쇄&rsquo;를 누르세요. 사번·소속·직위·입사일은 내 프로필에서 가져옵니다.</p>
        </div>
      </header>
      {error && <div className="gw-notice gw-notice--warning" role="alert">{error}</div>}
      {!ctx && !error && <p className="gw-empty-state" role="status">불러오는 중…</p>}
      {ctx && (
        <div className="gw-cert-layout">
          <aside className="gw-cert-side">
            <section className="gw-cert-box">
              <h2>증명서 종류</h2>
              <ul className="gw-cert-types">
                {CERT_TYPES.map((t) => (
                  <li key={t.key}>
                    <button type="button" className={type === t.key ? 'is-active' : undefined} disabled={!t.ready} onClick={() => { setType(t.key); setIssued(null); }}>
                      <span aria-hidden="true">📄</span> {t.label}{!t.ready && <small>준비 중</small>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            <section className="gw-cert-box">
              <h2>발급 정보</h2>
              <div className="gw-field"><span>회사</span>
                <div className="gw-cert-company-pick" role="radiogroup" aria-label="회사">
                  {(ctx.companies ?? []).map((c) => <button key={c.id} type="button" role="radio" aria-checked={c.id === company?.id} className={c.id === company?.id ? 'is-active' : undefined} onClick={() => { setCompanyId(c.id); setIssued(null); }}>{c.company_name}</button>)}
                </div>
              </div>
              {type === 'appointment' ? (
                <>
                  <div className="gw-field"><span>임명 대상</span>
                    <div className="gw-cert-company-pick" role="radiogroup" aria-label="임명 대상">
                      {APPOINTEES.map((a) => <button key={a.key} type="button" role="radio" aria-checked={a.key === appointee.key} className={a.key === appointee.key ? 'is-active' : undefined} onClick={() => chooseAppointee(a.key)}>{a.name} {a.position} · {a.role}</button>)}
                    </div>
                  </div>
                  <label className="gw-field"><span>임명 일자</span><input type="date" value={appointmentDate} onChange={(e) => { setAppointmentDate(e.target.value); setIssued(null); }} /></label>
                  <p className="gw-field-hint">임명 일자는 기존 직무책임자 선임증의 선임일로 채워 뒀습니다. 다르면 고쳐서 발급하세요.</p>
                </>
              ) : (
                <>
                  <label className="gw-field"><span>용도</span>
                    <select value={purposeChoice} onChange={choosePurpose}>
                      {PURPOSES.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </label>
                  {purposeChoice === '기타' && <label className="gw-field"><span>용도 직접 입력</span><input value={form.purpose} onChange={change('purpose')} maxLength={60} placeholder="예: 전세자금 대출" /></label>}
                  <label className="gw-field"><span>제출처</span><input value={form.submitTo} onChange={change('submitTo')} maxLength={60} placeholder="예: ○○은행 ○○지점" /></label>
                  <label className="gw-field"><span>생년월일 (선택)</span><input type="date" value={form.birthDate} onChange={change('birthDate')} /></label>
                  <label className="gw-field"><span>주소 (선택)</span><input value={form.address} onChange={change('address')} maxLength={120} placeholder="제출처가 요구할 때만 적으세요" /></label>
                  <p className="gw-field-hint">생년월일·주소는 인쇄에만 쓰고 저장하지 않습니다.</p>
                  {missing.length > 0 && <div className="gw-notice gw-notice--warning">프로필에 {missing.join('·')} 정보가 비어 있습니다. 관리자에게 등록을 요청해 주세요.</div>}
                </>
              )}
              <div className="gw-cert-actions">
                <button type="button" className="gw-primary-button" onClick={issueAndPrint} disabled={busy || (type === 'employment' && !ctx.profile?.hire_date) || (type === 'appointment' && !appointmentDate)}>{busy ? '발급 중…' : '발급 후 인쇄'}</button>
                {issued && <button type="button" className="gw-secondary-button" onClick={() => setPrintRequest((n) => n + 1)}>다시 인쇄</button>}
              </div>
              {issued && <p className="gw-field-hint" role="status">문서번호 {issued.doc_no} 로 발급했습니다.</p>}
            </section>
            {ctx.issues?.length > 0 && (
              <section className="gw-cert-box">
                <h2>내 발급 이력</h2>
                <ul className="gw-cert-history">{ctx.issues.map((r) => <li key={r.doc_no}><b>{r.doc_no}</b><span>{r.purpose || '-'}{r.submit_to ? ` · ${r.submit_to}` : ''}</span><time>{new Date(r.issued_at).toLocaleDateString('ko-KR')}</time></li>)}</ul>
              </section>
            )}
            {ctx.can_manage && ctx.companies?.length > 0 && <SettingsPanel companies={ctx.companies} onSaved={(next) => setCtx((prev) => ({ ...prev, companies: next }))} />}
          </aside>
          <section className="gw-cert-preview" aria-label="미리보기">
            {type === 'appointment'
              ? <AppointmentCertificate appointee={appointee} appointmentDate={appointmentDate} company={company} docNo={issued?.doc_no} issueDate={issueDate} />
              : <EmploymentCertificate profile={ctx.profile} company={company} form={form} docNo={issued?.doc_no} issueDate={issueDate} />}
          </section>
        </div>
      )}
    </article>
  );
}
