import { apiFetch, getAccessToken } from '../lib/api.js';

// E-mail(회사 웹메일). 서버: api/routes/webmail.js. 메일 서버(mail.jeakyung.com)에는 Worker 가 대신 붙는다.
export const WEBMAIL_UNREAD_EVENT = 'gw:webmail-unread';
export const WEBMAIL_MAX_ATTACH = 25 * 1024 * 1024;

async function call(path, options) {
  const result = await apiFetch(`/webmail${path}`, options);
  if (result.error) throw result.error;
  return result.data;
}
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

let lastUnread = 0;
export const getWebmailUnread = () => lastUnread;
// 안 읽은 수가 바뀔 때만 알린다(같은 값으로 다시 알리면 화면이 메일함을 또 불러 끊임없이 돈다).
export function announceWebmailUnread(n) {
  if (typeof n !== 'number' || n === lastUnread) return;
  lastUnread = n;
  window.dispatchEvent(new CustomEvent(WEBMAIL_UNREAD_EVENT, { detail: lastUnread }));
}

export const webmailService = {
  status: () => call('/status'),
  // 관리자: 직원별 메일 계정 등록(고정)
  adminAccounts: () => call('/admin/accounts'),
  adminLink: (userId, email, password) => call('/admin/link', { method: 'POST', body: { user_id: userId, email, password } }),
  adminUnlink: (userId) => call('/admin/unlink', { method: 'POST', body: { user_id: userId } }),
  saveSettings: (settings) => call('/settings', { method: 'POST', body: settings }),
  async check(force = false) {
    const r = await call('/check', { method: 'POST', body: { force } });
    if (r?.linked) announceWebmailUnread(r.unseen ?? 0);
    return r;
  },
  async folders() {
    const r = await call('/folders');
    const inbox = r.folders.find((f) => f.role === 'inbox');
    if (inbox) announceWebmailUnread(inbox.unseen);
    return r;
  },
  createFolder: (name) => call('/folders', { method: 'POST', body: { name } }),
  deleteFolder: (name) => call('/folders', { method: 'POST', body: { name, delete: true } }),
  list: ({ folder, page, filter, q, scope }) => call(`/list?${qs({ folder, page, filter, q, scope })}`),
  message: (folder, uid) => call(`/message?${qs({ folder, uid })}`),
  setFlag: (folder, uids, flag, value) => call('/flags', { method: 'POST', body: { folder, uids, flag, value } }),
  markAllRead: (folder) => call('/flags', { method: 'POST', body: { folder, all: true, flag: 'seen', value: true } }),
  move: (folder, uids, to) => call('/move', { method: 'POST', body: { folder, uids, to } }),
  remove: (folder, uids) => call('/move', { method: 'POST', body: { folder, uids, delete: true } }),
  empty: (role) => call('/empty', { method: 'POST', body: { role } }),
  contacts: (q) => call(`/contacts?${qs({ q })}`),

  // data: { to, cc, bcc, subject, html, priority, read_receipt, in_reply_to, references, draft, draft_uid, forward, origin }
  send(data, files = []) {
    const form = new FormData();
    form.append('data', JSON.stringify(data));
    for (const file of files) form.append('files', file, file.name);
    return call('/send', { method: 'POST', body: form });
  },

  async download(path, filename, { open = false } = {}) {
    const token = getAccessToken();
    const response = await fetch(`/api/gw/webmail${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!response.ok) { let msg = '파일을 받지 못했습니다.'; try { msg = (await response.json())?.error?.message || msg; } catch { /* 무시 */ } throw new Error(msg); }
    const cd = response.headers.get('content-disposition') || '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    if (m && !filename) filename = decodeURIComponent(m[1]);
    const meta = { count: Number(response.headers.get('x-export-count') || 0), partial: response.headers.get('x-export-partial') === '1' };
    const url = URL.createObjectURL(await response.blob());
    if (open) { window.open(url, '_blank', 'noopener'); setTimeout(() => URL.revokeObjectURL(url), 60_000); return; }
    const link = document.createElement('a');
    link.href = url; link.download = filename || 'file';
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return meta;
  },
  part: (folder, uid, part, name, open) => webmailService.download(`/part?${qs({ folder, uid, part, inline: open ? 1 : '' })}`, name, { open }),
  raw: (folder, uid) => webmailService.download(`/raw?${qs({ folder, uid })}`, `mail-${uid}.eml`),

  // 메일 내보내기(고른 메일 또는 메일함 전체 → .eml / ZIP) · 가져오기(.eml·.mbox → 메일함)
  exportMail: (folder, uids) => webmailService.download(`/export?${qs({ folder, uids: uids?.length ? uids.join(',') : '' })}`),
  importMail(folder, files) {
    const form = new FormData();
    form.append('folder', folder);
    for (const f of files) form.append('files', f, f.name);
    return call('/import', { method: 'POST', body: form });
  },

  // 주소록
  addressbook: () => call('/addressbook'),
  saveContact: (c) => call('/addressbook/save', { method: 'POST', body: c }),
  deleteContacts: (ids) => call('/addressbook/delete', { method: 'POST', body: { ids } }),
  moveContacts: (ids, groupId) => call('/addressbook/move', { method: 'POST', body: { ids, group_id: groupId || null } }),
  saveCollected: (emails, groupId) => call('/addressbook/collected', { method: 'POST', body: { emails, group_id: groupId || null } }),
  deleteCollected: (emails) => call('/addressbook/collected', { method: 'POST', body: { emails, action: 'delete' } }),
  saveGroup: (name, id) => call('/addressbook/groups', { method: 'POST', body: { name, id } }),
  deleteGroup: (id) => call('/addressbook/groups', { method: 'POST', body: { id, delete: true } }),
  importContacts: (text, format, groupId) => call('/addressbook/import', { method: 'POST', body: { text, format, group_id: groupId || null } }),
  exportContacts: (format, groupId) => webmailService.download(`/addressbook/export?${qs({ format, group: groupId })}`),
};

// 파일 글자 읽기: UTF-8 이 아니면 EUC-KR(엑셀·아웃룩에서 저장한 CSV)로 다시 읽는다.
export async function readTextFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('euc-kr').decode(buf); }
}
