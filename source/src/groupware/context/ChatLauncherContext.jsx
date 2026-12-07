import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { useAuth } from './AuthContext.jsx';
import { TALK_UNREAD_CHANGED_EVENT, chatService } from '../services/chatService.js';
import { MAIL_UNREAD_CHANGED_EVENT, mailService } from '../services/mailService.js';
import { createChannel } from '../lib/realtime.js';
import { WEBMAIL_UNREAD_EVENT, getWebmailUnread } from '../services/webmailService.js';

// E-mail 받은메일함 안 읽은 수. 화면이 1분마다 새 메일을 확인할 때(LiveAlerts) 갱신된다.
export function useWebmailUnread() {
  const [count, setCount] = useState(getWebmailUnread());
  useEffect(() => {
    const on = (e) => setCount(typeof e.detail === 'number' ? e.detail : getWebmailUnread());
    window.addEventListener(WEBMAIL_UNREAD_EVENT, on);
    return () => window.removeEventListener(WEBMAIL_UNREAD_EVENT, on);
  }, []);
  return count;
}

// 어느 화면에서든 그 직원과의 재경톡 1:1 대화로 간다(접속자 목록·직원 정보 팝업·조직도).
// openChat({ id | profile_id | user_id })
export function useChatLauncher() {
  const navigate = useNavigate();
  return useCallback((person) => {
    const id = person?.profile_id ?? person?.user_id ?? person?.id;
    if (id) navigate(`/talk?with=${encodeURIComponent(id)}`);
  }, [navigate]);
}

// 재경톡 안 읽은 메시지 수. 새 메시지가 오거나 방을 읽으면 다시 센다.
export function useTalkUnread() {
  const { user, status } = useAuth();
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (status !== 'approved' || !user?.id) return undefined;
    let alive = true;
    const refresh = () => chatService.unreadTotal().then((n) => alive && setCount(n)).catch(() => {});
    refresh();
    const channel = chatService.subscribe(user.id, { onMessage: refresh });
    window.addEventListener(TALK_UNREAD_CHANGED_EVENT, refresh);
    return () => { alive = false; channel?.unsubscribe?.(); window.removeEventListener(TALK_UNREAD_CHANGED_EVENT, refresh); };
  }, [status, user?.id]);
  return count;
}

// 사내레터 안 읽은 레터 수. 새 사내레터는 상단 알림으로 들어오므로 그 알림이 오면 다시 센다.
export function useMailUnread() {
  const { user, status } = useAuth();
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (status !== 'approved' || !user?.id) return undefined;
    let alive = true;
    const refresh = () => mailService.unreadCount().then((n) => alive && setCount(n)).catch(() => {});
    refresh();
    const channel = createChannel(`mail-unread:${user.id}:${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'groupware_notifications' }, refresh)
      .subscribe();
    window.addEventListener(MAIL_UNREAD_CHANGED_EVENT, refresh);
    return () => { alive = false; channel?.unsubscribe?.(); window.removeEventListener(MAIL_UNREAD_CHANGED_EVENT, refresh); };
  }, [status, user?.id]);
  return count;
}
