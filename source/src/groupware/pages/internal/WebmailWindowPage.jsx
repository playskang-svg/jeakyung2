import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { webmailService } from '../../services/webmailService.js';
import { Compose, MailReader } from './WebmailPage.jsx';

// 브라우저 새 창으로 연 메일(그룹웨어 상단·메뉴 없이 메일만). 읽기·답장·전달·삭제를 이 창에서 한다.
// 주소: /groupware/webmail-window?folder=INBOX&uid=123
export default function WebmailWindowPage() {
  const [params] = useSearchParams();
  const folder = params.get('folder') || 'INBOX';
  const uid = Number(params.get('uid')) || null;
  const [status, setStatus] = useState(null);
  const [boxes, setBoxes] = useState(null);
  const [view, setView] = useState({ kind: 'read' });
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    webmailService.status().then(setStatus).catch((p) => setError(p?.message || '메일을 열지 못했습니다.'));
    webmailService.folders().then(setBoxes).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!toast) return undefined; const t = setTimeout(() => setToast(''), 4000); return () => clearTimeout(t); }, [toast]);

  const folders = boxes?.folders || [];
  const roles = boxes?.roles || {};
  const folderInfo = folders.find((f) => f.path === folder) || { path: folder, name: folder };
  // 같은 메일을 열어 둔 원래 화면에도 바뀐 것을 알린다.
  const notifyOpener = () => { try { window.opener?.dispatchEvent(new CustomEvent('gw:webmail-unread')); } catch { /* 무시 */ } };
  const close = () => { notifyOpener(); window.close(); };

  if (error) return <div className="gw-wm-gate"><p className="gw-wm-error">{error}</p></div>;
  if (!status) return <div className="gw-wm-gate"><p className="gw-wm-empty">메일을 여는 중…</p></div>;
  if (!status.linked) return <div className="gw-wm-gate"><p>메일 계정이 등록되지 않았습니다. 관리자에게 문의하세요.</p></div>;
  if (!uid) return <div className="gw-wm-gate"><p>열 메일이 없습니다.</p></div>;

  return (
    <div className="gw-wm-window">
      <div className="gw-wm-popup-bar">
        <strong>{view.kind === 'read' ? `✉️ ${folderInfo.name}` : '✏️ 메일 쓰기'}</strong>
        <span className="gw-wm-spacer" />
        <button type="button" className="gw-wm-x" onClick={close} aria-label="창 닫기">×</button>
      </div>
      <div className="gw-wm-popup-body">
        {view.kind === 'read'
          ? <MailReader folder={folder} folderInfo={folderInfo} roles={roles} folders={folders} uid={uid} onClose={close} onChanged={notifyOpener} onCompose={(mode, src) => setView({ kind: 'compose', mode, src })} />
          : <Compose mode={view.mode} srcFolder={folder} srcUid={view.src} status={status} roles={roles} onDone={(msg) => { setToast(msg); setView({ kind: 'read' }); notifyOpener(); }} onCancel={() => setView({ kind: 'read' })} />}
      </div>
      {toast && <div className="gw-wm-toast" role="status">{toast}</div>}
    </div>
  );
}
