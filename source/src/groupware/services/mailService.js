import { requireSupabase } from '../lib/supabase.js';
import { apiFetch, fetchBlobUrl } from '../lib/api.js';

// 재경사서함(사내 쪽지). 서버: api/routes/mail.js.
async function rpc(name, params = {}) {
  const { data, error } = await requireSupabase().rpc(name, params);
  if (error) throw error;
  return data;
}

export const MAIL_UNREAD_CHANGED_EVENT = 'gw:mail-unread-changed';
export const announceMailUnread = () => window.dispatchEvent(new Event(MAIL_UNREAD_CHANGED_EVENT));

export const MAIL_MAX_FILES = 5;
export const MAIL_MAX_TOTAL_BYTES = 30 * 1024 * 1024;

export const mailService = {
  list: (box, before = null) => rpc('mail_list', { p_box: box, p_before: before }).then((rows) => rows ?? []),
  unreadCount: () => rpc('mail_unread_count').then((n) => n ?? 0),
  get: (id) => rpc('mail_get', { p_id: id }).finally(announceMailUnread),
  remove: (ids) => rpc('mail_delete', { p_ids: ids }).finally(announceMailUnread),

  // 보내기: { subject, body(편집기 문서), recipientIds, parentId, files }
  async send({ subject, body, recipientIds, parentId = null, files = [] }) {
    const form = new FormData();
    form.append('subject', subject);
    form.append('body', JSON.stringify(body));
    form.append('recipients', JSON.stringify(recipientIds));
    if (parentId) form.append('parent_id', parentId);
    for (const file of files) form.append('files', file, file.name);
    const result = await apiFetch('/mail/send', { method: 'POST', body: form });
    if (result.error) throw result.error;
    return result.data;
  },

  fileUrl: (attachmentId) => fetchBlobUrl(`/mail/file?id=${encodeURIComponent(attachmentId)}`),

  async saveFile(attachment) {
    const url = await mailService.fileUrl(attachment.id);
    const link = document.createElement('a');
    link.href = url;
    link.download = attachment.name || 'file';
    document.body.appendChild(link);
    link.click();
    link.remove();
  },
};
