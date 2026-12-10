import { useEffect, useMemo, useState } from 'react';
import { apiJson } from '../../lib/api.js';

// 핫라인: 업무 관련 외부 연락처를 명함 카드로. 전화·문자·메일·지도를 한 번에 누르고, 휴대폰 연락처로 저장(vCard)할 수 있다.
const CATEGORY_PRESETS = ['노무', '세무', '법무', '보험', '안전보건', '차량·정비', '협력사', '거래처', '관공서', '기타'];
const EMPTY = { id: '', category: '노무', name: '', title: '', company: '', mobile: '', phone: '', fax: '', email: '', address: '', website: '', kakao: '', memo: '', is_pinned: false, sort_order: 100 };
const digits = (v) => String(v || '').replace(/[^\d+]/g, '');
const withScheme = (u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);

function vcard(c) {
  const esc = (s) => String(s || '').replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${esc(c.name)}${c.title ? ` ${esc(c.title)}` : ''}`, `N:${esc(c.name)};;;;`];
  if (c.company) lines.push(`ORG:${esc(c.company)}`);
  if (c.title) lines.push(`TITLE:${esc(c.title)}`);
  if (c.mobile) lines.push(`TEL;TYPE=CELL:${digits(c.mobile)}`);
  if (c.phone) lines.push(`TEL;TYPE=WORK:${digits(c.phone)}`);
  if (c.fax) lines.push(`TEL;TYPE=FAX:${digits(c.fax)}`);
  if (c.email) lines.push(`EMAIL:${esc(c.email)}`);
  if (c.address) lines.push(`ADR;TYPE=WORK:;;${esc(c.address)};;;;`);
  if (c.website) lines.push(`URL:${esc(withScheme(c.website))}`);
  lines.push(`NOTE:${esc(['재경 핫라인', c.category, c.memo].filter(Boolean).join(' · '))}`, 'END:VCARD');
  const blob = new Blob([lines.join('\r\n')], { type: 'text/vcard;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${c.name}${c.title ? `_${c.title}` : ''}.vcf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function ContactCard({ c, canEdit, onEdit }) {
  const call = c.mobile || c.phone;
  return (
    <article className={`gw-hotline-card${c.is_pinned ? ' is-pinned' : ''}`}>
      <header>
        <span className="gw-hotline-cat">{c.category}</span>
        {c.is_pinned && <span className="gw-hotline-pin" title="자주 찾는 연락처">★</span>}
      </header>
      <div className="gw-hotline-name">
        <strong>{c.name}</strong>
        {c.title && <span>{c.title}</span>}
      </div>
      {c.company && <p className="gw-hotline-company">{c.company}</p>}
      <dl className="gw-hotline-info">
        {c.mobile && <div><dt>휴대폰</dt><dd><a href={`tel:${digits(c.mobile)}`}>{c.mobile}</a></dd></div>}
        {c.phone && <div><dt>전화</dt><dd><a href={`tel:${digits(c.phone)}`}>{c.phone}</a></dd></div>}
        {c.fax && <div><dt>팩스</dt><dd>{c.fax}</dd></div>}
        {c.email && <div><dt>메일</dt><dd><a href={`mailto:${c.email}`}>{c.email}</a></dd></div>}
        {c.address && <div><dt>주소</dt><dd>{c.address}</dd></div>}
        {c.kakao && <div><dt>카카오</dt><dd>{c.kakao}</dd></div>}
        {c.website && <div><dt>웹</dt><dd><a href={withScheme(c.website)} target="_blank" rel="noreferrer">{c.website.replace(/^https?:\/\//, '')}</a></dd></div>}
      </dl>
      {c.memo && <p className="gw-hotline-memo">{c.memo}</p>}
      <footer>
        {call && <a className="gw-hotline-btn is-call" href={`tel:${digits(call)}`}>전화</a>}
        {c.mobile && <a className="gw-hotline-btn" href={`sms:${digits(c.mobile)}`}>문자</a>}
        {c.email && <a className="gw-hotline-btn" href={`mailto:${c.email}`}>메일</a>}
        {c.address && <a className="gw-hotline-btn" href={`https://map.naver.com/p/search/${encodeURIComponent(c.address)}`} target="_blank" rel="noreferrer">지도</a>}
        <button type="button" className="gw-hotline-btn" onClick={() => vcard(c)} title="휴대폰 연락처에 저장">저장</button>
        {canEdit && <button type="button" className="gw-hotline-btn is-edit" onClick={() => onEdit(c)}>수정</button>}
      </footer>
    </article>
  );
}

function EditDialog({ value, categories, onClose, onSaved }) {
  const [f, setF] = useState(value);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { await apiJson('/hotline', { method: 'POST', body: f }); onSaved(); } catch (x) { setErr(x?.message || '저장하지 못했습니다.'); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!window.confirm(`${f.name} 연락처를 지울까요?`)) return;
    setBusy(true);
    try { await apiJson('/hotline/delete', { method: 'POST', body: { id: f.id } }); onSaved(); } catch (x) { setErr(x?.message || '지우지 못했습니다.'); setBusy(false); }
  };
  const field = (k, label, props = {}) => <label className="gw-field"><span>{label}</span><input value={f[k] ?? ''} onChange={set(k)} {...props} /></label>;
  return (
    <div className="gw-hotline-modal" role="dialog" aria-modal="true" aria-label="핫라인 연락처">
      <form className="gw-hotline-form" onSubmit={save}>
        <h2>{f.id ? '연락처 수정' : '연락처 추가'}</h2>
        <div className="gw-hotline-form-grid">
          <label className="gw-field"><span>분류</span>
            <input list="gw-hotline-cats" value={f.category} onChange={set('category')} required />
            <datalist id="gw-hotline-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </label>
          {field('name', '이름 *', { required: true, placeholder: '예: 오유림' })}
          {field('title', '직함·자격', { placeholder: '예: 노무사' })}
          {field('company', '소속', { placeholder: '예: 노무법인 서재' })}
          {field('mobile', '휴대폰', { inputMode: 'tel' })}
          {field('phone', '사무실 전화', { inputMode: 'tel' })}
          {field('fax', '팩스', { inputMode: 'tel' })}
          {field('email', '이메일', { type: 'email' })}
          {field('address', '주소')}
          {field('website', '홈페이지')}
          {field('kakao', '카카오톡 ID')}
          {field('sort_order', '정렬 순서(작을수록 위)', { type: 'number' })}
        </div>
        <label className="gw-field"><span>메모 (담당 업무·특이사항)</span><textarea rows="3" value={f.memo ?? ''} onChange={set('memo')} placeholder="예: 재경물류 노무 자문, 합의서·취업규칙 담당" /></label>
        <label className="gw-hotline-check"><input type="checkbox" checked={!!f.is_pinned} onChange={set('is_pinned')} /> 자주 찾는 연락처(맨 위 고정)</label>
        {err && <p className="gw-push-setup__error">{err}</p>}
        <div className="gw-hotline-form-actions">
          {f.id && <button type="button" className="gw-secondary-button gw-secondary-button--danger" disabled={busy} onClick={remove}>삭제</button>}
          <span />
          <button type="button" className="gw-secondary-button" onClick={onClose}>취소</button>
          <button type="submit" className="gw-primary-button" disabled={busy}>{busy ? '저장 중…' : '저장'}</button>
        </div>
      </form>
    </div>
  );
}

export default function HotlinePage() {
  const [data, setData] = useState({ contacts: [], can_edit: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('전체');
  const [editing, setEditing] = useState(null);

  const load = async () => {
    setLoading(true); setError('');
    try { setData(await apiJson('/hotline')); } catch (e) { setError(e?.message || '불러오지 못했습니다.'); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const categories = useMemo(() => [...new Set([...data.contacts.map((c) => c.category), ...CATEGORY_PRESETS])], [data.contacts]);
  const usedCats = useMemo(() => ['전체', ...new Set(data.contacts.map((c) => c.category))], [data.contacts]);
  const shown = data.contacts.filter((c) => (cat === '전체' || c.category === cat)
    && (!q.trim() || [c.name, c.title, c.company, c.category, c.memo, c.mobile, c.phone, c.email].join(' ').toLowerCase().includes(q.trim().toLowerCase())));

  return (
    <article className="gw-page gw-hotline" aria-labelledby="hotline-title">
      <header className="gw-page-header">
        <div>
          <span className="gw-eyebrow">HOTLINE</span>
          <h1 id="hotline-title">핫라인</h1>
          <p>노무사·세무사·변호사·보험·협력사 등 업무 관련 연락처를 명함처럼 모았습니다. 누르면 바로 전화·문자·메일이 됩니다.</p>
        </div>
        {data.can_edit && <button type="button" className="gw-primary-button" onClick={() => setEditing({ ...EMPTY })}>+ 연락처 추가</button>}
      </header>

      <div className="gw-hotline-toolbar">
        <input type="search" placeholder="이름·소속·업무로 찾기" value={q} onChange={(e) => setQ(e.target.value)} aria-label="핫라인 검색" />
        <div className="gw-hotline-chips" role="tablist">
          {usedCats.map((c) => <button key={c} type="button" role="tab" aria-selected={cat === c} className={cat === c ? 'is-active' : ''} onClick={() => setCat(c)}>{c}</button>)}
        </div>
      </div>

      {loading ? <div className="gw-approval-card gw-loading">불러오는 중…</div>
        : error ? <div className="gw-approval-card gw-empty-state"><p>{error}</p><button type="button" className="gw-secondary-button" onClick={load}>다시 시도</button></div>
          : shown.length === 0 ? <div className="gw-approval-card gw-empty-state"><p>{data.contacts.length ? '찾는 연락처가 없습니다.' : '등록된 연락처가 없습니다.'}</p></div>
            : <div className="gw-hotline-grid">{shown.map((c) => <ContactCard key={c.id} c={c} canEdit={data.can_edit} onEdit={(x) => setEditing({ ...EMPTY, ...x })} />)}</div>}

      {editing && <EditDialog value={editing} categories={categories} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </article>
  );
}
