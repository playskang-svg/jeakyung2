import { useCallback, useEffect, useState } from 'react';

import { webmailService } from '../../services/webmailService.js';

// E-mail 계정 등록(고정). 그룹웨어 로그인 계정과 메일 계정은 따로다(투트랙).
// 직원마다 iwinv 에서 정한 메일 주소·초기 비밀번호를 한 번 등록하면 로그인만으로 메일이 열린다.
// 직원은 메일 비밀번호를 보거나 바꿀 수 없고, 등록·변경·해제는 sk@jeakyung.com 만 한다(서버에서도 막는다).
const pad = (n) => String(n).padStart(2, '0');
const when = (v) => { if (!v) return ''; const d = new Date(v); return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function Editor({ row, onDone, onCancel }) {
  const [email, setEmail] = useState(row.mail_email || (String(row.login_email || '').endsWith('@jeakyung.com') ? row.login_email : ''));
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await webmailService.adminLink(row.user_id, email.trim(), password); onDone(); }
    catch (problem) { setError(problem?.message || '등록하지 못했습니다.'); setBusy(false); }
  };
  return (
    <form className="gw-wm-admin-form" onSubmit={save}>
      <label className="gw-field"><span>메일 주소</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@jeakyung.com" required autoFocus /></label>
      <label className="gw-field"><span>메일 비밀번호 (iwinv 초기값)</span><input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
      <div className="gw-wm-admin-form-actions">
        <button type="button" className="gw-secondary-button" onClick={onCancel} disabled={busy}>취소</button>
        <button type="submit" className="gw-primary-button" disabled={busy || !email || !password}>{busy ? '메일 서버 확인 중…' : '확인 후 등록'}</button>
      </div>
      {error && <p className="gw-wm-error" role="alert">{error}</p>}
      <small className="gw-field-hint">메일 서버에 실제로 로그인해 맞는지 확인한 뒤 암호화해 저장합니다. 저장 후에는 아무도 비밀번호를 볼 수 없습니다.</small>
    </form>
  );
}

export default function WebmailAccountAdminPanel() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [q, setQ] = useState('');

  const load = useCallback(() => {
    setError('');
    webmailService.adminAccounts().then(setRows).catch((problem) => setError(problem?.status === 403 ? '메일 계정은 sk@jeakyung.com 계정으로 로그인했을 때만 관리할 수 있습니다.' : (problem?.message || '목록을 불러오지 못했습니다.')));
  }, []);
  useEffect(() => { load(); }, [load]);

  const unlink = async (row) => {
    if (!window.confirm(`${row.name}님의 메일 연결(${row.mail_email})을 해제할까요? 이 직원은 E-mail 화면을 열 수 없게 됩니다.`)) return;
    try { await webmailService.adminUnlink(row.user_id); load(); } catch (problem) { setError(problem?.message || '해제하지 못했습니다.'); }
  };

  const shown = (rows || []).filter((r) => !q || `${r.name} ${r.login_email} ${r.mail_email || ''} ${r.department || ''}`.toLowerCase().includes(q.toLowerCase()));
  const linked = (rows || []).filter((r) => r.mail_email && r.status === 'ok').length;

  return (
    <section className="gw-admin-section" aria-labelledby="webmail-admin-title">
      <div className="gw-admin-section-heading">
        <div><span className="gw-eyebrow">E-MAIL</span><h2 id="webmail-admin-title">메일 계정 등록 (고정)</h2></div>
        {rows && <span className="gw-count-badge">{linked} / {rows.length}명 연결</span>}
      </div>
      <p className="gw-field-hint">그룹웨어 로그인과 메일 계정은 따로입니다. 직원마다 iwinv에서 만든 메일 주소와 초기 비밀번호를 한 번 등록하면, 직원은 그룹웨어에 로그인하는 것만으로 E-mail이 열립니다. 그룹웨어 비밀번호를 바꿔도 메일은 그대로 열립니다. 메일 비밀번호를 바꾸는 일은 없도록 고정합니다.</p>
      {error && <div className="gw-notice gw-notice--warning" role="alert">{error}</div>}
      {rows && (
        <>
          <input className="gw-wm-admin-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름·로그인 아이디·메일 주소 검색" aria-label="직원 검색" />
          <div className="gw-table-wrap">
            <table className="gw-table">
              <thead><tr><th>이름</th><th>그룹웨어 로그인</th><th>메일 계정</th><th>상태</th><th>등록·확인</th><th aria-label="관리" /></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.user_id}>
                    <td><strong>{r.name}</strong>{r.department && <small className="gw-wm-admin-dept"> · {r.department}</small>}</td>
                    <td>{r.login_email}</td>
                    <td>{r.mail_email || <span className="gw-wm-admin-none">미등록</span>}</td>
                    <td>{!r.mail_email ? '—' : r.status === 'ok' ? <span className="gw-wm-admin-ok">연결됨</span> : <span className="gw-wm-admin-bad">비밀번호 불일치</span>}</td>
                    <td><small>{when(r.checked_at || r.updated_at)}</small></td>
                    <td className="gw-wm-admin-actions">
                      <button type="button" className="gw-secondary-button" onClick={() => setEditing(editing === r.user_id ? null : r.user_id)}>{r.mail_email ? '변경' : '등록'}</button>
                      {r.mail_email && <button type="button" className="gw-secondary-button is-danger" onClick={() => unlink(r)}>해제</button>}
                    </td>
                  </tr>
                )).flatMap((tr, i) => (editing === shown[i].user_id
                  ? [tr, <tr key={`${shown[i].user_id}-edit`} className="gw-wm-admin-edit-row"><td colSpan={6}><Editor row={shown[i]} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); load(); }} /></td></tr>]
                  : [tr]))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {!rows && !error && <p className="gw-empty-state">불러오는 중…</p>}
    </section>
  );
}
