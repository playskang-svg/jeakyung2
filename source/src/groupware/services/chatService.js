import { requireSupabase } from '../lib/supabase.js';
import { createChannel } from '../lib/realtime.js';
import { apiFetch, fetchBlobUrl } from '../lib/api.js';

// 재경톡(직원 메신저). 서버: api/routes/chat.js. 모든 대화는 방(1:1 또는 그룹)에 속한다.
async function rpc(name, params = {}) {
  const { data, error } = await requireSupabase().rpc(name, params);
  if (error) throw error;
  return data;
}

// 다른 화면(상단 알림·페이지 버튼)이 안 읽은 수를 다시 세도록 알리는 이벤트.
export const TALK_UNREAD_CHANGED_EVENT = 'gw:talk-unread-changed';
export const announceTalkUnread = () => window.dispatchEvent(new Event(TALK_UNREAD_CHANGED_EVENT));

export const chatService = {
  listRooms: () => rpc('chat_list_rooms').then((rows) => rows ?? []),
  unreadTotal: () => rpc('chat_unread_total').then((n) => n ?? 0),
  openDirect: (userId) => rpc('chat_open_direct', { p_user_id: userId }),
  createGroup: (name, memberIds) => rpc('chat_create_group', { p_name: name, p_member_ids: memberIds }),
  addMembers: (roomId, memberIds) => rpc('chat_add_members', { p_room_id: roomId, p_member_ids: memberIds }),
  renameRoom: (roomId, name) => rpc('chat_rename_room', { p_room_id: roomId, p_name: name }),
  leaveRoom: (roomId) => rpc('chat_leave_room', { p_room_id: roomId }),
  history: (roomId, limit = 100) => rpc('chat_get_history', { p_room_id: roomId, p_limit: limit }).then((r) => ({ messages: r?.messages ?? [], reads: r?.reads ?? [] })),
  send: (roomId, content) => rpc('chat_send_message', { p_room_id: roomId, p_content: content }),
  markRead: (roomId) => rpc('chat_mark_read', { p_room_id: roomId }).finally(announceTalkUnread),

  // 이미지·파일 보내기(서버가 종류·크기를 다시 검사한다). 성공하면 저장된 메시지를 돌려준다.
  async sendFile(roomId, file) {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('room_id', roomId);
    const result = await apiFetch('/chat/upload', { method: 'POST', body: form });
    if (result.error) throw result.error;
    return result.data;
  },

  // 첨부를 로그인 확인 뒤 받아 object URL 로 쓴다(<img> 는 헤더를 못 보낸다). 메시지별로 캐시된다.
  fileUrl(messageId) {
    return fetchBlobUrl(`/chat/file?id=${encodeURIComponent(messageId)}`);
  },

  async saveFile(message) {
    const url = await this.fileUrl(message.id);
    const link = document.createElement('a');
    link.href = url;
    link.download = message.attachment?.name || 'file';
    document.body.appendChild(link);
    link.click();
    link.remove();
  },

  // 실시간: 서버는 그 방 참여자에게만 보낸다. onMessage(새 메시지), onRoom(새 방·방 정보 변경).
  subscribe(userId, { onMessage, onRoom, onRead } = {}) {
    const channel = createChannel(`talk:${userId}:${Math.random().toString(36).slice(2)}`);
    if (onMessage) channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, (payload) => onMessage(payload.new));
    if (onRoom) channel.on('postgres_changes', { event: '*', schema: 'public', table: 'chat_rooms' }, (payload) => payload.new && onRoom(payload.new));
    if (onRead) channel.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_reads' }, (payload) => onRead(payload.new));
    return channel.subscribe();
  },
};
