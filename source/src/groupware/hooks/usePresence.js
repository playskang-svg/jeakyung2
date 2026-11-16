import { useState, useEffect } from 'react';
import { createChannel } from '../lib/realtime';
import { useAuth } from '../context/AuthContext';

export function usePresence() {
  const { user } = useAuth();
  const [onlineUsers, setOnlineUsers] = useState([]);

  useEffect(() => {
    if (!user) {
      setOnlineUsers([]);
      return;
    }

    // 접속자 명단은 서버(PresenceHub)가 세션으로 확인한 신원으로 만든다. track() 페이로드는 호환용일 뿐 서버에 보내지 않는다.
    const channel = createChannel('online-users');

    channel
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        const users = Object.values(state).map((presenceList) => presenceList[0]);
        
        // Remove duplicates and self (optional, but let's keep self for now and filter in UI if needed)
        const uniqueUsers = Array.from(new Map(users.map(u => [u.user_id, u])).values());
        
        // Sort: current user first, then alphabetically
        uniqueUsers.sort((a, b) => {
          if (a.user_id === user.id) return -1;
          if (b.user_id === user.id) return 1;
          return (a.name || '').localeCompare(b.name || '');
        });

        setOnlineUsers(uniqueUsers);
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await channel.track({
            user_id: user.id,
            name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'Unknown',
            department: user.user_metadata?.department || '',
            online_at: new Date().toISOString()
          });
        }
      });

    return () => {
      channel.unsubscribe();
    };
  }, [user]);

  return { onlineUsers };
}
