import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext.jsx';
import { enablePush, isIos, isMobile, isStandalone, permission, pushSupported, syncPush, testPush } from '../services/pushService.js';

const HIDE_KEY = 'gw.push.prompt.hiddenUntil';

// 휴대폰으로 그룹웨어에 들어오면 "알림 켜기"를 안내한다. 이미 켜져 있으면 조용히 구독만 맞춘다.
export default function PushSetup() {
  const auth = useAuth();
  const [mode, setMode] = useState(null); // 'ask' | 'ios' | 'done' | null
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (auth.status !== 'approved') return;
    const perm = permission();
    if (perm === 'granted') { syncPush().catch(() => {}); return; }
    if (!isMobile()) return;
    if (Number(localStorage.getItem(HIDE_KEY) || 0) > Date.now()) return;
    if (perm === 'denied') { setMode('ask'); setMessage('알림이 차단되어 있습니다. 브라우저 설정 → 사이트 설정 → 알림에서 jeakyung.com 을 허용해 주세요.'); return; }
    if (isIos() && !isStandalone()) { setMode('ios'); return; }
    if (pushSupported()) setMode('ask');
  }, [auth.status]);

  if (!mode) return null;
  const later = () => { localStorage.setItem(HIDE_KEY, String(Date.now() + 3 * 864e5)); setMode(null); };
  const turnOn = async () => {
    setBusy(true); setMessage('');
    try { await enablePush(); setMode('done'); await testPush().catch(() => {}); }
    catch (e) { setMessage(e?.message || '알림을 켜지 못했습니다.'); }
    finally { setBusy(false); }
  };

  return (
    <aside className="gw-push-setup" role="dialog" aria-label="휴대폰 알림 설정">
      {mode === 'done' ? (
        <>
          <strong>휴대폰 알림이 켜졌습니다</strong>
          <p>시험 알림을 보냈습니다. 이제 결재·공지·사내레터·재경톡·메일이 오면 휴대폰 상단에 알림이 뜹니다.</p>
          <div className="gw-push-setup__actions"><button type="button" className="gw-primary-button" onClick={() => setMode(null)}>확인</button></div>
        </>
      ) : mode === 'ios' ? (
        <>
          <strong>아이폰 알림 받는 방법</strong>
          <p>① 아래쪽 <b>공유 버튼(□↑)</b> → <b>홈 화면에 추가</b><br />② 홈 화면의 <b>재경솔루션</b> 아이콘으로 열기<br />③ 로그인 후 나오는 <b>알림 켜기</b> 누르기</p>
          <div className="gw-push-setup__actions"><button type="button" className="gw-secondary-button" onClick={later}>나중에</button></div>
        </>
      ) : (
        <>
          <strong>휴대폰 알림 켜기</strong>
          <p>결재 요청·공지·사내레터·재경톡·메일이 오면 카톡처럼 휴대폰 상단에 알려 드립니다. 누르면 바로 그 화면이 열립니다.</p>
          {message && <p className="gw-push-setup__error">{message}</p>}
          <div className="gw-push-setup__actions">
            <button type="button" className="gw-primary-button" disabled={busy} onClick={turnOn}>{busy ? '설정 중…' : '알림 켜기'}</button>
            <button type="button" className="gw-secondary-button" onClick={later}>나중에</button>
          </div>
        </>
      )}
    </aside>
  );
}
