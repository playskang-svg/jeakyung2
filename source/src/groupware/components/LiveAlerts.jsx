import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';

import { useAuth } from '../context/AuthContext.jsx';
import { createChannel } from '../lib/realtime.js';
import { chatService } from '../services/chatService.js';
import { webmailService } from '../services/webmailService.js';

// 실시간 미니팝업: E-mail·레터·재경톡이 오면 화면 가운데에 작은 창을 띄운다. 사용자가 '확인'(그 화면으로) 또는 '닫기'를 누를 때까지 남는다.
// 상단 알림(벨)은 그대로 쌓이고, 이 창은 그 위에 더해지는 즉시 알림이다.
// E-mail 은 메일 서버가 알려 주지 않으므로, 화면이 열려 있는 동안 1분마다(창을 다시 볼 때도) 새 메일을 확인한다.
const KIND = {
  webmail: { icon: '✉️', label: 'E-mail' },
  mail: { icon: '📨', label: '사내레터' },
  talk: { icon: '💬', label: '재경톡' },
};
const MAX_SHOWN = 4;
const CHECK_MS = 60_000;
const IDLE_CHECK_MS = 10 * 60_000;

function chime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    [880, 1320].forEach((freq, i) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.08, now + i * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.12); osc.stop(now + i * 0.12 + 0.3);
    });
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch { /* 소리를 못 내도 괜찮다 */ }
}

const ago = (t) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  return new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
};

export default function LiveAlerts() {
  const { user, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;
  const [alerts, setAlerts] = useState([]);
  const [, tick] = useState(0);

  const push = useCallback((alert) => {
    setAlerts((prev) => {
      // 같은 대화방의 톡은 한 장으로 묶고 개수만 올린다.
      if (alert.group) {
        const i = prev.findIndex((a) => a.group === alert.group);
        if (i >= 0) {
          const next = [...prev];
          next[i] = { ...next[i], message: alert.message, at: alert.at, count: (next[i].count || 1) + 1 };
          return [next[i], ...next.filter((_, k) => k !== i)];
        }
      }
      if (prev.some((a) => a.id === alert.id)) return prev;
      return [alert, ...prev].slice(0, 30);
    });
    chime();
  }, []);

  // 레터·E-mail: 상단 알림이 새로 쌓이면
  useEffect(() => {
    if (status !== 'approved' || !user?.id) return undefined;
    const channel = createChannel(`live-alerts:${user.id}:${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'groupware_notifications' }, (payload) => {
        const n = payload?.new;
        if (!n || !KIND[n.notification_type]) return;
        push({ id: n.id, kind: n.notification_type, title: n.title, message: n.message, route: n.route, at: Date.now() });
      })
      .subscribe();
    return () => channel?.unsubscribe?.();
  }, [status, user?.id, push]);

  // 재경톡: 지금 그 대화방을 보고 있지 않으면
  useEffect(() => {
    if (status !== 'approved' || !user?.id) return undefined;
    const channel = chatService.subscribe(user.id, {
      onMessage: (m) => {
        if (!m || m.sender_id === user.id || pathRef.current === `/talk/${m.room_id}`) return;
        const preview = m.attachment ? (m.attachment.is_image ? '사진을 보냈습니다' : `파일: ${m.attachment.name}`) : m.content;
        push({ id: m.id, group: `talk:${m.room_id}`, kind: 'talk', title: m.sender_name || '직원', message: preview, route: `/talk/${m.room_id}`, at: Date.now() });
      },
    });
    return () => channel?.unsubscribe?.();
  }, [status, user?.id, push]);

  // E-mail 새 메일 확인(서버가 새 메일을 상단 알림으로 쌓고 실시간으로 보내 준다 → 위 구독이 팝업을 띄운다)
  useEffect(() => {
    if (status !== 'approved' || !user?.id) return undefined;
    let alive = true; let timer; let linked = true;
    const run = async () => {
      if (!alive) return;
      if (document.visibilityState === 'visible') {
        try { const r = await webmailService.check(); linked = !!r?.linked; } catch { /* 다음에 다시 */ }
      }
      if (alive) timer = setTimeout(run, linked ? CHECK_MS : IDLE_CHECK_MS);
    };
    timer = setTimeout(run, 2500);
    const onVisible = () => { if (document.visibilityState === 'visible' && linked) { clearTimeout(timer); run(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [status, user?.id]);

  useEffect(() => {
    if (!alerts.length) return undefined;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    const onKey = (e) => { if (e.key === 'Escape') setAlerts((prev) => prev.slice(1)); };
    document.addEventListener('keydown', onKey);
    return () => { clearInterval(t); document.removeEventListener('keydown', onKey); };
  }, [alerts.length]);

  if (!alerts.length) return null;
  const dismiss = (id) => setAlerts((prev) => prev.filter((a) => a.id !== id));
  const open = (a) => { dismiss(a.id); if (a.route) navigate(a.route); };
  const shown = alerts.slice(0, MAX_SHOWN);

  return createPortal(
    <div className="gw-live" role="region" aria-label="새 알림" aria-live="assertive">
      <div className="gw-live-stack">
        {alerts.length > 1 && (
          <div className="gw-live-head">
            <strong>새 알림 {alerts.length}개</strong>
            <button type="button" onClick={() => setAlerts([])}>모두 닫기</button>
          </div>
        )}
        {shown.map((a, i) => {
          const kind = KIND[a.kind] || KIND.mail;
          return (
            <div key={a.id} className={`gw-live-card is-${a.kind}`} role="alertdialog" aria-labelledby={`live-${a.id}`} style={{ '--i': i }}>
              <div className="gw-live-icon" aria-hidden="true">{kind.icon}</div>
              <div className="gw-live-text">
                <span className="gw-live-kind">{kind.label}{a.count > 1 ? ` · ${a.count}개` : ''}<time>{ago(a.at)}</time></span>
                <strong id={`live-${a.id}`}>{a.title}</strong>
                {a.message && <p>{a.message}</p>}
              </div>
              <div className="gw-live-actions">
                <button type="button" className="gw-live-ok" onClick={() => open(a)}>확인</button>
                <button type="button" className="gw-live-close" onClick={() => dismiss(a.id)}>닫기</button>
              </div>
            </div>
          );
        })}
        {alerts.length > MAX_SHOWN && <p className="gw-live-more">+ {alerts.length - MAX_SHOWN}개 더 · 상단 알림에서 모두 볼 수 있습니다</p>}
      </div>
    </div>,
    document.body,
  );
}
