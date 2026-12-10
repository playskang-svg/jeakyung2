import { requireSupabase } from '../lib/supabase.js';
import { apiJson } from '../lib/api.js';

export const APPROVAL_STATE_CHANGED_EVENT = 'groupware:approval-state-changed';
const announceApprovalChange = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(APPROVAL_STATE_CHANGED_EVENT)); };

const rpc = async (name, parameters = {}) => {
  const { data, error } = await requireSupabase().rpc(name, parameters);
  if (error) throw error;
  return data;
};

const normalizeVersion = (version) => {
  if (!version) return version;
  const rawFields = Array.isArray(version.form_schema) ? version.form_schema : (version.form_schema?.fields ?? []);
  return { ...version, form_schema: rawFields.map((field) => ({ ...field, key: field.key ?? field.field_key })) };
};

const normalizeCatalog = (catalog) => ({
  ...(catalog ?? {}),
  templates: (catalog?.templates ?? []).map((template) => ({ ...template, version: normalizeVersion(template.version) })),
});

export const approvalService = {
  async getAuthoringCatalog() {
    return normalizeCatalog((await rpc('get_approval_authoring_catalog')) ?? { categories: [], templates: [], users: [] });
  },

  async getCategories() {
    return (await this.getAuthoringCatalog()).categories;
  },

  async getTemplates() {
    return (await this.getAuthoringCatalog()).templates;
  },

  async saveDraft({ documentId = null, templateId, title, bodyJson = {}, formData = {}, lineSchemaOverride = null }) {
    return rpc('save_approval_draft', {
      p_document_id: documentId,
      p_template_id: templateId,
      p_title: title,
      p_body_json: bodyJson,
      p_form_data: formData,
      p_line_schema_override: lineSchemaOverride,
    });
  },

  async createDraft(templateId, _versionId, title, bodyJson, formData) {
    const id = await this.saveDraft({ templateId, title, bodyJson, formData });
    return { id };
  },

  async submitDocument(documentId) {
    await rpc('submit_approval_document_v2', { p_document_id: documentId });
    announceApprovalChange();
  },

  async processAction(documentId, assigneeId, action, opinion = '') {
    const result = await rpc('process_approval_action_v2', { p_document_id: documentId, p_assignee_id: assigneeId, p_action: action, p_opinion: opinion });
    announceApprovalChange();
    return result;
  },

  async processSignedAction(documentId, assigneeId, action, opinion = '', credentialId = null) {
    const result = await rpc('process_signed_approval_action_v2', { p_document_id: documentId, p_assignee_id: assigneeId, p_action: action, p_opinion: opinion, p_credential_id: credentialId });
    announceApprovalChange();
    return result;
  },

  // 서명/도장 이미지: preview_url 은 서버가 서명한 1시간짜리 주소(R2).
  async getCredentials() {
    return apiJson('/approval/credentials');
  },

  async uploadCredential(file, { type, label, isDefault = false }) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file?.type) || file.size < 1 || file.size > 2097152) throw new Error('PNG·JPG·WEBP 이미지만 2MB 이하로 등록할 수 있습니다.');
    const query = new URLSearchParams({ type, label, is_default: isDefault ? '1' : '0' });
    return apiJson(`/approval/credentials?${query}`, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } });
  },

  async archiveCredential(id) {
    await rpc('archive_approval_credential', { p_credential_id: id });
  },

  async getHeaderState() {
    return (await rpc('get_groupware_header_state')) ?? { approval_pending: 0, unread_count: 0, notifications: [] };
  },

  async markNotificationRead(id = null) {
    await rpc('mark_groupware_notification_read', { p_notification_id: id });
  },

  async getDelegations() {
    return (await rpc('get_my_approval_delegations')) ?? [];
  },

  async setReferences(documentId, references) {
    await rpc('set_approval_references', { p_document_id: documentId, p_references: references });
  },

  async getReferences() {
    return (await rpc('get_my_approval_references')) ?? [];
  },

  async markReferenceRead(referenceId) {
    await rpc('mark_approval_reference_read', { p_reference_id: referenceId });
  },

  async addComment(documentId, content) {
    return rpc('add_approval_comment', { p_document_id: documentId, p_content: content });
  },

  async deleteComment(commentId) {
    await rpc('delete_approval_comment', { p_comment_id: commentId });
  },

  // 본문 바이트를 그대로 PUT 한다(서버가 R2 로 스트리밍). 제한: 파일 20MB, 문서당 10개·합계 100MB.
  async uploadAttachment(documentId, file) {
    if (!file || file.size < 1 || file.size > 20971520) throw new Error('파일 용량은 20MB 이하만 첨부할 수 있습니다.');
    return apiJson(`/approval/documents/${encodeURIComponent(documentId)}/attachments?name=${encodeURIComponent(file.name)}`, {
      method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' },
    });
  },

  async deleteAttachment(attachmentId) {
    await rpc('delete_approval_attachment', { p_attachment_id: attachmentId });
  },

  async adminCancelDocument(documentId, reason) {
    await rpc('admin_cancel_approval_document', { p_document_id: documentId, p_reason: reason });
    announceApprovalChange();
  },

  async createDelegation({ delegateUserId, scopeType, templateId = null, startsAt, endsAt, reason }) {
    return rpc('create_approval_delegation', { p_delegate_user_id: delegateUserId, p_scope_type: scopeType, p_template_id: scopeType === 'template' ? templateId : null, p_department_id: null, p_starts_at: startsAt, p_ends_at: endsAt, p_reason: reason });
  },

  async revokeDelegation(id, reason) {
    await rpc('revoke_approval_delegation', { p_delegation_id: id, p_reason: reason });
  },

  async recallDocument(documentId, opinion) {
    await rpc('recall_approval_document_v2', { p_document_id: documentId, p_opinion: opinion });
    announceApprovalChange();
  },

  async archiveDocument(documentId, reason) {
    await rpc('archive_approval_document', { p_document_id: documentId, p_reason: reason });
  },

  async getAvailableActions(documentId) {
    return (await rpc('get_available_approval_actions', { p_document_id: documentId })) ?? {};
  },

  async getHomeSummary() {
    return (await rpc('get_approval_home_summary')) ?? { inbox: 0, outbox: 0, drafts: 0, completed: 0, recent: [] };
  },

  async getUpcoming() {
    const data = await rpc('get_my_approval_upcoming');
    return (data || []).map((row) => ({
      id: row.document_id, document_number: row.document_number, title: row.title, status: row.document_status,
      template_name: row.template_name, drafter_user_id: row.drafter_user_id, drafter_name: row.drafter_name,
      submitted_at: row.submitted_at, step_order: row.step_order, upcoming: true,
    }));
  },

  async getInbox() {
    const data = await rpc('get_my_approval_inbox');
    return (data || []).map((row) => ({
      id: row.document_id,
      document_number: row.document_number,
      title: row.title,
      status: row.document_status,
      template_name: row.template_name,
      drafter_user_id: row.drafter_user_id,
      drafter_name: row.drafter_name,
      submitted_at: row.submitted_at,
      active_line_id: row.active_line_id,
      step_order: row.step_order,
      step_kind: row.step_kind,
      line_mode: row.line_mode,
      assignee_id: row.assignee_id,
      assignee_status: row.assignee_status,
      is_delegated: row.is_delegated,
    }));
  },

  // 문서 상세(열람 권한은 서버가 확인). 첨부·서명 이미지는 서명된 URL, availableActions 도 같은 응답에 들어 있다.
  async getDocument(documentId) {
    const data = await apiJson(`/approval/documents/${encodeURIComponent(documentId)}`);
    return { ...data, template_version: normalizeVersion(data.template_version) };
  },

  // type: drafts | outbox | completed | (그 외 = 열람 가능한 전체)
  async listDocuments(type = '') {
    return apiJson(`/approval/documents?type=${encodeURIComponent(type)}`);
  },

  async getAdminCatalog() {
    return normalizeCatalog((await rpc('get_approval_admin_catalog')) ?? { categories: [], templates: [], users: [] });
  },

  async saveCategory(category) {
    return rpc('manage_approval_category', { p_category: category });
  },

  async saveTemplate(template, formSchema, lineSchema) {
    return rpc('manage_approval_template', { p_template: template, p_form_schema: formSchema, p_line_schema: lineSchema });
  },
};
