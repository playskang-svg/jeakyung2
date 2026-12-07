import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { useAuth } from '../../context/AuthContext.jsx';
import { WEBMAIL_MAX_ATTACH, WEBMAIL_UNREAD_EVENT, getWebmailUnread, webmailService } from '../../services/webmailService.js';
import MailEditor, { toEmailHtml } from '../../components/webmail/MailEditor.jsx';
import MailFrame from '../../components/webmail/MailFrame.jsx';
import RecipientInput, { isEmail, parseAddresses } from '../../components/webmail/RecipientInput.jsx';
import AddressBook, { AddressPicker } from '../../components/webmail/AddressBook.jsx';

// E-mail: 회사 메일(mail.jeakyung.com)을 그룹웨어 안에서. 왼쪽 메일함 · 가운데 목록 · 오른쪽 읽기(넓은 화면 3단).
// 주소: /webmail?folder=INBOX&page=1&filter=unseen&q=…&uid=123   쓰기: &compose=new|reply|replyall|forward|draft&src=<uid>&to=<주소>
const ICONS = { inbox: '📥', sent: '📤', drafts: '📝', archive: '📦', junk: '🚫', trash: '🗑️' };
const FILTERS = [['all', '전체'], ['unseen', '안 읽음'], ['flagged', '중요'], ['attach', '첨부'], ['priority', '긴급']];

const sizeLabel = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`);
const shortDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso); const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' });
  return d.toLocaleDateString('ko-KR', { year: '2-digit', month: 'numeric', day: 'numeric' });
};
const fullDate = (iso) => (iso ? new Date(iso).toLocaleString('ko-KR', { dateStyle: 'full', timeStyle: 'short' }) : '');
const who = (a) => (a ? a.name || a.address : '');

// 보낸 사람 이름 '김종훈(Jonghoon Kim)/프로/CPO.통합구매팀/HL홀딩스' 처럼 '/'로 나뉜 서명은
// 이름·직함·부서·회사로 나눠 주소록에 넣는다. 나눌 수 없으면 이름만.
export function contactFromAddress(a) {
  const raw = String(a?.name || '').trim();
  const parts = raw.split('/').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 3) {
    return { name: parts[0], email: a.address, company: parts[parts.length - 1], department: parts[parts.length - 2], title: parts.slice(1, -2).join('/') };
  }
  return { name: raw || a.address.split('@')[0], email: a.address };
}

// 받는 사람·참조 이름표. 마우스를 올리면 작은 '+'가 나타나고, 누르면 주소록에 바로 추가한다(화면이 복잡해지지 않게 평소에는 숨김).
function RecipientChip({ person }) {
  const [state, setState] = useState('idle');
  const add = async () => {
    setState('saving');
    try { await webmailService.saveContact(contactFromAddress(person)); setState('added'); } catch (e) {
      setState(e?.code === 'addressbook_duplicate' || /이미/.test(e?.message || '') ? 'exists' : 'error');
    }
  };
  const done = state === 'added' || state === 'exists';
  const tip = { idle: `${person.address} — 주소록에 추가`, saving: '추가 중…', added: '주소록에 추가됨', exists: '이미 주소록에 있음', error: '추가하지 못했습니다. 다시 누르세요' }[state];
  return (
    <span className={`gw-wm-to-chip${done ? ' is-saved' : ''}`} title={person.address}>
      {who(person)}
      <button type="button" className={`gw-wm-chip-add is-${state}`} onClick={add} disabled={state === 'saving' || done} title={tip} aria-label={tip}>
        {done ? '✓' : '+'}
      </button>
    </span>
  );
}

// 메일 읽기 화면 보낸 사람 옆 '주소록에 추가' 단추. 누르면 바로 저장하고, 이미 있으면 그렇다고 알려 준다.
function AddToAddressBook({ person }) {
  const [state, setState] = useState('idle');
  useEffect(() => { setState('idle'); }, [person?.address]);
  if (!person?.address) return null;
  const add = async () => {
    setState('saving');
    try {
      await webmailService.saveContact(contactFromAddress(person));
      setState('added');
    } catch (e) {
      setState(e?.code === 'addressbook_duplicate' || /이미/.test(e?.message || '') ? 'exists' : 'error');
    }
  };
  const label = { idle: '+ 주소록에 추가', saving: '추가 중…', added: '✓ 주소록에 추가됨', exists: '✓ 이미 주소록에 있음', error: '추가 실패 · 다시' }[state];
  return (
    <button type="button" className={`gw-wm-addcontact is-${state}`} onClick={add}
      disabled={state === 'saving' || state === 'added' || state === 'exists'} title={`${person.address} 을(를) 내 주소록에 추가`}>
      {label}
    </button>
  );
}
const fileIcon = (type, name) => {
  if (/^image\//.test(type)) return '🖼️';
  if (/pdf/.test(type) || /\.pdf$/i.test(name)) return '📕';
  if (/sheet|excel|\.xlsx?$/i.test(type + name)) return '📗';
  if (/word|\.docx?$|\.hwpx?$/i.test(type + name)) return '📘';
  if (/presentation|powerpoint|\.pptx?$/i.test(type + name)) return '📙';
  if (/zip|compressed|\.zip$|\.7z$/i.test(type + name)) return '🗜️';
  return '📄';
};
const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const addrText = (list) => (list || []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');
const bodyOf = (html) => {
  try {
    const doc = new DOMParser().parseFromString(html || '', 'text/html');
    const styles = [...doc.querySelectorAll('style')].map((s) => s.outerHTML).join('');
    return styles + (doc.body?.innerHTML || '');
  } catch { return html || ''; }
};

// ---------------------------------------------------------------- 미등록 안내
// 메일 계정은 관리자가 직원마다 한 번 등록해 고정한다(그룹웨어 로그인과 별도). 직원은 비밀번호를 넣지 않는다.
function LinkGate({ status }) {
  const navigate = useNavigate();
  return (
    <div className="gw-wm-gate">
      <div className="gw-wm-gate-icon" aria-hidden="true">✉️</div>
      <h1>{status.relink ? '메일 계정 확인이 필요합니다' : '메일 계정이 아직 등록되지 않았습니다'}</h1>
      <p>
        {status.relink
          ? `등록된 메일(${status.email}) 비밀번호가 맞지 않아 메일을 열지 못했습니다. 관리자에게 문의하세요.`
          : '이메일은 관리자가 회사 메일 계정을 등록해 두면 로그인만으로 바로 열립니다. 관리자에게 등록을 요청하세요.'}
      </p>
      {status.can_manage && <button type="button" className="gw-primary-button" onClick={() => navigate('/admin?section=webmail')}>관리자 · 메일 계정 등록하러 가기</button>}
    </div>
  );
}

// ---------------------------------------------------------------- 설정
function SettingsDialog({ status, onClose, onSaved }) {
  const [signature, setSignature] = useState(status.signature || '');
  const [notifyOn, setNotifyOn] = useState(status.notify);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try { await webmailService.saveSettings({ signature: toEmailHtml(signature).replace(/^<div[^>]*>|<\/div>$/g, ''), notify: notifyOn }); onSaved(); onClose(); }
    catch (problem) { setError(problem?.message || '저장하지 못했습니다.'); setBusy(false); }
  };
  return (
    <div className="gw-wm-modal" role="dialog" aria-modal="true" aria-label="메일 설정" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="gw-wm-modal-card">
        <header><h2>메일 설정</h2><button type="button" className="gw-wm-x" onClick={onClose} aria-label="닫기">×</button></header>
        <section>
          <h3>서명</h3>
          <p className="gw-wm-help">새 메일·답장 본문 아래에 자동으로 들어갑니다.</p>
          <MailEditor initialHtml={status.signature || '<p></p>'} onChange={setSignature} minHeight={140} compact />
        </section>
        <section>
          <label className="gw-wm-check"><input type="checkbox" checked={notifyOn} onChange={(e) => setNotifyOn(e.target.checked)} /> 새 메일이 오면 알림(상단 알림 + 화면 가운데 미니팝업)</label>
        </section>
        <section className="gw-wm-modal-meta">
          <span>메일 계정: <strong>{status.email}</strong></span>
          <small>관리자가 등록한 고정 계정입니다. 그룹웨어 비밀번호를 바꿔도 그대로 열립니다.</small>
        </section>
        {error && <p className="gw-wm-error" role="alert">{error}</p>}
        <footer>
          <button type="button" className="gw-secondary-button" onClick={onClose}>취소</button>
          <button type="button" className="gw-primary-button" onClick={save} disabled={busy}>{busy ? '저장 중…' : '저장'}</button>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 목록
function MailList({ folder, folderInfo, roles, folders, selectedUid, onOpen, onChanged, reloadKey }) {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const filter = params.get('filter') || 'all';
  const q = params.get('q') || '';
  const scope = params.get('scope') || 'basic';
  const [query, setQuery] = useState(q);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);

  const setParam = (patch) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v === null || v === '' || v === undefined ? next.delete(k) : next.set(k, String(v))));
    setParams(next);
  };

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError('');
    try {
      const r = await webmailService.list({ folder, page, filter, q, scope });
      setData(r);
      setPicked((prev) => new Set([...prev].filter((u) => r.rows.some((row) => row.uid === u))));
    } catch (problem) { setError(problem?.message || '메일 목록을 불러오지 못했습니다.'); }
    finally { setLoading(false); }
  }, [folder, page, filter, q, scope]);
  useEffect(() => { load(); }, [load, reloadKey]);
  useEffect(() => { setQuery(q); }, [q]);
  useEffect(() => { setPicked(new Set()); }, [folder, page, filter, q]);

  // 받은메일함 첫 쪽을 보고 있으면 새 메일이 오면 바로 다시 받는다.
  useEffect(() => {
    let last = getWebmailUnread();
    const onUnread = (e) => { const n = e.detail; if (n > last && folder === folderInfo?.path && page === 1) load(true); last = n; };
    window.addEventListener(WEBMAIL_UNREAD_EVENT, onUnread);
    return () => window.removeEventListener(WEBMAIL_UNREAD_EVENT, onUnread);
  }, [load, folder, page, folderInfo?.path]);

  const rows = data?.rows || [];
  const isSentLike = ['sent', 'drafts'].includes(folderInfo?.role);
  const toggle = (uid) => setPicked((prev) => { const n = new Set(prev); if (n.has(uid)) n.delete(uid); else n.add(uid); return n; });
  const act = async (fn, after) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); after?.(); await load(true); onChanged(); }
    catch (problem) { setError(problem?.message || '처리하지 못했습니다.'); }
    finally { setBusy(false); }
  };
  const uids = [...picked];
  const importRef = useRef(null);
  const [notice, setNotice] = useState('');
  const exportMail = async (list) => {
    setBusy(true); setError(''); setNotice('내보내는 중…');
    try {
      const meta = await webmailService.exportMail(folder, list);
      setNotice(`${meta?.count || ''}통을 내려받았습니다.${meta?.partial ? ' (한 번에 최근 300통·60MB까지)' : ''}`);
    } catch (p) { setError(p?.message || '내보내지 못했습니다.'); setNotice(''); }
    finally { setBusy(false); }
  };
  const importMail = async (files) => {
    if (!files.length) return;
    setBusy(true); setError(''); setNotice('가져오는 중…');
    try {
      const r = await webmailService.importMail(folder, files);
      setNotice(`${r.imported}통을 가져왔습니다.${r.failed?.length ? ` (${r.failed.length}통 실패)` : ''}`);
      await load(true); onChanged();
    } catch (p) { setError(p?.message || '가져오지 못했습니다.'); setNotice(''); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (!notice || busy) return undefined; const t = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(t); }, [notice, busy]);
  const permanent = ['trash', 'junk'].includes(folderInfo?.role);
  const remove = () => {
    if (!uids.length) return;
    if (permanent && !window.confirm(`고른 메일 ${uids.length}통을 영구 삭제할까요? 되돌릴 수 없습니다.`)) return;
    act(() => webmailService.remove(folder, uids), () => setPicked(new Set()));
  };
  const markSeen = (value) => act(() => webmailService.setFlag(folder, uids, 'seen', value));
  const markFlag = (value) => act(() => webmailService.setFlag(folder, uids, 'flagged', value));
  const moveTo = (to) => { if (to && uids.length) act(() => webmailService.move(folder, uids, to), () => setPicked(new Set())); };
  const star = (row) => {
    setData((d) => ({ ...d, rows: d.rows.map((r) => (r.uid === row.uid ? { ...r, flagged: !r.flagged } : r)) }));
    webmailService.setFlag(folder, [row.uid], 'flagged', !row.flagged).catch(() => load(true));
  };
  const emptyBox = () => {
    if (!window.confirm(`${folderInfo?.name}을(를) 비울까요? 안의 메일이 모두 영구 삭제됩니다.`)) return;
    act(() => webmailService.empty(folderInfo.role));
  };

  const from = data ? (data.total ? (data.page - 1) * data.size + 1 : 0) : 0;
  const to = data ? Math.min(data.total, data.page * data.size) : 0;

  return (
    <section className="gw-wm-list" aria-label={`${folderInfo?.name || folder} 목록`}>
      <form className="gw-wm-search" role="search" onSubmit={(e) => { e.preventDefault(); setParam({ q: query.trim(), page: null, uid: null }); }}>
        <span aria-hidden="true">🔍</span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`${folderInfo?.name || '메일'} 검색 (제목·보낸 사람·받는 사람)`} aria-label="메일 검색" />
        <label className="gw-wm-scope" title="본문 내용까지 검색(느릴 수 있음)"><input type="checkbox" checked={scope === 'body'} onChange={(e) => setParam({ scope: e.target.checked ? 'body' : null, page: null })} />본문 포함</label>
        {q && <button type="button" className="gw-wm-link" onClick={() => { setQuery(''); setParam({ q: null, page: null }); }}>지우기</button>}
      </form>
      <div className="gw-wm-filters" role="tablist" aria-label="보기">
        {FILTERS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={filter === key} className={filter === key ? 'is-active' : ''} onClick={() => setParam({ filter: key === 'all' ? null : key, page: null })}>{label}{typeof data?.counts?.[key] === 'number' && <span className="gw-wm-filter-n">{data.counts[key].toLocaleString()}</span>}</button>
        ))}
      </div>
      <div className="gw-wm-list-tools">
        <input type="checkbox" aria-label="이 쪽 모두 고르기" checked={rows.length > 0 && picked.size === rows.length} onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.uid)) : new Set())} />
        {picked.size > 0 ? (
          <>
            <span className="gw-wm-picked">{picked.size}통</span>
            <button type="button" onClick={remove} disabled={busy} title={permanent ? '영구 삭제' : '휴지통으로'}>🗑 {permanent ? '영구삭제' : '삭제'}</button>
            <button type="button" onClick={() => markSeen(true)} disabled={busy}>읽음</button>
            <button type="button" onClick={() => markSeen(false)} disabled={busy}>안읽음</button>
            <button type="button" onClick={() => markFlag(true)} disabled={busy}>★ 중요</button>
            {folderInfo?.role !== 'archive' && <button type="button" onClick={() => moveTo('archive')} disabled={busy} title="보관함으로 옮기기">📦 보관</button>}
            {folderInfo?.role !== 'junk' && roles.junk && <button type="button" onClick={() => moveTo('junk')} disabled={busy}>스팸</button>}
            <select aria-label="메일함으로 옮기기" value="" onChange={(e) => moveTo(e.target.value)} disabled={busy}>
              <option value="">이동…</option>
              {folders.filter((f) => f.path !== folder).map((f) => <option key={f.path} value={f.path}>{f.name}</option>)}
            </select>
            <button type="button" onClick={() => exportMail(uids)} disabled={busy} title="고른 메일을 .eml(여러 통이면 ZIP)로 내려받기">⤓ 내보내기</button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => load()} title="새로고침" aria-label="새로고침">⟳</button>
            <button type="button" onClick={() => exportMail(null)} disabled={busy || !data?.total} title="이 메일함을 ZIP(.eml 묶음)으로 내려받기(최근 300통)">⤓ 내보내기</button>
            <button type="button" onClick={() => importRef.current?.click()} disabled={busy} title=".eml·.mbox 파일을 이 메일함으로 가져오기">⤒ 가져오기</button>
            <input ref={importRef} type="file" accept=".eml,.mbox,message/rfc822" multiple hidden onChange={(e) => { importMail([...e.target.files]); e.target.value = ''; }} />
            {folderInfo?.unseen > 0 && <button type="button" onClick={() => act(() => webmailService.markAllRead(folder))} disabled={busy}>모두 읽음</button>}
            {permanent && data?.total > 0 && <button type="button" className="is-danger" onClick={emptyBox} disabled={busy}>비우기</button>}
          </>
        )}
        <span className="gw-wm-spacer" />
        <span className="gw-wm-range">{data ? `${from}-${to} / ${data.total.toLocaleString()}` : ''}</span>
        <button type="button" aria-label="이전 쪽" disabled={page <= 1} onClick={() => setParam({ page: page - 1 })}>‹</button>
        <button type="button" aria-label="다음 쪽" disabled={!data || page >= data.pages} onClick={() => setParam({ page: page + 1 })}>›</button>
      </div>
      {error && <p className="gw-wm-error" role="alert">{error}</p>}
      {notice && <p className="gw-wm-info" role="status">{notice}</p>}
      {loading && !data && <ul className="gw-wm-rows is-skeleton">{Array.from({ length: 8 }, (_, i) => <li key={i}><span /><span /></li>)}</ul>}
      {!loading && data && rows.length === 0 && <p className="gw-wm-empty">{q ? '검색 결과가 없습니다.' : filter !== 'all' ? '조건에 맞는 메일이 없습니다.' : '메일이 없습니다.'}</p>}
      <ul className={`gw-wm-rows${loading ? ' is-loading' : ''}`} onKeyDown={(e) => {
        // ↑↓ 키: 목록을 굴리지 않고 위·아래 메일로 한 칸씩 옮겨 바로 연다.
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !rows.length) return;
        e.preventDefault();
        const li = e.target.closest?.('li');
        const fromIndex = li ? [...e.currentTarget.children].indexOf(li) : rows.findIndex((r) => r.uid === selectedUid);
        const base = fromIndex >= 0 ? fromIndex : (e.key === 'ArrowDown' ? -1 : rows.length);
        const next = Math.min(rows.length - 1, Math.max(0, base + (e.key === 'ArrowDown' ? 1 : -1)));
        if (next === fromIndex) return;
        const target = e.currentTarget.children[next];
        target?.querySelector('.gw-wm-row-main')?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
        onOpen(rows[next]);
      }}>
        {rows.map((row) => {
          const person = isSentLike ? (row.to?.length ? `${who(row.to[0])}${row.to.length > 1 ? ` 외 ${row.to.length - 1}명` : ''}` : '(받는 사람 없음)') : who(row.from);
          return (
            <li key={row.uid} className={`gw-wm-row${row.seen ? '' : ' is-unread'}${selectedUid === row.uid ? ' is-selected' : ''}${picked.has(row.uid) ? ' is-picked' : ''}`}>
              <input type="checkbox" checked={picked.has(row.uid)} onChange={() => toggle(row.uid)} aria-label={`${row.subject} 고르기`} />
              <button type="button" className={`gw-wm-star${row.flagged ? ' is-on' : ''}`} onClick={() => star(row)} aria-label={row.flagged ? '중요 해제' : '중요 표시'} aria-pressed={row.flagged}>{row.flagged ? '★' : '☆'}</button>
              <button type="button" className="gw-wm-row-main" onClick={() => onOpen(row)} onDoubleClick={() => onOpen(row, { popup: true })}>
                <span className="gw-wm-row-top">
                  <span className="gw-wm-row-who">{isSentLike && <small>받는 사람</small>}{person || '(알 수 없음)'}</span>
                  <time dateTime={row.date || undefined} title={fullDate(row.date)}>{shortDate(row.date)}</time>
                </span>
                <span className="gw-wm-row-subject">
                  {row.priority && <em className="gw-wm-badge is-urgent">긴급</em>}
                  {row.answered && <em className="gw-wm-badge" title="답장함">↩</em>}
                  {row.forwarded && <em className="gw-wm-badge" title="전달함">↪</em>}
                  <strong className="gw-wm-subject-link" title="눌러서 팝업으로 열기" onClick={(e) => { e.stopPropagation(); onOpen(row, { popup: true }); }}>{row.subject}</strong>
                  {row.attachment && <span className="gw-wm-clip" aria-label="첨부 있음">📎</span>}
                </span>
                {row.preview && <span className="gw-wm-row-preview">{row.preview}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- 읽기
// 메일 한 건(제목·보낸 사람·받는 사람·첨부 목록·본문 전체)을 그림 한 장으로. 저장은 JPG(압축), 복사는 브라우저가 PNG만 받는다.
async function captureMailCanvas(article) {
  const { default: html2canvas } = await import('html2canvas');
  const opts = { backgroundColor: '#ffffff', scale: Math.min(2, window.devicePixelRatio || 1.5), useCORS: true, logging: false };
  const parts = [];
  const head = article.querySelector('.gw-wm-head');
  if (head) parts.push(await html2canvas(head, opts));
  const files = article.querySelector('.gw-wm-files');
  if (files) parts.push(await html2canvas(files, { ...opts, ignoreElements: (el) => el.tagName === 'BUTTON' }));
  const frame = article.querySelector('.gw-wm-body iframe');
  const doc = frame?.contentDocument;
  if (doc?.body) {
    // 메일 본문은 sandbox iframe 안에 있어, 같은 폭의 숨은 상자로 옮겨 그린다(iframe CSP 가 복제 창을 막음).
    const box = document.createElement('div');
    box.style.cssText = `position:fixed;left:-100000px;top:0;width:${frame.clientWidth}px;background:#fff;font-family:'Malgun Gothic','맑은 고딕',sans-serif;font-size:15px;line-height:1.7;color:#111827;word-break:keep-all;overflow-wrap:anywhere`;
    const style = [...doc.querySelectorAll('style')].map((s) => s.textContent).join('\n').replace(/(^|[},])\s*(html|body)\b/g, '$1 .gw-cap-root');
    box.innerHTML = `<style>${style} .gw-cap-root img{max-width:100%;height:auto} .gw-cap-root blockquote{margin:8px 0;padding:2px 0 2px 12px;border-left:3px solid #c9ced8}</style><div class="gw-cap-root" style="padding:4px 2px 16px">${doc.body.innerHTML}</div>`;
    document.body.appendChild(box);
    try {
      await Promise.all([...box.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r; setTimeout(r, 4000); }))));
      parts.push(await html2canvas(box, opts));
    } finally { box.remove(); }
  }
  const pad = Math.round(20 * opts.scale);
  const width = Math.max(...parts.map((c) => c.width)) + pad * 2;
  const height = parts.reduce((s, c) => s + c.height, 0) + pad * (parts.length + 1);
  const out = document.createElement('canvas');
  out.width = width; out.height = height;
  const g = out.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, width, height);
  let y = pad;
  parts.forEach((c, i) => {
    g.drawImage(c, pad, y); y += c.height + pad;
    if (i < parts.length - 1) { g.fillStyle = '#e5e7eb'; g.fillRect(pad, y - Math.round(pad / 2), width - pad * 2, Math.max(1, Math.round(opts.scale))); }
  });
  return out;
}
const toBlob = (canvas, type, quality) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('그림으로 바꾸지 못했습니다.'))), type, quality));

export function MailReader({ folder, folderInfo, roles, folders, uid, onClose, onChanged, onCompose, onPopup, onWindow }) {
  const [mail, setMail] = useState(null);
  const [error, setError] = useState('');
  const [remote, setRemote] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // 본문 글자 크기(%) — 한 번 정하면 다른 메일에도 그대로(이 기기에 저장)
  const [zoom, setZoomState] = useState(() => { try { return Number(localStorage.getItem('gw.webmail.zoom')) || 100; } catch { return 100; } });
  const setZoom = (z) => { const v = Math.min(200, Math.max(70, Math.round(z / 10) * 10)); setZoomState(v); try { localStorage.setItem('gw.webmail.zoom', String(v)); } catch { /* 무시 */ } };
  const [busy, setBusy] = useState(false);
  const articleRef = useRef(null);
  const [snap, setSnap] = useState(''); // 그림 저장·복사 진행/결과 알림
  useEffect(() => { if (!snap || snap.endsWith('…')) return undefined; const t = setTimeout(() => setSnap(''), 3000); return () => clearTimeout(t); }, [snap]);

  useEffect(() => {
    let alive = true;
    setMail(null); setError(''); setRemote(false); setShowAll(false);
    webmailService.message(folder, uid).then((m) => { if (alive) { setMail(m); onChanged({ seenUid: uid }); } })
      .catch((problem) => alive && setError(problem?.message || '메일을 불러오지 못했습니다.'));
    return () => { alive = false; };
  }, [folder, uid]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn, close) => {
    setBusy(true);
    try { await fn(); onChanged({}); if (close) onClose(); }
    catch (problem) { setError(problem?.message || '처리하지 못했습니다.'); }
    finally { setBusy(false); }
  };
  if (error) return <div className="gw-wm-reader"><div className="gw-wm-reader-tools"><button type="button" onClick={onClose}>‹ 목록</button></div><p className="gw-wm-error" role="alert">{error}</p></div>;
  if (!mail) return <div className="gw-wm-reader"><div className="gw-wm-reader-loading"><span /><span /><span /></div></div>;

  const permanent = ['trash', 'junk'].includes(folderInfo?.role);
  const recipients = [...(mail.to || []), ...(mail.cc || [])];
  const printMail = () => {
    const w = window.open('', '_blank', 'noopener=no');
    if (!w) return;
    w.document.write(`<!doctype html><meta charset="utf-8"><title>${escapeHtml(mail.subject)}</title><style>body{font-family:'Malgun Gothic',sans-serif;margin:24px}h1{font-size:20px}table{font-size:13px;margin-bottom:16px}td{padding:2px 8px 2px 0;vertical-align:top}hr{border:0;border-top:1px solid #ccc}</style><h1>${escapeHtml(mail.subject)}</h1><table><tr><td>보낸 사람</td><td>${escapeHtml(addrText([mail.from]))}</td></tr><tr><td>받는 사람</td><td>${escapeHtml(addrText(mail.to))}</td></tr>${mail.cc?.length ? `<tr><td>참조</td><td>${escapeHtml(addrText(mail.cc))}</td></tr>` : ''}<tr><td>날짜</td><td>${escapeHtml(fullDate(mail.date))}</td></tr></table><hr>${bodyOf(mail.html)}`);
    w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
  };

  const fileBase = () => `${(mail.date || '').slice(0, 10).replace(/-/g, '')}_${(mail.subject || '메일').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60)}`;
  const saveImage = async () => {
    if (!articleRef.current || snap.endsWith('…')) return;
    setSnap('그림 만드는 중…');
    try {
      const canvas = await captureMailCanvas(articleRef.current);
      const blob = await toBlob(canvas, 'image/jpeg', 0.82);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `${fileBase()}.jpg`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setSnap(`JPG로 저장했습니다 (${sizeLabel(blob.size)})`);
    } catch (problem) { setSnap(''); setError(problem?.message || '그림으로 저장하지 못했습니다.'); }
  };
  const copyImage = async () => {
    if (!articleRef.current || snap.endsWith('…')) return;
    if (!navigator.clipboard?.write || typeof window.ClipboardItem === 'undefined') { setError('이 브라우저는 그림 복사를 지원하지 않습니다. 그림 저장을 쓰세요.'); return; }
    setSnap('그림 만드는 중…');
    try {
      const blob = captureMailCanvas(articleRef.current).then((c) => toBlob(c, 'image/png'));
      await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
      setSnap('그림을 복사했습니다. 카톡·문서에 붙여넣기(Ctrl+V) 하세요.');
    } catch (problem) { setSnap(''); setError(problem?.message || '그림을 복사하지 못했습니다.'); }
  };

  return (
    <article ref={articleRef} className="gw-wm-reader" aria-label="메일 읽기">
      <div className="gw-wm-reader-tools">
        <button type="button" className="gw-wm-back" onClick={onClose} aria-label="목록으로">‹ 목록</button>
        {folderInfo?.role === 'drafts'
          ? <button type="button" className="is-primary" onClick={() => onCompose('draft', uid)}>✏️ 이어 쓰기</button>
          : (
            <>
              <button type="button" className="is-primary" onClick={() => onCompose('reply', uid)}>↩ 답장</button>
              <button type="button" onClick={() => onCompose('replyall', uid)}>⇇ 전체답장</button>
              <button type="button" onClick={() => onCompose('forward', uid)}>↪ 전달</button>
            </>
          )}
        {folderInfo?.role !== 'archive' && <button type="button" onClick={() => act(() => webmailService.move(folder, [uid], 'archive'), true)} disabled={busy} title="보관함으로 옮기기">📦 보관</button>}
        <button type="button" onClick={() => act(() => webmailService.remove(folder, [uid]), true)} disabled={busy}>🗑 {permanent ? '영구삭제' : '삭제'}</button>
        <select aria-label="메일함으로 옮기기" value="" onChange={(e) => e.target.value && act(() => webmailService.move(folder, [uid], e.target.value), true)} disabled={busy}>
          <option value="">이동…</option>
          {folders.filter((f) => f.path !== folder).map((f) => <option key={f.path} value={f.path}>{f.name}</option>)}
        </select>
        <span className="gw-wm-spacer" />
        <span className="gw-wm-zoom" role="group" aria-label="본문 글자 크기">
          <button type="button" onClick={() => setZoom(zoom - 10)} disabled={zoom <= 70} title="본문 글자 작게" aria-label="본문 글자 작게"><small>A</small>−</button>
          <output title="두 번 누르면 100%로" onDoubleClick={() => setZoom(100)}>{zoom}%</output>
          <button type="button" onClick={() => setZoom(zoom + 10)} disabled={zoom >= 200} title="본문 글자 크게" aria-label="본문 글자 크게">A+</button>
        </span>
        {onPopup && <button type="button" title="팝업 창으로 크게 보기" onClick={onPopup}>⧉</button>}
        {onWindow && <button type="button" title="새 창으로 따로 열기" onClick={onWindow}>↗ 새 창</button>}
        <button type="button" title="중요" aria-pressed={mail.flagged} className={mail.flagged ? 'is-on' : ''} onClick={() => { setMail({ ...mail, flagged: !mail.flagged }); act(() => webmailService.setFlag(folder, [uid], 'flagged', !mail.flagged)); }}>{mail.flagged ? '★' : '☆'}</button>
        <button type="button" title="안 읽음으로" onClick={() => act(() => webmailService.setFlag(folder, [uid], 'seen', false), true)}>✉</button>
        <button type="button" title="메일 화면을 그림(JPG)으로 저장" aria-label="그림으로 저장" onClick={saveImage} disabled={snap.endsWith('…')}>🖼</button>
        <button type="button" title="메일 화면을 그림으로 복사(붙여넣기용)" aria-label="그림으로 복사" onClick={copyImage} disabled={snap.endsWith('…')}>📋</button>
        <button type="button" className="gw-wm-tool-extra" title="인쇄" onClick={printMail}>🖨</button>
        <button type="button" className="gw-wm-tool-extra" title="원문(.eml) 저장" onClick={() => webmailService.raw(folder, uid)}>⤓</button>
        {roles.junk && folderInfo?.role !== 'junk' && <button type="button" className="gw-wm-tool-extra" title="스팸으로" onClick={() => act(() => webmailService.move(folder, [uid], 'junk'), true)}>🚫</button>}
      </div>

      {snap && <p className="gw-wm-snap" role="status">{snap}</p>}
      <header className="gw-wm-head">
        <h2>{mail.priority && <em className="gw-wm-badge is-urgent">긴급</em>}{mail.subject}</h2>
        <div className="gw-wm-sender">
          <span className="gw-wm-avatar gw-wm-avatar--lg" aria-hidden="true">{who(mail.from).slice(0, 1) || '?'}</span>
          <div>
            <strong>{mail.from?.name || mail.from?.address}</strong>
            {mail.from?.name && <small>&lt;{mail.from.address}&gt;</small>}
            <AddToAddressBook person={mail.from} />
            <div className="gw-wm-to">
              <span>받는 사람</span>
              {(showAll ? recipients : recipients.slice(0, 4)).map((a) => <RecipientChip key={a.address} person={a} />)}
              {recipients.length > 4 && <button type="button" className="gw-wm-link" onClick={() => setShowAll(!showAll)}>{showAll ? '접기' : `외 ${recipients.length - 4}명`}</button>}
            </div>
          </div>
          <time dateTime={mail.date || undefined}>{fullDate(mail.date)}</time>
        </div>
      </header>

      {mail.remote_images && !remote && (
        <div className="gw-wm-remote">
          <span>🛡 개인정보 보호를 위해 외부 그림을 막았습니다.</span>
          <button type="button" className="gw-wm-link" onClick={() => setRemote(true)}>그림 보기</button>
        </div>
      )}

      {mail.attachments.length > 0 && (
        <section className="gw-wm-files" aria-label="첨부파일">
          <h3>📎 첨부 {mail.attachments.length}개 <small>({sizeLabel(mail.attachments.reduce((s, a) => s + a.size, 0))})</small></h3>
          <ul>
            {mail.attachments.map((a) => {
              const viewable = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)$/i.test(a.type);
              return (
                <li key={a.id}>
                  <span className="gw-wm-file-icon" aria-hidden="true">{fileIcon(a.type, a.name)}</span>
                  <span className="gw-wm-file-name"><strong title={a.name}>{a.name}</strong><small>{sizeLabel(a.size)}</small></span>
                  {viewable && <button type="button" onClick={() => webmailService.part(folder, uid, a.id, a.name, true)}>보기</button>}
                  <button type="button" onClick={() => webmailService.part(folder, uid, a.id, a.name, false)}>받기</button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="gw-wm-body"><MailFrame html={mail.html} allowRemote={remote} title={mail.subject} zoom={zoom} /></div>

      {folderInfo?.role !== 'drafts' && (
        <div className="gw-wm-quick">
          <button type="button" onClick={() => onCompose('reply', uid)}>↩ 답장</button>
          <button type="button" onClick={() => onCompose('replyall', uid)}>⇇ 전체답장</button>
          <button type="button" onClick={() => onCompose('forward', uid)}>↪ 전달</button>
        </div>
      )}
    </article>
  );
}

// ---------------------------------------------------------------- 쓰기
export function Compose({ mode, srcFolder, srcUid, presetTo, status, roles, onDone, onCancel }) {
  const { profile } = useAuth();
  const [to, setTo] = useState(presetTo ? parseAddresses(presetTo) : []);
  const [picker, setPicker] = useState(false);
  const addFromBook = (field, list) => {
    const merge = (cur) => [...cur, ...list.filter((a) => !cur.some((c) => c.address.toLowerCase() === a.address.toLowerCase()))];
    dirty.current = true;
    if (field === 'cc') { setCc(merge); setShowCc(true); } else if (field === 'bcc') { setBcc(merge); setShowCc(true); } else setTo(merge);
  };
  const [cc, setCc] = useState([]);
  const [bcc, setBcc] = useState([]);
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState('');
  const [html, setHtml] = useState('');
  const [initial, setInitial] = useState(null);
  const [files, setFiles] = useState([]);
  const [fwdParts, setFwdParts] = useState([]);
  const [quote, setQuote] = useState(null);
  const [priority, setPriority] = useState(false);
  const [receipt, setReceipt] = useState(false);
  const [draftUid, setDraftUid] = useState(null);
  const [meta, setMeta] = useState({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dragging, setDragging] = useState(false);
  const [fieldsOpen, setFieldsOpen] = useState(true);
  const fileRef = useRef(null);
  const dirty = useRef(false);

  const signature = status.signature ? `<p></p><p>--</p>${status.signature}` : '';
  const myAddr = status.email.toLowerCase();

  useEffect(() => {
    let alive = true;
    if (mode === 'new' || !srcUid) { setInitial(`<p></p>${signature}`); return undefined; }
    webmailService.message(srcFolder, srcUid).then((m) => {
      if (!alive) return;
      const notMe = (a) => a.address.toLowerCase() !== myAddr;
      if (mode === 'draft') {
        setTo(m.to || []); setCc(m.cc || []); if (m.cc?.length) setShowCc(true);
        setSubject(m.subject === '(제목 없음)' ? '' : m.subject); setPriority(!!m.priority);
        setInitial(bodyOf(m.html)); setDraftUid(srcUid);
        setMeta({ in_reply_to: m.in_reply_to || null, references: m.references || null });
        return;
      }
      // 원본은 편집기 안에 이어 붙인다(따로 나눠 보여 주지 않음). 필요 없으면 쓰는 사람이 골라 지우면 된다(2026-12-07 대표 지시).
      const head = `<p></p><p>-----Original Message-----<br><b>보낸 사람:</b> ${escapeHtml(addrText([m.from]))}<br><b>보낸 날짜:</b> ${escapeHtml(fullDate(m.date))}<br><b>받는 사람:</b> ${escapeHtml(addrText(m.to))}${m.cc?.length ? `<br><b>참조:</b> ${escapeHtml(addrText(m.cc))}` : ''}<br><b>제목:</b> ${escapeHtml(m.subject)}</p>`;
      const quoted = `${head}<blockquote>${bodyOf(m.html)}</blockquote>`;
      setQuote({ attachments: m.attachments });
      if (mode === 'forward') {
        setSubject(/^(fw|fwd):/i.test(m.subject) ? m.subject : `FW: ${m.subject}`);
        setFwdParts(m.attachments.map((a) => a.id));
      } else {
        setSubject(/^re:/i.test(m.subject) ? m.subject : `RE: ${m.subject}`);
        const main = (m.reply_to?.length ? m.reply_to : [m.from]).filter(Boolean);
        if (mode === 'replyall') {
          setTo([...main, ...(m.to || []).filter(notMe)].filter((a, i, l) => l.findIndex((b) => b.address.toLowerCase() === a.address.toLowerCase()) === i));
          const ccs = (m.cc || []).filter(notMe);
          setCc(ccs); if (ccs.length) setShowCc(true);
        } else setTo(main);
        setMeta({ in_reply_to: m.message_id || null, references: [m.references, m.message_id].filter(Boolean).join(' ') || null });
      }
      setInitial(`<p></p>${signature}${quoted}`);
    }).catch((problem) => { if (alive) { setError(problem?.message || '원본 메일을 불러오지 못했습니다.'); setInitial(`<p></p>${signature}`); } });
    return () => { alive = false; };
  }, [mode, srcFolder, srcUid]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const warn = (e) => { if (dirty.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const attachTotal = files.reduce((s, f) => s + f.size, 0) + (quote?.attachments || []).filter((a) => fwdParts.includes(a.id)).reduce((s, a) => s + a.size, 0);
  const addFiles = (list) => {
    setError('');
    const next = [...files];
    for (const f of list) {
      if (f.size < 1) { setError(`빈 파일은 첨부할 수 없습니다: ${f.name}`); continue; }
      next.push(f);
    }
    if (next.reduce((s, f) => s + f.size, 0) + (attachTotal - files.reduce((s, f) => s + f.size, 0)) > WEBMAIL_MAX_ATTACH) { setError('첨부는 모두 합쳐 25MB까지 보낼 수 있습니다.'); return; }
    dirty.current = true;
    setFiles(next);
  };

  const finalHtml = () => toEmailHtml(html);
  const payload = (draft) => ({
    to, cc, bcc, subject: subject.trim(), html: finalHtml(), priority, read_receipt: receipt, draft,
    draft_uid: draftUid, ...meta,
    forward: mode === 'forward' && fwdParts.length ? { folder: srcFolder, uid: srcUid, parts: fwdParts } : null,
    origin: ['reply', 'replyall', 'forward'].includes(mode) ? { folder: srcFolder, uid: srcUid, kind: mode === 'forward' ? 'forward' : 'reply' } : null,
  });

  const send = async () => {
    if (busy) return;
    const all = [...to, ...cc, ...bcc];
    if (!all.length) { setError('받는 사람을 입력하세요.'); return; }
    const bad = all.find((a) => !isEmail(a.address));
    if (bad) { setError(`메일 주소를 확인하세요: ${bad.address}`); return; }
    if (!subject.trim() && !window.confirm('제목 없이 보낼까요?')) return;
    setBusy('send'); setError('');
    try {
      const r = await webmailService.send(payload(false), files);
      dirty.current = false;
      onDone(r.rejected?.length ? `보냈습니다. 다만 다음 주소는 거부됐습니다: ${r.rejected.join(', ')}` : '메일을 보냈습니다.');
    } catch (problem) { setError(problem?.message || '메일을 보내지 못했습니다.'); setBusy(''); }
  };
  const saveDraft = async () => {
    if (busy) return;
    setBusy('draft'); setError('');
    try {
      const r = await webmailService.send(payload(true), files);
      setDraftUid(r.uid || null); dirty.current = false;
      setNotice(`임시보관함에 저장했습니다 (${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })})`);
    } catch (problem) { setError(problem?.message || '임시 저장하지 못했습니다.'); }
    finally { setBusy(''); }
  };
  const cancel = () => { if (!dirty.current || window.confirm('쓰던 내용을 버리고 나갈까요? (임시 저장하지 않은 내용은 사라집니다)')) onCancel(); };

  const title = { new: '메일 쓰기', reply: '답장', replyall: '전체 답장', forward: '전달', draft: '이어 쓰기' }[mode] || '메일 쓰기';
  return (
    <form
      className={`gw-wm-compose${dragging ? ' is-dragging' : ''}`}
      onSubmit={(e) => { e.preventDefault(); send(); }}
      onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); } }}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { if (e.dataTransfer.files?.length && !e.target.closest?.('.ProseMirror')) { e.preventDefault(); setDragging(false); addFiles([...e.dataTransfer.files]); } else setDragging(false); }}
    >
      <div className="gw-wm-compose-bar">
        <h2>{title}</h2>
        <span className="gw-wm-spacer" />
        {notice && <span className="gw-wm-notice">{notice}</span>}
        <button type="button" className="gw-secondary-button" onClick={cancel} disabled={!!busy}>취소</button>
        <button type="button" className="gw-secondary-button" onClick={saveDraft} disabled={!!busy}>{busy === 'draft' ? '저장 중…' : '임시저장'}</button>
        <button type="submit" className="gw-primary-button" disabled={!!busy}>{busy === 'send' ? '보내는 중…' : '보내기'}</button>
      </div>
      {!fieldsOpen && (
        <button type="button" className="gw-wm-fields-summary" onClick={() => setFieldsOpen(true)} aria-expanded="false" title="받는 사람·제목·첨부 펼치기">
          <span><b>받는 사람</b> {to.length ? `${who(to[0])}${to.length + cc.length + bcc.length > 1 ? ` 외 ${to.length + cc.length + bcc.length - 1}명` : ''}` : (cc.length || bcc.length ? `참조 ${cc.length + bcc.length}명` : '없음')}</span>
          <span className="gw-wm-fields-summary-subject"><b>제목</b> {subject || '(없음)'}</span>
          {(files.length + fwdParts.length) > 0 && <span><b>첨부</b> {files.length + fwdParts.length}개</span>}
          {priority && <em className="gw-wm-badge is-urgent">긴급</em>}
          <span className="gw-wm-fields-toggle" aria-hidden="true">▼ 펼치기</span>
        </button>
      )}
      <div className="gw-wm-fields" hidden={!fieldsOpen}>
        <button type="button" className="gw-wm-fields-fold" onClick={() => setFieldsOpen(false)} aria-expanded="true" title="받는 사람·제목·첨부 접기">▲ 접기</button>
        <div className="gw-wm-field">
          <label htmlFor="wm-to">받는 사람</label>
          <RecipientInput id="wm-to" label="받는 사람" value={to} onChange={(v) => { dirty.current = true; setTo(v); }} autoFocus={mode === 'new' && !presetTo} />
          <button type="button" className="gw-wm-book-btn" onClick={() => setPicker(true)} title="주소록에서 고르기">📇 주소록</button>
          {!showCc && <button type="button" className="gw-wm-link" onClick={() => setShowCc(true)}>참조·숨은참조</button>}
          {picker && <AddressPicker onAdd={addFromBook} onClose={() => setPicker(false)} />}
        </div>
        {showCc && (
          <>
            <div className="gw-wm-field"><label htmlFor="wm-cc">참조</label><RecipientInput id="wm-cc" label="참조" value={cc} onChange={(v) => { dirty.current = true; setCc(v); }} /></div>
            <div className="gw-wm-field"><label htmlFor="wm-bcc">숨은참조</label><RecipientInput id="wm-bcc" label="숨은참조" value={bcc} onChange={(v) => { dirty.current = true; setBcc(v); }} /></div>
          </>
        )}
        <div className="gw-wm-field">
          <label htmlFor="wm-subject">제목</label>
          <input id="wm-subject" className="gw-wm-subject" value={subject} maxLength={300} onChange={(e) => { dirty.current = true; setSubject(e.target.value); }} placeholder="제목" autoFocus={!!presetTo || mode === 'forward'} />
          <label className="gw-wm-check gw-wm-check--inline"><input type="checkbox" checked={priority} onChange={(e) => setPriority(e.target.checked)} /> 긴급</label>
          <label className="gw-wm-check gw-wm-check--inline" title="받는 사람이 열면 확인 메일을 요청합니다(받는 쪽 설정에 따라 안 올 수 있음)"><input type="checkbox" checked={receipt} onChange={(e) => setReceipt(e.target.checked)} /> 수신확인</label>
        </div>
        <div className="gw-wm-field gw-wm-field--files">
          <label>첨부</label>
          <div className="gw-wm-attach">
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => { addFiles([...e.target.files]); e.target.value = ''; }} />
            <button type="button" className="gw-secondary-button" onClick={() => fileRef.current?.click()}>📎 파일 첨부</button>
            <small>여기로 끌어다 놓아도 됩니다 · {sizeLabel(attachTotal)} / 25MB</small>
            {(files.length > 0 || fwdParts.length > 0) && (
              <ul>
                {quote?.attachments.filter((a) => fwdParts.includes(a.id)).map((a) => (
                  <li key={`f-${a.id}`}><span>{fileIcon(a.type, a.name)} {a.name}</span><small>{sizeLabel(a.size)} · 원본 첨부</small><button type="button" onClick={() => setFwdParts(fwdParts.filter((p) => p !== a.id))} aria-label={`${a.name} 빼기`}>×</button></li>
                ))}
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`}><span>{fileIcon(f.type, f.name)} {f.name}</span><small>{sizeLabel(f.size)}</small><button type="button" onClick={() => setFiles(files.filter((_, k) => k !== i))} aria-label={`${f.name} 빼기`}>×</button></li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
      {error && <p className="gw-wm-error" role="alert">{error}</p>}
      {initial === null
        ? <p className="gw-wm-empty">원본 메일을 불러오는 중…</p>
        : <MailEditor key={`${mode}-${srcUid}-${initial.length}`} initialHtml={initial} onChange={(v) => { if (html && v !== html) dirty.current = true; setHtml(v); }} onError={setError} minHeight={300} />}
      <p className="gw-wm-help">보내는 사람: {profile?.name ? `${profile.name} ` : ''}&lt;{status.email}&gt; · Ctrl+Enter 로 보내기</p>
    </form>
  );
}

// ---------------------------------------------------------------- 화면
// ---------------------------------------------------------------- 팝업 메일창(읽기·답장·전달을 창 안에서)
export const openMailWindow = (folder, uid) => {
  const url = `/groupware/webmail-window?folder=${encodeURIComponent(folder)}&uid=${uid}`;
  window.open(url, `mail-${folder}-${uid}`, 'width=1040,height=860,resizable=yes,scrollbars=yes');
};

function MailPopup({ folder, uid, folderInfo, roles, folders, status, onClose, onChanged, onToast }) {
  const [view, setView] = useState({ kind: 'read' });
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && view.kind === 'read') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [view.kind, onClose]);
  return (
    <div className="gw-wm-popup" role="dialog" aria-modal="true" aria-label="메일 창" onMouseDown={(e) => { if (e.target === e.currentTarget && view.kind === 'read') onClose(); }}>
      <div className="gw-wm-popup-card">
        <div className="gw-wm-popup-bar">
          <strong>{view.kind === 'read' ? `✉️ ${folderInfo?.name || '메일'}` : '✏️ 메일 쓰기'}</strong>
          <span className="gw-wm-spacer" />
          {view.kind === 'read' && <button type="button" onClick={() => { openMailWindow(folder, uid); onClose(); }} title="브라우저 새 창으로 따로 열기">↗ 새 창</button>}
          <button type="button" className="gw-wm-x" onClick={onClose} aria-label="닫기">×</button>
        </div>
        <div className="gw-wm-popup-body">
          {view.kind === 'read'
            ? <MailReader folder={folder} folderInfo={folderInfo} roles={roles} folders={folders} uid={uid} onClose={onClose} onChanged={onChanged} onCompose={(mode, src) => setView({ kind: 'compose', mode, src })} />
            : <Compose mode={view.mode} srcFolder={folder} srcUid={view.src} status={status} roles={roles} onDone={(msg) => { onToast(msg); onChanged(); onClose(); }} onCancel={() => setView({ kind: 'read' })} />}
        </div>
      </div>
    </div>
  );
}

export default function WebmailPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [status, setStatus] = useState(null);
  const [boxes, setBoxes] = useState(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [settings, setSettings] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('gw.webmail.side') === 'collapsed'; } catch { return false; } });
  const toggleSide = () => setCollapsed((v) => { try { localStorage.setItem('gw.webmail.side', v ? 'open' : 'collapsed'); } catch { /* 무시 */ } return !v; });
  const [popup, setPopup] = useState(null); // { folder, uid } — 제목을 누르면 팝업 메일창
  // 목록·읽기 경계선 끌어서 폭 조절(저장)
  const [listW, setListW] = useState(() => { try { return Number(localStorage.getItem('gw.webmail.listW')) || 420; } catch { return 420; } });
  const wmRef = useRef(null);
  const startResize = (e) => {
    e.preventDefault();
    const box = wmRef.current?.getBoundingClientRect();
    const sideW = wmRef.current?.querySelector('.gw-wm-side')?.getBoundingClientRect().width || 0;
    if (!box) return;
    let last = listW;
    const move = (ev) => {
      last = Math.round(Math.min(Math.max(ev.clientX - box.left - sideW, 300), box.width - sideW - 420));
      setListW(last);
    };
    const up = () => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
      document.body.classList.remove('gw-wm-resizing');
      try { localStorage.setItem('gw.webmail.listW', String(last)); } catch { /* 무시 */ }
    };
    document.body.classList.add('gw-wm-resizing');
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
  };
  // 메일함(왼쪽)·목록 경계선도 끌어서 폭 조절(저장). 접힌 상태에서는 쓰지 않는다.
  const [sideW, setSideW] = useState(() => { try { return Number(localStorage.getItem('gw.webmail.sideW')) || 224; } catch { return 224; } });
  const startSideResize = (e) => {
    e.preventDefault();
    const box = wmRef.current?.getBoundingClientRect();
    if (!box) return;
    let last = sideW;
    const move = (ev) => { last = Math.round(Math.min(Math.max(ev.clientX - box.left, 170), 420)); setSideW(last); };
    const up = () => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
      document.body.classList.remove('gw-wm-resizing');
      try { localStorage.setItem('gw.webmail.sideW', String(last)); } catch { /* 무시 */ }
    };
    document.body.classList.add('gw-wm-resizing');
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
  };

  const folder = params.get('folder') || 'INBOX';
  const uid = Number(params.get('uid')) || null;
  const compose = params.get('compose');
  const view = params.get('view');
  const composeTo = (list) => go({ compose: 'new', src: null, view: null, to: list.map((a) => (a.name ? `${a.name.replace(/[<>;,]/g, ' ')} <${a.address}>` : a.address)).join('; ') });

  const loadStatus = useCallback(() => webmailService.status().then(setStatus).catch((problem) => setError(problem?.message || '메일 상태를 확인하지 못했습니다.')), []);
  const loadFolders = useCallback(() => webmailService.folders().then(setBoxes).catch((problem) => {
    if (problem?.code === 'webmail_relink' || problem?.code === 'webmail_not_linked') loadStatus();
    else setError(problem?.message || '메일함을 불러오지 못했습니다.');
  }), [loadStatus]);
  useEffect(() => { loadStatus(); }, [loadStatus]);
  useEffect(() => { if (status?.linked) loadFolders(); }, [status?.linked, loadFolders]);
  useEffect(() => {
    const onUnread = () => { if (status?.linked) loadFolders(); };
    window.addEventListener(WEBMAIL_UNREAD_EVENT, onUnread);
    return () => window.removeEventListener(WEBMAIL_UNREAD_EVENT, onUnread);
  }, [status?.linked, loadFolders]);
  useEffect(() => { if (!toast) return undefined; const t = setTimeout(() => setToast(''), 4000); return () => clearTimeout(t); }, [toast]);

  const folders = boxes?.folders || [];
  const roles = boxes?.roles || {};
  const folderInfo = folders.find((f) => f.path === folder) || { path: folder, name: folder };

  const go = (patch, { replace = false } = {}) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v === null || v === undefined || v === '' ? next.delete(k) : next.set(k, String(v))));
    setParams(next, { replace });
  };
  const openFolder = (path) => setParams(new URLSearchParams({ folder: path }));
  const startCompose = (mode, src) => go({ compose: mode, src: src || null, to: null });
  const closeCompose = (message) => {
    go({ compose: null, src: null, to: null });
    if (message) setToast(message);
    loadFolders(); setReloadKey((k) => k + 1);
  };
  const changed = useCallback(() => { loadFolders(); setReloadKey((k) => k + 1); }, [loadFolders]);

  const addFolder = async () => {
    const name = window.prompt('새 메일함 이름');
    if (!name?.trim()) return;
    try { await webmailService.createFolder(name.trim()); loadFolders(); } catch (problem) { setToast(problem?.message || '만들지 못했습니다.'); }
  };
  const deleteFolder = async (f) => {
    if (!window.confirm(`'${f.name}' 메일함을 지울까요? 안의 메일도 함께 지워집니다.`)) return;
    try { await webmailService.deleteFolder(f.path); if (folder === f.path) openFolder('INBOX'); loadFolders(); } catch (problem) { setToast(problem?.message || '지우지 못했습니다.'); }
  };

  if (error && !status) return <div className="gw-wm-gate"><p className="gw-wm-error">{error}</p></div>;
  if (!status) return <div className="gw-wm-gate"><p className="gw-wm-empty">메일을 여는 중…</p></div>;
  if (!status.linked) return <LinkGate status={status} />;

  const quota = boxes?.quota;
  const quotaPct = quota?.limitKb ? Math.min(100, (quota.usedKb / quota.limitKb) * 100) : 0;
  const mode = compose || view === 'contacts' ? 'compose' : uid ? 'read' : 'list';

  return (
    <div ref={wmRef} className={`gw-wm is-${mode}${collapsed ? ' is-side-collapsed' : ''}`} style={{ '--wm-list': `${listW}px`, ...(collapsed ? {} : { '--wm-side': `${sideW}px` }) }}>
      {!collapsed && <div className="gw-wm-side-split" role="separator" aria-orientation="vertical" aria-label="메일함 폭 조절" title="끌어서 폭 조절 (두 번 누르면 처음대로)" onPointerDown={startSideResize} onDoubleClick={() => { setSideW(224); try { localStorage.removeItem('gw.webmail.sideW'); } catch { /* 무시 */ } }} />}
      <button type="button" className="gw-wm-collapse" onClick={toggleSide} title={collapsed ? '메일함 펼치기' : '메일함 접기'} aria-label={collapsed ? '메일함 펼치기' : '메일함 접기'} aria-expanded={!collapsed}>{collapsed ? '›' : '‹'}</button>
      <aside className="gw-wm-side" aria-label="메일함">
        <button type="button" className="gw-primary-button gw-wm-write" onClick={() => startCompose('new')} title="메일 쓰기" aria-label="메일 쓰기">✏️<span className="gw-wm-side-label"> 메일 쓰기</span></button>
        <div className="gw-wm-side-row">
          <button type="button" className="gw-secondary-button gw-wm-write-me" onClick={() => go({ compose: 'new', src: null, to: status.email })}>📝 내게 쓰기</button>
          <button type="button" className="gw-wm-gear" onClick={() => setSettings(true)} title="메일 설정" aria-label="메일 설정">⚙</button>
        </div>
        <nav className="gw-wm-folders">
          <div className={`gw-wm-folder gw-wm-folder--book${view === 'contacts' && !compose ? ' is-active' : ''}`}>
            <button type="button" onClick={() => setParams(new URLSearchParams({ view: 'contacts' }))} title="주소록">
              <span aria-hidden="true">📇</span><span className="gw-wm-folder-name">주소록</span>
            </button>
          </div>
          {!boxes && <p className="gw-wm-empty">메일함 불러오는 중…</p>}
          {folders.map((f) => (
            <div key={f.path} className={`gw-wm-folder${folder === f.path && !compose && view !== 'contacts' ? ' is-active' : ''}`}>
              <button type="button" onClick={() => openFolder(f.path)} aria-current={folder === f.path ? 'page' : undefined} title={`${f.name}${f.unseen ? ` (안 읽음 ${f.unseen})` : ''}`}>
                <span aria-hidden="true">{ICONS[f.role] || '📁'}</span>
                <span className="gw-wm-folder-name">{f.name}</span>
                {f.role !== 'sent' && f.role !== 'trash' && f.role !== 'drafts' && f.unseen > 0 && <span className="gw-wm-count" title={`안 읽음 ${f.unseen}`}>{f.unseen > 999 ? '999+' : f.unseen}</span>}
                {typeof f.total === 'number' && <span className="gw-wm-count is-muted" title={`전체 ${f.total}`}>{f.total > 9999 ? '9999+' : f.total.toLocaleString()}</span>}
              </button>
              {!f.role && <button type="button" className="gw-wm-folder-del" onClick={() => deleteFolder(f)} aria-label={`${f.name} 지우기`}>×</button>}
            </div>
          ))}
          {boxes && <button type="button" className="gw-wm-link gw-wm-add-folder" onClick={addFolder}>＋ 메일함 추가</button>}
          <button type="button" className="gw-wm-gear gw-wm-gear--m" onClick={() => setSettings(true)} title="메일 설정" aria-label="메일 설정">⚙</button>
        </nav>
        {quota && (
          <div className="gw-wm-quota" title={`${(quota.usedKb / 1024).toFixed(0)}MB / ${(quota.limitKb / 1024 / 1024).toFixed(1)}GB`}>
            <div><span style={{ width: `${Math.max(1, quotaPct)}%` }} /></div>
            <small>용량 {(quota.usedKb / 1024).toFixed(0)}MB / {(quota.limitKb / 1024 / 1024).toFixed(0)}GB ({quotaPct.toFixed(1)}%)</small>
          </div>
        )}
      </aside>

      {compose ? (
        <div className="gw-wm-main gw-wm-main--compose">
          <Compose key={params.toString()} mode={compose} srcFolder={folder} srcUid={Number(params.get('src')) || null} presetTo={params.get('to')} status={status} roles={roles} onDone={closeCompose} onCancel={() => closeCompose('')} />
        </div>
      ) : view === 'contacts' ? (
        <div className="gw-wm-main gw-wm-main--contacts">
          <AddressBook onCompose={composeTo} onToast={setToast} />
        </div>
      ) : (
        <>
          <div className="gw-wm-main gw-wm-main--list">
            <MailList folder={folder} folderInfo={folderInfo} roles={roles} folders={folders} selectedUid={uid} reloadKey={reloadKey}
              onOpen={(row, opts) => (folderInfo.role === 'drafts' ? go({ compose: 'draft', src: row.uid }) : opts?.popup ? setPopup({ folder, uid: row.uid }) : go({ uid: row.uid }))} onChanged={loadFolders} />
            <div className="gw-wm-split" role="separator" aria-orientation="vertical" aria-label="목록 폭 조절" title="끌어서 폭 조절 (두 번 누르면 처음대로)" onPointerDown={startResize} onDoubleClick={() => { setListW(420); try { localStorage.removeItem('gw.webmail.listW'); } catch { /* 무시 */ } }} />
          </div>
          <div className="gw-wm-main gw-wm-main--reader">
            {uid
              ? <MailReader key={`${folder}-${uid}`} folder={folder} folderInfo={folderInfo} roles={roles} folders={folders} uid={uid} onClose={() => go({ uid: null })} onChanged={changed} onCompose={startCompose} onPopup={() => setPopup({ folder, uid })} />
              : (
                <div className="gw-wm-placeholder">
                  <div aria-hidden="true">✉️</div>
                  <p>읽을 메일을 고르세요.</p>
                  <small>{folderInfo.total ? `${folderInfo.name} ${folderInfo.total.toLocaleString()}통${folderInfo.unseen ? ` · 안 읽음 ${folderInfo.unseen}통` : ''}` : ''}</small>
                </div>
              )}
          </div>
        </>
      )}

      {popup && (
        <MailPopup key={`${popup.folder}-${popup.uid}`} folder={popup.folder} uid={popup.uid} status={status} roles={roles} folders={folders}
          folderInfo={folders.find((f) => f.path === popup.folder) || folderInfo}
          onClose={() => setPopup(null)} onChanged={changed} onToast={setToast} />
      )}
      {settings && <SettingsDialog status={status} onClose={() => setSettings(false)} onSaved={loadStatus} />}
      {toast && <div className="gw-wm-toast" role="status">{toast}</div>}
    </div>
  );
}
