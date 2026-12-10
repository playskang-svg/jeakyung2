import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext.jsx';
import { enablePush, isIos, isMobile, isStandalone, kakaoStatus, permission, pushSupported, startKakaoLink, syncPush, testPush } from '../services/pushService.js';

const HIDE_KEY = 'gw.push.prompt.hiddenUntil';

// 알림을 아직 안 켠 직원에게 한 번 안내한다: ① 카카오톡으로 받기(가입 없이, 아이폰도 바로) ② 이 휴대폰 알림 켜기(웹 푸시).
export default function PushSetup() {
  const auth = useAuth();
  const [show, setShow] = useState(false);
  const [kakao, setKakao] = useState({ configured: false, linked: false });
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (auth.status !== 'approved') return;
    let alive = true;
    (async () => {
      const perm = permission();
      if (perm === 'granted') syncPush().catch(() => {});
      const k = await kakaoStatus().catch(() => ({ configured: false, linked: false }));
      if (!alive) return;
      setKakao(k);
      if (k.linked || perm === 'granted') return;
      if (Number(localStorage.getItem(HIDE_KEY) || 0) > Date.now()) return;
      if (window.location.pathname.endsWith('/profile')) return; // 내 프로필에는 같은 설정 칸이 있다
      setShow(true);
    })();
    return () => { alive = false; };
  }, [auth.status]);

  if (!show) return null;
  const later = () => { localStorage.setItem(HIDE_KEY, String(Date.now() + 3 * 864e5)); setShow(false); };
  const canPush = isMobile() && pushSupported() && !(isIos() && !isStandalone()) && permission() !== 'denied';
  const kakaoOn = async () => { setBusy(true); setMessage(''); try { await startKakaoLink(); } catch (e) { setMessage(e?.message || '카카오 연결을 시작하지 못했습니다.'); setBusy(false); } };
  const pushOn = async () => {
    setBusy(true); setMessage('');
    try { await enablePush(); await testPush().catch(() => {}); setDone('휴대폰 알림이 켜졌습니다. 시험 알림을 보냈습니다.'); }
    catch (e) { setMessage(e?.message || '알림을 켜지 못했습니다.'); }
    finally { setBusy(false); }
  };

  return (
    <aside className="gw-push-setup" role="dialog" aria-label="알림 받기 설정">
      {done ? (
        <>
          <strong>알림 설정 완료</strong>
          <p>{done}</p>
          <div className="gw-push-setup__actions"><button type="button" className="gw-primary-button" onClick={() => setShow(false)}>확인</button></div>
        </>
      ) : (
        <>
          <strong>결재·공지 알림 받기</strong>
          <p>결재 요청·공지·사내레터·재경톡·메일이 오면 바로 알려 드립니다. 알림의 <b>열기</b>를 누르면 그 화면이 열립니다.</p>
          {kakao.configured && <p className="gw-push-setup__hint">카카오톡으로 받기: 내 카카오톡 '나와의 채팅'으로 옵니다. 가입 없이 한 번 동의만 하면 됩니다(아이폰도 바로 가능).</p>}
          {message && <p className="gw-push-setup__error">{message}</p>}
          <div className="gw-push-setup__actions">
            {kakao.configured && <button type="button" className="gw-primary-button gw-kakao-button" disabled={busy} onClick={kakaoOn}>카카오톡으로 받기</button>}
            {canPush && <button type="button" className={kakao.configured ? 'gw-secondary-button' : 'gw-primary-button'} disabled={busy} onClick={pushOn}>휴대폰 알림 켜기</button>}
            <button type="button" className="gw-secondary-button" onClick={later}>나중에</button>
          </div>
        </>
      )}
    </aside>
  );
}
