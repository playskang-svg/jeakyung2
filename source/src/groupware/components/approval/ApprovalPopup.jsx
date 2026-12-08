import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';

import { useAuth } from '../../context/AuthContext.jsx';
import { createChannel } from '../../lib/realtime.js';
import { approvalService } from '../../services/approvalService.js';
import CredentialQuickAdd from './CredentialQuickAdd.jsx';

// 결재 차례 팝업: 내 결재 차례가 오거나(결재·합의·협조) 참조·수신 문서가 오면 화면 가운데에 문서를 띄운다.
// 팝업 안에서 바로 승인·반려·보류(결재자) 또는 확인(참조·수신)까지 끝낼 수 있다.
// '나중에'를 누르면 이 창(탭)을 닫을 때까지 같은 문서는 다시 띄우지 않는다.
const SNOOZE_KEY = 'gw.approval.popup.snoozed';
const POLL_MS = 3 * 60_000;

const readSnoozed = () => { try { return new Set(JSON.parse(sessionStorage.getItem(SNOOZE_KEY) || '[]')); } catch { return new Set(); } };
const writeSnoozed = (set) => { try { sessionStorage.setItem(SNOOZE_KEY, JSON.stringify([...set].slice(-200))); } catch { /* 무시 */ } };

const stepKindLabel = (kind) => ({ approval: '결재', agreement: '합의', cooperation: '협조' }[kind] ?? '결재');
const bodyText = (bodyJson) => (bodyJson?.content ?? []).map((n) => (n.content ?? []).map((c) => c.text ?? '').join('')).join('\n').trim();

export default function ApprovalPopup() {
  const { user, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;

  const [queue, setQueue] = useState([]); // { key, kind:'approve'|'reference', documentId, referenceId?, referenceType? }
  const [doc, setDoc] = useState(null);
  const [credentials, setCredentials] = useState([]);
  const [credentialId, setCredentialId] = useState('');
  const [opinion, setOpinion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showCredAdd, setShowCredAdd] = useState(false);

  const refresh = useCallback(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const [inbox, refs] = await Promise.all([
        approvalService.getInbox().catch(() => []),
        approvalService.getReferences().catch(() => []),
      ]);
      const snoozed = readSnoozed();
      const items = [];
      const seen = new Set();
      for (const row of inbox) {
        if (row.assignee_status !== 'pending' || seen.has(row.id)) continue;
        seen.add(row.id);
        items.push({ key: `a:${row.assignee_id}`, kind: 'approve', documentId: row.id });
      }
      for (const r of refs) {
        if (r.read_at || seen.has(r.id)) continue;
        if (!['in_progress', 'held', 'approved', 'completed'].includes(r.status)) continue;
        seen.add(r.id);
        items.push({ key: `r:${r.reference_id}`, kind: 'reference', documentId: r.id, referenceId: r.reference_id, referenceType: r.reference_type });
      }
      setQueue(items.filter((i) => !snoozed.has(i.key)));
    } catch { /* 다음 확인 때 다시 */ }
  }, []);

  useEffect(() => {
    if (status !== 'approved' || !user?.id) return undefined;
    const first = setTimeout(refresh, 1500);
    const timer = setInterval(refresh, POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    const channel = createChannel(`approval-popup:${user.id}:${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'groupware_notifications' }, (payload) => {
        const t = payload?.new?.notification_type || '';
        if (t.startsWith('approval.')) setTimeout(refresh, 400);
      })
      .subscribe();
    return () => { clearTimeout(first); clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); channel?.unsubscribe?.(); };
  }, [status, user?.id, refresh]);

  // 지금 그 문서 화면을 보고 있으면 팝업을 띄우지 않는다.
  const current = useMemo(() => queue.find((q) => pathRef.current !== `/approval/documents/${q.documentId}`) ?? null, [queue, location.pathname]);

  useEffect(() => {
    let alive = true;
    setDoc(null); setError(''); setOpinion(''); setShowCredAdd(false);
    if (!current) return undefined;
    (async () => {
      try {
        const [d, creds] = await Promise.all([
          approvalService.getDocument(current.documentId),
          current.kind === 'approve' ? approvalService.getCredentials().catch(() => []) : Promise.resolve([]),
        ]);
        if (!alive) return;
        setDoc(d);
        setCredentials(creds);
        setCredentialId(creds.find((c) => c.is_default)?.id ?? creds[0]?.id ?? '');
      } catch (e) {
        if (alive) setError(e?.message ?? '문서를 불러오지 못했습니다.');
      }
    })();
    return () => { alive = false; };
  }, [current?.key]);

  const done = (key) => setQueue((prev) => prev.filter((q) => q.key !== key));
  const later = () => { if (!current) return; const s = readSnoozed(); s.add(current.key); writeSnoozed(s); done(current.key); };
  const openDoc = () => { if (!current) return; later(); navigate(`/approval/documents/${current.documentId}`); };

  const assignment = useMemo(() => (doc?.availableActions?.assignments ?? []).find((a) => a.can_approve || a.can_reject || a.can_hold || a.can_release_hold) ?? null, [doc]);

  const act = async (action) => {
    if (!current || !assignment) return;
    setError('');
    if (action === 'approve' && !credentialId) { setShowCredAdd(true); setError('승인하려면 도장이나 서명을 먼저 등록해 주세요.'); return; }
    if ((action === 'reject' || action === 'hold') && opinion.trim().length < 2) { setError(action === 'reject' ? '반려 사유를 2자 이상 적어 주세요.' : '보류 사유를 2자 이상 적어 주세요.'); return; }
    setBusy(true);
    try {
      await approvalService.processSignedAction(current.documentId, assignment.assignee_id, action, opinion.trim(), action === 'approve' ? credentialId : null);
      done(current.key);
      setTimeout(refresh, 300);
    } catch (e) {
      setError(e?.message ?? '결재 처리를 하지 못했습니다.');
    } finally { setBusy(false); }
  };

  const confirmRead = async () => {
    if (!current) return;
    setBusy(true);
    try { await approvalService.markReferenceRead(current.referenceId); done(current.key); }
    catch (e) { setError(e?.message ?? '확인 처리를 하지 못했습니다.'); }
    finally { setBusy(false); }
  };

  if (!current) return null;

  const fields = doc?.template_version?.form_schema ?? [];
  const formData = doc?.revision?.form_data ?? {};
  const text = bodyText(doc?.revision?.body_json);
  const lines = (doc?.lines ?? []).filter((l) => l.revision_id === doc?.current_revision_id).sort((a, b) => a.step_order - b.step_order);
  const isApprove = current.kind === 'approve';
  const heading = isApprove
    ? `${stepKindLabel(assignment?.step_kind)} 차례입니다`
    : (current.referenceType === 'reader' ? '수신 문서가 도착했습니다' : '참조 문서가 도착했습니다');
  const selectedCred = credentials.find((c) => c.id === credentialId);

  return createPortal(
    <div className="gw-appr-pop" role="dialog" aria-modal="true" aria-labelledby="gw-appr-pop-title">
      <div className="gw-appr-pop-card">
        <header className="gw-appr-pop-head">
          <span className={`gw-appr-pop-badge ${isApprove ? 'is-approve' : 'is-ref'}`}>{isApprove ? '✍️ 결재' : '📄 ' + (current.referenceType === 'reader' ? '수신' : '참조')}</span>
          <strong id="gw-appr-pop-title">{heading}</strong>
          {queue.length > 1 && <span className="gw-appr-pop-count">대기 {queue.length}건</span>}
          <button type="button" className="gw-appr-pop-x" aria-label="나중에" onClick={later}>×</button>
        </header>

        {!doc && !error && <p className="gw-empty-state" role="status">문서를 불러오고 있습니다…</p>}
        {doc && (
          <div className="gw-appr-pop-body">
            <h2>{doc.title}</h2>
            <p className="gw-appr-pop-meta">{doc.document_number ? `${doc.document_number} · ` : ''}{doc.template?.name ?? ''}{doc.revision?.drafter_snapshot?.name ? ` · 기안 ${doc.revision.drafter_snapshot.name}` : ''}</p>
            {lines.length > 0 && (
              <ol className="gw-appr-pop-line">
                {lines.map((l) => {
                  const names = (l.assignees ?? []).map((a) => a.assignee_snapshot?.name).filter(Boolean).join(', ');
                  return <li key={l.id} className={`is-${l.status}`}><b>{stepKindLabel(l.step_kind)}</b>{names || `${l.step_order}단계`}</li>;
                })}
              </ol>
            )}
            {fields.length > 0 && (
              <dl className="gw-appr-pop-fields">
                {fields.filter((f) => String(formData[f.key] ?? '').trim()).map((f) => (
                  <div key={f.key}><dt>{f.label}</dt><dd>{String(formData[f.key])}</dd></div>
                ))}
              </dl>
            )}
            {text && <div className="gw-appr-pop-text">{text}</div>}
            {doc.attachments?.length > 0 && (
              <ul className="gw-appr-pop-files">
                {doc.attachments.map((a) => <li key={a.id}><a href={a.download_url} target="_blank" rel="noreferrer">📎 {a.original_name}</a></li>)}
              </ul>
            )}
          </div>
        )}

        {isApprove && doc && assignment && (
          <div className="gw-appr-pop-act">
            <div className="gw-appr-pop-sign">
              {credentials.length > 0 ? (
                <>
                  <select value={credentialId} onChange={(e) => setCredentialId(e.target.value)} aria-label="도장·서명 선택">
                    {credentials.map((c) => <option key={c.id} value={c.id}>{c.label} · {c.credential_type === 'stamp' ? '도장' : '서명'}</option>)}
                  </select>
                  {selectedCred?.preview_url && <img src={selectedCred.preview_url} alt="선택한 도장·서명" />}
                  <button type="button" className="gw-link-button" onClick={() => setShowCredAdd((v) => !v)}>+ 새로 등록</button>
                </>
              ) : (
                <span className="gw-appr-pop-warn">등록된 도장·서명이 없습니다. 아래에서 바로 등록하세요.</span>
              )}
            </div>
            {(showCredAdd || credentials.length === 0) && (
              <CredentialQuickAdd compact existingCount={credentials.length}
                onSaved={(items) => { setCredentials(items); setCredentialId(items.find((c) => c.is_default)?.id ?? items[0]?.id ?? ''); setShowCredAdd(false); setError(''); }}
                onCancel={credentials.length ? () => setShowCredAdd(false) : undefined} />
            )}
            <textarea className="gw-appr-pop-opinion" rows="2" value={opinion} onChange={(e) => setOpinion(e.target.value)} placeholder="의견 (반려·보류 시 사유 필수)" />
          </div>
        )}

        {error && <p className="gw-form-status" role="alert">{error}</p>}

        <footer className="gw-appr-pop-foot">
          <button type="button" className="gw-secondary-button" onClick={later}>나중에</button>
          <button type="button" className="gw-secondary-button" onClick={openDoc}>문서 전체 보기</button>
          <span style={{ flex: 1 }} />
          {isApprove ? (
            <>
              {assignment?.can_hold && <button type="button" className="gw-secondary-button" disabled={busy} onClick={() => act('hold')}>보류</button>}
              {assignment?.can_release_hold && <button type="button" className="gw-secondary-button" disabled={busy} onClick={() => act('release_hold')}>보류 해제</button>}
              {assignment?.can_reject && <button type="button" className="gw-secondary-button gw-secondary-button--danger" disabled={busy} onClick={() => act('reject')}>반려</button>}
              {assignment?.can_approve && <button type="button" className="gw-primary-button" disabled={busy} onClick={() => act('approve')}>{busy ? '처리 중…' : '승인'}</button>}
            </>
          ) : (
            <button type="button" className="gw-primary-button" disabled={busy || !doc} onClick={confirmRead}>확인했습니다</button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}
