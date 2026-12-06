import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { readTextFile, webmailService } from '../../services/webmailService.js';

// E-mail 주소록. 그룹: 개인 주소(전체) · 내가 만든 그룹들 · 수집된 수신자(보낸 주소 자동) · 직원(그룹웨어 회원).
// AddressBook = 주소록 화면(관리), AddressPicker = 메일 쓰기에서 받는 사람 고르기 창.
const EMPTY = { name: '', email: '', company: '', department: '', title: '', phone: '', mobile: '', memo: '', group_id: '', starred: false };
const FIELDS = [['name', '이름'], ['email', '메일 주소'], ['company', '회사'], ['department', '부서'], ['title', '직책'], ['phone', '전화'], ['mobile', '휴대폰']];
const initial = (c) => (c.name || c.email || '?').trim().slice(0, 1).toUpperCase();
const sub = (c) => [c.company, c.department, c.title].filter(Boolean).join(' · ');

export function useAddressBook() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => webmailService.addressbook().then((d) => { setData(d); setError(''); }).catch((p) => setError(p?.message || '주소록을 불러오지 못했습니다.')), []);
  useEffect(() => { load(); }, [load]);
  return { data, error, load };
}

// 선택한 그룹의 사람 목록(공통 형태: {key, id?, name, email, sub, kind})
function peopleOf(data, group, q) {
  if (!data) return [];
  let rows;
  if (group === 'collected') rows = data.collected.map((c) => ({ key: `c:${c.email}`, name: c.name, email: c.email, sub: `${c.used_count}번 보냄`, kind: 'collected' }));
  else if (group === 'staff') rows = data.staff.map((s) => ({ key: `s:${s.id}`, name: s.name, email: s.email, sub: s.department || '직원', kind: 'staff' }));
  else rows = data.contacts.filter((c) => group === 'all' || c.group_id === group).map((c) => ({ ...c, key: `b:${c.id}`, sub: sub(c), kind: 'book' }));
  const t = q.trim().toLowerCase();
  if (t) rows = rows.filter((r) => `${r.name} ${r.email} ${r.sub} ${r.memo || ''} ${r.phone || ''} ${r.mobile || ''}`.toLowerCase().includes(t));
  return rows;
}

function GroupList({ data, group, setGroup, onAdd, onRename, onDelete }) {
  const count = (g) => (g === 'all' ? data?.contacts.length : data?.contacts.filter((c) => c.group_id === g).length) || 0;
  return (
    <nav className="gw-ab-groups" aria-label="주소록 그룹">
      <div className="gw-ab-groups-head"><strong>그룹</strong>{onAdd && <button type="button" className="gw-wm-link" onClick={onAdd}>＋ 그룹</button>}</div>
      <button type="button" className={group === 'all' ? 'is-active' : ''} onClick={() => setGroup('all')}><span>📇</span><span className="gw-ab-gname">개인 주소</span><small>{count('all')}</small></button>
      {(data?.groups || []).map((g) => (
        <div key={g.id} className="gw-ab-grow">
          <button type="button" className={group === g.id ? 'is-active' : ''} onClick={() => setGroup(g.id)}><span>👥</span><span className="gw-ab-gname">{g.name}</span><small>{count(g.id)}</small></button>
          {onRename && group === g.id && (
            <span className="gw-ab-gtools">
              <button type="button" title="이름 바꾸기" onClick={() => onRename(g)}>✎</button>
              <button type="button" title="그룹 지우기(연락처는 남음)" onClick={() => onDelete(g)}>×</button>
            </span>
          )}
        </div>
      ))}
      <button type="button" className={group === 'collected' ? 'is-active' : ''} onClick={() => setGroup('collected')}><span>🕘</span><span className="gw-ab-gname">수집된 수신자</span><small>{data?.collected.length || 0}</small></button>
      <button type="button" className={group === 'staff' ? 'is-active' : ''} onClick={() => setGroup('staff')}><span>🏢</span><span className="gw-ab-gname">직원</span><small>{data?.staff.length || 0}</small></button>
    </nav>
  );
}

function ContactForm({ contact, groups, onSaved, onCancel, onDelete, onCompose }) {
  const [form, setForm] = useState(() => ({ ...EMPTY, ...contact, group_id: contact?.group_id || '' }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setForm({ ...EMPTY, ...contact, group_id: contact?.group_id || '' }); setError(''); }, [contact]);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { const r = await webmailService.saveContact({ ...form, id: contact?.id || undefined }); onSaved(r.id); }
    catch (p) { setError(p?.message || '저장하지 못했습니다.'); }
    finally { setBusy(false); }
  };
  return (
    <form className="gw-ab-form" onSubmit={save}>
      <div className="gw-ab-form-head">
        <span className="gw-wm-avatar gw-wm-avatar--lg" aria-hidden="true">{initial(form)}</span>
        <h3>{contact?.id ? (form.name || form.email) : '새 연락처'}</h3>
        <label className="gw-wm-check" title="즐겨찾기(맨 위)"><input type="checkbox" checked={!!form.starred} onChange={(e) => setForm({ ...form, starred: e.target.checked })} /> ★</label>
      </div>
      <div className="gw-ab-form-grid">
        {FIELDS.map(([k, label]) => (
          <label key={k} className={`gw-field${k === 'email' ? ' gw-ab-wide' : ''}`}><span>{label}</span>
            <input type={k === 'email' ? 'email' : 'text'} value={form[k] || ''} required={k === 'email'} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
          </label>
        ))}
        <label className="gw-field"><span>그룹</span>
          <select value={form.group_id} onChange={(e) => setForm({ ...form, group_id: e.target.value })}>
            <option value="">(그룹 없음)</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </label>
        <label className="gw-field gw-ab-wide"><span>메모</span><textarea rows={3} value={form.memo || ''} onChange={(e) => setForm({ ...form, memo: e.target.value })} /></label>
      </div>
      {error && <p className="gw-wm-error" role="alert">{error}</p>}
      <div className="gw-ab-form-actions">
        {contact?.id && <button type="button" className="gw-secondary-button is-danger" onClick={() => onDelete([contact.id])}>삭제</button>}
        {contact?.id && <button type="button" className="gw-secondary-button" onClick={() => onCompose([{ name: form.name, address: form.email }])}>✉️ 메일 쓰기</button>}
        <span className="gw-wm-spacer" />
        <button type="button" className="gw-secondary-button" onClick={onCancel}>취소</button>
        <button type="submit" className="gw-primary-button" disabled={busy}>{busy ? '저장 중…' : '저장'}</button>
      </div>
    </form>
  );
}

export default function AddressBook({ onCompose, onToast }) {
  const { data, error, load } = useAddressBook();
  const [group, setGroup] = useState('all');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [editing, setEditing] = useState(null); // contact | {} (새로)
  const fileRef = useRef(null);
  const rows = useMemo(() => peopleOf(data, group, q), [data, group, q]);
  useEffect(() => { setPicked(new Set()); }, [group]);
  const groups = data?.groups || [];
  const pickedRows = rows.filter((r) => picked.has(r.key));
  const toggle = (k) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const act = async (fn, msg) => { try { await fn(); if (msg) onToast(msg); await load(); } catch (p) { onToast(p?.message || '처리하지 못했습니다.'); } };
  const addGroup = () => { const name = window.prompt('새 그룹 이름'); if (name?.trim()) act(() => webmailService.saveGroup(name.trim()), '그룹을 만들었습니다.'); };
  const renameGroup = (g) => { const name = window.prompt('그룹 이름', g.name); if (name?.trim()) act(() => webmailService.saveGroup(name.trim(), g.id)); };
  const deleteGroup = (g) => { if (window.confirm(`'${g.name}' 그룹을 지울까요? 안의 연락처는 개인 주소에 그대로 남습니다.`)) act(() => webmailService.deleteGroup(g.id), '그룹을 지웠습니다.').then(() => setGroup('all')); };
  const removeContacts = (ids) => { if (window.confirm(`연락처 ${ids.length}명을 지울까요?`)) act(() => webmailService.deleteContacts(ids), '지웠습니다.').then(() => setEditing(null)); };

  const importFile = async (file) => {
    if (!file) return;
    try {
      const text = await readTextFile(file);
      const r = await webmailService.importContacts(text, /\.vcf$/i.test(file.name) ? 'vcf' : /\.csv$/i.test(file.name) ? 'csv' : undefined, /^(all|collected|staff)$/.test(group) ? null : group);
      onToast(`${r.found}명 중 ${r.added}명을 주소록에 넣었습니다.`); await load();
    } catch (p) { onToast(p?.message || '가져오지 못했습니다.'); }
  };

  const bookIds = pickedRows.filter((r) => r.kind === 'book').map((r) => r.id);
  const collectedEmails = pickedRows.filter((r) => r.kind === 'collected').map((r) => r.email);

  return (
    <div className="gw-ab">
      <GroupList data={data} group={group} setGroup={(g) => { setGroup(g); setEditing(null); }} onAdd={addGroup} onRename={renameGroup} onDelete={deleteGroup} />
      <section className="gw-ab-list" aria-label="연락처 목록">
        <div className="gw-wm-search gw-ab-search"><span aria-hidden="true">🔍</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름·메일·회사·전화 검색" aria-label="연락처 검색" /></div>
        <div className="gw-wm-list-tools">
          <input type="checkbox" aria-label="모두 고르기" checked={rows.length > 0 && picked.size === rows.length} onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.key)) : new Set())} />
          {picked.size > 0 ? (
            <>
              <span className="gw-wm-picked">{picked.size}명</span>
              <button type="button" onClick={() => onCompose(pickedRows.map((r) => ({ name: r.name, address: r.email })))}>✉️ 메일 쓰기</button>
              {bookIds.length > 0 && (
                <select aria-label="그룹으로 옮기기" value="" onChange={(e) => e.target.value && act(() => webmailService.moveContacts(bookIds, e.target.value === '-' ? null : e.target.value), '그룹을 바꿨습니다.')}>
                  <option value="">그룹 이동…</option><option value="-">(그룹 없음)</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
              )}
              {bookIds.length > 0 && <button type="button" className="is-danger" onClick={() => removeContacts(bookIds)}>삭제</button>}
              {collectedEmails.length > 0 && <button type="button" onClick={() => act(() => webmailService.saveCollected(collectedEmails), '개인 주소에 저장했습니다.')}>📇 주소록에 저장</button>}
              {collectedEmails.length > 0 && <button type="button" className="is-danger" onClick={() => act(() => webmailService.deleteCollected(collectedEmails), '수집 목록에서 지웠습니다.')}>목록에서 지우기</button>}
            </>
          ) : (
            <>
              <button type="button" onClick={() => setEditing({ group_id: /^(all|collected|staff)$/.test(group) ? '' : group })}>＋ 새 연락처</button>
              <button type="button" onClick={() => fileRef.current?.click()} title="vCard(.vcf)·CSV 파일에서 가져오기">⤒ 가져오기</button>
              <select aria-label="내보내기" value="" onChange={(e) => { if (e.target.value) webmailService.exportContacts(e.target.value, /^(all|collected|staff)$/.test(group) ? '' : group).catch((p) => onToast(p.message)); }}>
                <option value="">⤓ 내보내기…</option><option value="vcf">vCard(.vcf) — 아웃룩·휴대폰</option><option value="csv">CSV — 엑셀</option>
              </select>
              <input ref={fileRef} type="file" accept=".vcf,.csv,text/vcard,text/csv" hidden onChange={(e) => { importFile(e.target.files[0]); e.target.value = ''; }} />
            </>
          )}
          <span className="gw-wm-spacer" />
          <span className="gw-wm-range">{rows.length}명</span>
        </div>
        {error && <p className="gw-wm-error">{error}</p>}
        {!data && !error && <p className="gw-wm-empty">불러오는 중…</p>}
        {data && rows.length === 0 && <p className="gw-wm-empty">{q ? '검색 결과가 없습니다.' : group === 'all' ? '주소록이 비어 있습니다. ‘새 연락처’나 ‘가져오기’로 추가하세요.' : '연락처가 없습니다.'}</p>}
        <ul className="gw-ab-rows">
          {rows.map((r) => (
            <li key={r.key} className={`${picked.has(r.key) ? 'is-picked' : ''}${editing?.id && editing.id === r.id ? ' is-selected' : ''}`}>
              <input type="checkbox" checked={picked.has(r.key)} onChange={() => toggle(r.key)} aria-label={`${r.name || r.email} 고르기`} />
              <button type="button" className="gw-ab-row-main" onClick={() => (r.kind === 'book' ? setEditing(data.contacts.find((c) => c.id === r.id)) : setEditing({ name: r.name, email: r.email, group_id: '', _readonly: r.kind }))}>
                <span className="gw-wm-avatar" aria-hidden="true">{initial(r)}</span>
                <span className="gw-ab-row-text"><strong>{r.starred ? '★ ' : ''}{r.name || r.email}</strong><small>{r.email}{r.sub ? ` · ${r.sub}` : ''}</small></span>
              </button>
              <button type="button" className="gw-ab-row-mail" title="이 사람에게 메일 쓰기" onClick={() => onCompose([{ name: r.name, address: r.email }])}>✉️</button>
            </li>
          ))}
        </ul>
      </section>
      <section className="gw-ab-detail" aria-label="연락처 정보">
        {editing
          ? (editing._readonly
            ? (
              <div className="gw-ab-readonly">
                <span className="gw-wm-avatar gw-wm-avatar--lg" aria-hidden="true">{initial(editing)}</span>
                <h3>{editing.name || editing.email}</h3><p>{editing.email}</p>
                <div className="gw-ab-form-actions">
                  <button type="button" className="gw-secondary-button" onClick={() => onCompose([{ name: editing.name, address: editing.email }])}>✉️ 메일 쓰기</button>
                  <button type="button" className="gw-primary-button" onClick={() => setEditing({ name: editing.name, email: editing.email, group_id: '' })}>📇 개인 주소에 저장</button>
                </div>
              </div>
            )
            : <ContactForm contact={editing} groups={groups} onSaved={() => { onToast('저장했습니다.'); load(); setEditing(null); }} onCancel={() => setEditing(null)} onDelete={removeContacts} onCompose={onCompose} />)
          : <div className="gw-wm-placeholder"><div aria-hidden="true">📇</div><p>연락처를 고르거나 새로 추가하세요.</p><small>메일 쓰기의 받는 사람 칸에서도 이 주소록이 바로 검색됩니다.</small></div>}
      </section>
    </div>
  );
}

// 메일 쓰기: 주소록에서 고르기 창
export function AddressPicker({ onAdd, onClose }) {
  const { data, error } = useAddressBook();
  const [group, setGroup] = useState('all');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState(() => new Map());
  const rows = useMemo(() => peopleOf(data, group, q), [data, group, q]);
  const toggle = (r) => setPicked((p) => { const n = new Map(p); if (n.has(r.email)) n.delete(r.email); else n.set(r.email, { name: r.name, address: r.email }); return n; });
  const add = (field) => { onAdd(field, [...picked.values()]); setPicked(new Map()); };
  return (
    <div className="gw-wm-modal" role="dialog" aria-modal="true" aria-label="주소록에서 고르기" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="gw-wm-modal-card gw-ab-picker">
        <header><h2>📇 주소록에서 고르기</h2><button type="button" className="gw-wm-x" onClick={onClose} aria-label="닫기">×</button></header>
        <div className="gw-ab-picker-body">
          <GroupList data={data} group={group} setGroup={setGroup} />
          <section className="gw-ab-list">
            <div className="gw-wm-search gw-ab-search"><span aria-hidden="true">🔍</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="검색" aria-label="검색" autoFocus /></div>
            {error && <p className="gw-wm-error">{error}</p>}
            {!data && <p className="gw-wm-empty">불러오는 중…</p>}
            <ul className="gw-ab-rows">
              {rows.map((r) => (
                <li key={r.key} className={picked.has(r.email) ? 'is-picked' : ''}>
                  <input type="checkbox" checked={picked.has(r.email)} onChange={() => toggle(r)} aria-label={`${r.name || r.email} 고르기`} />
                  <button type="button" className="gw-ab-row-main" onClick={() => toggle(r)}>
                    <span className="gw-wm-avatar" aria-hidden="true">{initial(r)}</span>
                    <span className="gw-ab-row-text"><strong>{r.name || r.email}</strong><small>{r.email}{r.sub ? ` · ${r.sub}` : ''}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <footer>
          <span className="gw-wm-help">{picked.size}명 고름</span>
          <span className="gw-wm-spacer" />
          <button type="button" className="gw-secondary-button" onClick={() => add('bcc')} disabled={!picked.size}>숨은참조 +</button>
          <button type="button" className="gw-secondary-button" onClick={() => add('cc')} disabled={!picked.size}>참조 +</button>
          <button type="button" className="gw-primary-button" onClick={() => add('to')} disabled={!picked.size}>받는 사람 +</button>
          <button type="button" className="gw-secondary-button" onClick={onClose}>완료</button>
        </footer>
      </div>
    </div>
  );
}
