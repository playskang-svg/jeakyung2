import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { approvalService } from '../../services/approvalService.js';
import { useAuth } from '../../context/AuthContext.jsx';
import CredentialQuickAdd from '../../components/approval/CredentialQuickAdd.jsx';

function bodyToText(bodyJson) {
  return (bodyJson?.content ?? []).flatMap((node) => node.content ?? []).map((node) => node.text ?? '').join('\n');
}

function textToBody(value) {
  return { type: 'doc', content: String(value || '').split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })) };
}

export default function ApprovalDraftPage({ isEdit = false }) {
  const { documentId } = useParams();
  const navigate = useNavigate();
  const auth = useAuth();
  const [catalog, setCatalog] = useState({ templates: [], users: [] });
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [formData, setFormData] = useState({});
  const [customLines, setCustomLines] = useState(null);
  const [approverSearch, setApproverSearch] = useState('');
  const [references, setReferences] = useState([]);
  const [referenceSearch, setReferenceSearch] = useState('');
  const [attachmentFiles, setAttachmentFiles] = useState([]);
  const [existingAttachments, setExistingAttachments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState('');
  const [credentials, setCredentials] = useState([]);
  const [showCredAdd, setShowCredAdd] = useState(false);

  useEffect(() => { approvalService.getCredentials().then(setCredentials).catch(() => setCredentials([])); }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const nextCatalog = await approvalService.getAuthoringCatalog();
        if (!active) return;
        setCatalog(nextCatalog);
        if (isEdit && documentId) {
          const documentValue = await approvalService.getDocument(documentId);
          if (!active) return;
          setSelectedTemplateId(documentValue.template_id);
          setTitle(documentValue.title ?? '');
          setBody(bodyToText(documentValue.revision?.body_json));
          setFormData(documentValue.revision?.form_data ?? {});
          setExistingAttachments(documentValue.attachments ?? []);

          // 결재선 복원: revision lines → draft_line_schema 순으로 폴백
          let loadedCustomLines = null;
          if (documentValue.lines && documentValue.lines.length > 0) {
            const revisionLines = documentValue.lines
              .filter((line) => line.revision_id === documentValue.current_revision_id)
              .sort((a, b) => a.step_order - b.step_order);
            if (revisionLines.length > 0) {
              loadedCustomLines = revisionLines.map((line, index) => ({
                step_order: index + 1,
                step_kind: line.step_kind,
                line_mode: line.line_mode,
                required_count: line.required_count,
                is_blocking: line.is_blocking,
                assignee_user_ids: (line.assignees ?? []).map((item) => item.assigned_user_id),
              }));
            }
          }
          if (!loadedCustomLines && Array.isArray(documentValue.draft_line_schema) && documentValue.draft_line_schema.length > 0) {
            loadedCustomLines = documentValue.draft_line_schema.map((line, index) => ({
              step_order: index + 1,
              step_kind: line.step_kind ?? 'approval',
              line_mode: line.line_mode ?? 'sequential',
              required_count: line.required_count ?? 1,
              is_blocking: line.is_blocking ?? true,
              assignee_user_ids: (line.assignees ?? []).flatMap((item) => (item.user_id ? [item.user_id] : [])),
            }));
          }
          setCustomLines(loadedCustomLines);
          setReferences((documentValue.references ?? []).map((item) => ({ user_id: item.user_id, reference_type: item.reference_type })));
        } else {
          setSelectedTemplateId(nextCatalog.templates[0]?.id ?? '');
        }
      } catch (error) {
        if (active) setStatus(error?.message ?? '기안 작성 정보를 불러오지 못했습니다.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [documentId, isEdit]);

  const [savedPresets, setSavedPresets] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('jeakyung-approval-presets') || '[]');
    } catch {
      return [];
    }
  });

  const selectedTemplate = catalog.templates.find((item) => item.id === selectedTemplateId) ?? null;
  const fields = Array.isArray(selectedTemplate?.version?.form_schema) ? selectedTemplate.version.form_schema : [];
  const lines = Array.isArray(selectedTemplate?.version?.line_schema) ? selectedTemplate.version.line_schema : [];
  const userNames = useMemo(() => Object.fromEntries(catalog.users.map((item) => [item.id, item.name])), [catalog.users]);

  // 주요 결재자 (대표이사, 사장, 이사, 지사장, 본부장, 팀장 등 사원/대리가 아닌 직원)
  const executiveUsers = useMemo(() => {
    const selected = new Set((customLines ?? []).flatMap((line) => line.assignee_user_ids ?? []));
    const ranks = ['대표', '사장', '임원', '이사', '전무', '상무', '지사장', '본부장', '센터장', '팀장', '부장', '차장', '과장', '관리자'];
    const candidates = catalog.users.filter((u) => {
      if (u.id === auth.user?.id || selected.has(u.id)) return false;
      const pos = `${u.position_name ?? ''} ${u.job_title_name ?? ''} ${u.department_name ?? ''} ${u.name ?? ''}`;
      return ranks.some((r) => pos.includes(r)) || (!pos.includes('사원') && !pos.includes('대리'));
    });
    return candidates.length > 0 ? candidates : catalog.users.filter((u) => u.id !== auth.user?.id && !selected.has(u.id));
  }, [catalog.users, customLines, auth.user?.id]);

  const saveCurrentPreset = () => {
    if (!customLines || customLines.length === 0) {
      alert('저장할 결재선이 없습니다. 먼저 결재자를 추가해 주세요.');
      return;
    }
    const name = window.prompt('저장할 결재선 이름을 입력하세요. (예: 팀장-이사-대표이사 결재선)');
    if (!name || !name.trim()) return;
    const newPreset = {
      id: crypto.randomUUID(),
      name: name.trim(),
      lines: customLines.map((l) => ({ assignee_user_ids: l.assignee_user_ids })),
    };
    const next = [newPreset, ...savedPresets.filter((p) => p.name !== name.trim())].slice(0, 15);
    setSavedPresets(next);
    try { localStorage.setItem('jeakyung-approval-presets', JSON.stringify(next)); } catch {}
  };

  const applyPreset = (preset) => {
    if (!preset || !preset.lines) return;
    setCustomLines(
      preset.lines.map((l, index) => ({
        step_order: index + 1,
        step_kind: 'approval',
        line_mode: 'sequential',
        required_count: 1,
        is_blocking: true,
        assignee_user_ids: l.assignee_user_ids ?? [],
      }))
    );
  };

  const approverResults = useMemo(() => {
    const term = approverSearch.trim().toLowerCase();
    if (term.length < 1) return [];
    const selected = new Set((customLines ?? []).flatMap((line) => line.assignee_user_ids ?? []));
    return catalog.users
      .filter((user) => user.id !== auth.user?.id && !selected.has(user.id) && `${user.name} ${user.department_name ?? ''} ${user.position_name ?? ''}`.toLowerCase().includes(term))
      .slice(0, 8);
  }, [approverSearch, catalog.users, customLines, auth.user?.id]);

  const referenceResults = useMemo(() => {
    const term = referenceSearch.trim().toLowerCase();
    if (!term) return [];
    const selected = new Set(references.map((item) => item.user_id));
    return catalog.users
      .filter((user) => user.id !== auth.user?.id && !selected.has(user.id) && `${user.name} ${user.department_name ?? ''} ${user.position_name ?? ''}`.toLowerCase().includes(term))
      .slice(0, 8);
  }, [referenceSearch, references, catalog.users, auth.user?.id]);

  const save = async ({ submit = false } = {}) => {
    if (!selectedTemplate) { setStatus('사용 가능한 결재 양식이 없습니다.'); return; }
    if (!title.trim()) { setStatus('제목을 입력해 주세요.'); return; }
    const missingField = fields.find((field) => field.required && !String(formData[field.key] ?? '').trim());
    if (missingField) { setStatus(`${missingField.label} 항목을 입력해 주세요.`); return; }
    if (customLines !== null && customLines.length === 0) { setStatus('결재자를 한 명 이상 지정해 주세요.'); return; }
    setSubmitting(true);
    setStatus('');
    try {
      // 1. 기안 저장
      const savedId = await approvalService.saveDraft({
        documentId: isEdit ? documentId : null,
        templateId: selectedTemplate.id,
        title: title.trim(),
        bodyJson: textToBody(body),
        formData,
        lineSchemaOverride: customLines,
      });

      // 2. 참조자 설정
      await approvalService.setReferences(savedId, references);

      // 3. 첨부파일 업로드 (개별 실패를 모아서 나중에 알림, 기안 제출 자체는 계속)
      const uploadErrors = [];
      const successFiles = [];
      for (const file of attachmentFiles) {
        try {
          await approvalService.uploadAttachment(savedId, file);
          successFiles.push(file);
        } catch (uploadError) {
          uploadErrors.push(`${file.name}: ${uploadError?.message ?? '업로드 실패'}`);
        }
      }
      setAttachmentFiles([]);

      if (customLines && customLines.length > 0) {
        try {
          const recent = {
            id: 'recent-last',
            name: `최근 사용 결재선 (${customLines.length}명)`,
            lines: customLines.map((l) => ({ assignee_user_ids: l.assignee_user_ids })),
          };
          localStorage.setItem('jeakyung-approval-recent', JSON.stringify(recent));
        } catch {}
      }

      if (submit) {
        // 4. 기안 제출
        await approvalService.submitDocument(savedId);
        if (uploadErrors.length > 0) {
          // 첨부파일 일부 실패했지만 기안은 제출됨
          alert(`기안이 제출되었습니다.\n\n다음 첨부파일은 등록에 실패했습니다:\n${uploadErrors.join('\n')}`);
        }
        navigate('/approval/outbox');
      } else {
        const freshDoc = await approvalService.getDocument(savedId);
        setExistingAttachments(freshDoc.attachments ?? []);
        if (!isEdit) {
          navigate(`/approval/documents/${savedId}/edit`, { replace: true });
        } else if (uploadErrors.length > 0) {
          setStatus(`임시 저장했습니다. 단, 일부 파일 첨부에 실패했습니다:\n${uploadErrors.join(' / ')}`);
        } else {
          setStatus('임시 저장했습니다.');
        }
      }
    } catch (error) {
      setStatus(formatApprovalError(error));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <p className="gw-empty-state" role="status">기안 작성 화면을 불러오고 있습니다.</p>;
  if (!loading && catalog.templates.length === 0) return <div className="gw-notice gw-notice--warning">게시된 결재 양식이 없습니다. 관리자에게 양식 발행을 요청해 주세요.</div>;

  const userLabel = (u) => `${u.name} · ${u.position_name || u.job_title_name || '직급 미등록'}${u.department_name ? ` (${u.department_name})` : ''}`;
  const usedIds = new Set([...(customLines ?? []).flatMap((l) => l.assignee_user_ids ?? []), ...references.map((r) => r.user_id)]);
  const pickable = catalog.users.filter((u) => u.id !== auth.user?.id && !usedIds.has(u.id));
  const RANKS = ['대표', '사장', '이사', '전무', '상무', '지사장', '본부장', '센터장', '팀장', '부장', '차장', '과장'];
  const execs = pickable.filter((u) => RANKS.some((r) => `${u.position_name ?? ''} ${u.job_title_name ?? ''}`.includes(r)));
  const execIds = new Set(execs.map((u) => u.id));
  const addApprover = (userId) => {
    if (!userId) return;
    setCustomLines((cur) => {
      const base = cur ?? [];
      return [...base, { step_order: base.length + 1, step_kind: 'approval', line_mode: 'sequential', required_count: 1, is_blocking: true, assignee_user_ids: [userId] }];
    });
  };
  const addRef = (userId, type) => { if (userId && !references.some((r) => r.user_id === userId)) setReferences((cur) => [...cur, { user_id: userId, reference_type: type }]); };
  const recentPreset = (() => { try { return JSON.parse(localStorage.getItem('jeakyung-approval-recent') || 'null'); } catch { return null; } })();
  const presetOptions = [...(recentPreset ? [recentPreset] : []), ...savedPresets];
  const nameOf = (id) => catalog.users.find((u) => u.id === id)?.name ?? '지정 사용자';
  const defaultCred = credentials.find((c) => c.is_default) ?? credentials[0];

  const UserPicker = ({ placeholder, onPick }) => (
    <select className="gw-line-picker" value="" onChange={(e) => { onPick(e.target.value); e.target.value = ''; }} aria-label={placeholder}>
      <option value="">{placeholder}</option>
      {execs.length > 0 && (
        <optgroup label="주요 결재자">
          {execs.map((u) => <option key={`x-${u.id}`} value={u.id}>{userLabel(u)}</option>)}
        </optgroup>
      )}
      <optgroup label={execs.length > 0 ? '그 외 직원' : '직원'}>
        {pickable.filter((u) => !execIds.has(u.id)).map((u) => <option key={u.id} value={u.id}>{userLabel(u)}</option>)}
      </optgroup>
    </select>
  );

  return (
    <article className="gw-approval-page gw-draft-simple" aria-labelledby="approval-draft-title">
      <header className="gw-draft-bar">
        <h1 id="approval-draft-title">{isEdit ? '기안서 수정' : '새 기안'}</h1>
        <div className="gw-draft-cred">
          {defaultCred ? (
            <>{defaultCred.preview_url && <img src={defaultCred.preview_url} alt="내 결재 도장·서명" />}<span>{defaultCred.label}</span></>
          ) : <span className="gw-draft-cred-none">도장·서명 미등록</span>}
          <button type="button" className="gw-link-button" onClick={() => setShowCredAdd((v) => !v)}>{defaultCred ? '변경·추가' : '지금 등록'}</button>
        </div>
        <div className="gw-draft-bar-actions">
          <button className="gw-secondary-button" type="button" onClick={() => navigate('/approval/outbox')}>목록</button>
          <button className="gw-secondary-button" type="button" disabled={submitting} onClick={() => save()}>임시 저장</button>
          <button className="gw-primary-button" type="button" disabled={submitting} onClick={() => save({ submit: true })}>{submitting ? '처리 중…' : '기안 올리기'}</button>
        </div>
      </header>

      {showCredAdd && (
        <section className="gw-approval-card gw-draft-cred-add">
          <CredentialQuickAdd existingCount={credentials.length} onSaved={(items) => { setCredentials(items); setShowCredAdd(false); }} onCancel={() => setShowCredAdd(false)} />
        </section>
      )}

      <section className="gw-approval-card gw-draft-sheet">
        <div className="gw-draft-row">
          <label className="gw-draft-label" htmlFor="draft-template">양식</label>
          <select id="draft-template" value={selectedTemplateId} disabled={isEdit} onChange={(event) => { setSelectedTemplateId(event.target.value); setFormData({}); setCustomLines(null); }}>
            {catalog.templates.map((item) => <option key={item.id} value={item.id}>{item.category_name} · {item.name}</option>)}
          </select>
        </div>
        <div className="gw-draft-row">
          <label className="gw-draft-label" htmlFor="draft-title">제목</label>
          <input id="draft-title" maxLength="240" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="기안서 제목" />
        </div>

        {/* 결재선: 한 줄씩, 칩 + 선택 상자 */}
        <div className="gw-draft-row gw-draft-line">
          <span className="gw-draft-label">결재</span>
          <div className="gw-chip-row">
            {customLines === null ? (
              lines.length > 0
                ? lines.map((line, index) => <span key={`d-${index}`} className="gw-chip is-default">{index + 1}. {lineTargetLabel(line, userNames)}</span>)
                : <span className="gw-chip-hint">결재자를 고르세요</span>
            ) : customLines.map((line, index) => (
              <span key={`${line.assignee_user_ids?.[0]}-${index}`} className="gw-chip is-approver">
                <b>{index + 1}</b>{nameOf(line.assignee_user_ids?.[0])}
                {index > 0 && <button type="button" aria-label="앞으로" onClick={() => setCustomLines(moveItem(customLines, index, index - 1))}>‹</button>}
                {index < customLines.length - 1 && <button type="button" aria-label="뒤로" onClick={() => setCustomLines(moveItem(customLines, index, index + 1))}>›</button>}
                <button type="button" aria-label="빼기" onClick={() => setCustomLines(customLines.filter((_, i) => i !== index).map((l, i) => ({ ...l, step_order: i + 1 })))}>×</button>
              </span>
            ))}
            <UserPicker placeholder="+ 결재자" onPick={addApprover} />
            {presetOptions.length > 0 && (
              <select className="gw-line-picker is-preset" value="" aria-label="저장한 결재선 불러오기" onChange={(e) => { applyPreset(presetOptions.find((p) => p.id === e.target.value)); e.target.value = ''; }}>
                <option value="">저장한 결재선</option>
                {presetOptions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
            {customLines?.length > 0 && <button type="button" className="gw-link-button" onClick={saveCurrentPreset}>결재선 저장</button>}
            {customLines !== null && lines.length > 0 && <button type="button" className="gw-link-button" onClick={() => setCustomLines(null)}>양식 기본값</button>}
          </div>
        </div>
        <div className="gw-draft-row gw-draft-line">
          <span className="gw-draft-label">참조</span>
          <div className="gw-chip-row">
            {references.filter((r) => r.reference_type === 'reference').map((r) => (
              <span key={r.user_id} className="gw-chip">{nameOf(r.user_id)}<button type="button" aria-label="빼기" onClick={() => setReferences((cur) => cur.filter((c) => c.user_id !== r.user_id))}>×</button></span>
            ))}
            <UserPicker placeholder="+ 참조자" onPick={(id) => addRef(id, 'reference')} />
          </div>
        </div>
        <div className="gw-draft-row gw-draft-line">
          <span className="gw-draft-label">수신</span>
          <div className="gw-chip-row">
            {references.filter((r) => r.reference_type === 'reader').map((r) => (
              <span key={r.user_id} className="gw-chip">{nameOf(r.user_id)}<button type="button" aria-label="빼기" onClick={() => setReferences((cur) => cur.filter((c) => c.user_id !== r.user_id))}>×</button></span>
            ))}
            <UserPicker placeholder="+ 수신자" onPick={(id) => addRef(id, 'reader')} />
          </div>
        </div>
        <p className="gw-draft-note">기안을 올리면 결재자는 자기 차례에, 참조·수신자는 바로 팝업으로 문서를 받습니다.</p>
      </section>

      {/* 양식 입력: 위에서 아래로 한 줄씩, 넓게 */}
      <section className="gw-approval-card gw-draft-sheet">
        {fields.map((field) => (
          <ApprovalField key={field.key} field={field} value={formData[field.key] ?? ''} onChange={(value) => setFormData((cur) => ({ ...cur, [field.key]: value }))} />
        ))}
        <div className="gw-draft-row gw-draft-row--stack">
          <label className="gw-draft-label" htmlFor="draft-body">{fields.length === 0 ? '품의 내용' : '내용'}</label>
          <textarea id="draft-body" className={`gw-draft-body${fields.length === 0 ? ' gw-draft-body--full' : ''}`} value={body} onChange={(event) => setBody(event.target.value)} onInput={autoGrow} placeholder={fields.length === 0 ? BODY_GUIDE : '기안 배경, 요청 사항, 참고 내용을 적어 주세요.'} />
        </div>
        <div className="gw-draft-row">
          <span className="gw-draft-label">첨부</span>
          <div className="gw-draft-files">
            {existingAttachments.map((item) => (
              <span key={item.id} className="gw-chip">
                <a href={item.download_url} target="_blank" rel="noreferrer">📎 {item.original_name}</a>
                <button type="button" aria-label="첨부 삭제" onClick={async () => {
                  try { await approvalService.deleteAttachment(item.id); setExistingAttachments((prev) => prev.filter((a) => a.id !== item.id)); }
                  catch (error) { setStatus(`첨부파일 삭제에 실패했습니다. ${error?.message ?? ''}`); }
                }}>×</button>
              </span>
            ))}
            {attachmentFiles.map((file) => <span key={`${file.name}-${file.size}`} className="gw-chip is-new">📎 {file.name} <small>{formatBytes(file.size)}</small></span>)}
            <label className="gw-link-button gw-file-pick">+ 파일 (최대 10개, 20MB)
              <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.txt,.zip,.docx,.xlsx,.hwp,.pptx" onChange={(event) => setAttachmentFiles(Array.from(event.target.files ?? []).slice(0, 10))} />
            </label>
          </div>
        </div>
      </section>

      <div className="gw-draft-foot">
        <button className="gw-secondary-button" type="button" onClick={() => navigate('/approval/outbox')}>목록</button>
        <button className="gw-secondary-button" type="button" disabled={submitting} onClick={() => save()}>임시 저장</button>
        <button className="gw-primary-button" type="button" disabled={submitting} onClick={() => save({ submit: true })}>{submitting ? '처리 중…' : '기안 올리기'}</button>
      </div>

      {status && <p className="gw-form-status" role="status">{status}</p>}
    </article>
  );
}

// 양식 필드가 없는 품의서는 이 한 칸에 목적부터 요청 사항까지 이어서 쓴다.
const BODY_GUIDE = [
  '1. 품의 목적: 무엇을 왜 결재받으려는지 한두 줄로 적어 주세요.',
  '2. 추진 배경·현황: 지금까지의 경과와 현재 상황',
  '3. 세부 내용: 진행 방법, 대상, 범위',
  '4. 소요 금액·일정: 금액(VAT 포함 여부), 희망 처리일',
  '5. 요청 사항: 결재를 요청드리는 내용',
  '',
  '첨부: 관련 자료가 있으면 아래 첨부에 올려 주세요.',
].join('\n');

function autoGrow(event) {
  const el = event.currentTarget;
  const min = el.classList.contains('gw-draft-body--full') ? 640 : 360;
  el.style.height = 'auto';
  el.style.height = `${Math.max(el.scrollHeight, min)}px`;
}

function moveItem(items, from, to) {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next.map((line, index) => ({ ...line, step_order: index + 1 }));
}

function formatBytes(value) {
  if (value < 1024) return `${value} B`;
  if (value < 1048576) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1048576).toFixed(1)} MB`;
}

function ApprovalField({ field, value, onChange }) {
  const common = { id: `f-${field.key}`, required: Boolean(field.required), value, onChange: (event) => onChange(event.target.value) };
  const label = <label className="gw-draft-label" htmlFor={`f-${field.key}`}>{field.label}{field.required ? ' *' : ''}</label>;
  if (field.type === 'textarea') return <div className="gw-draft-row gw-draft-row--stack">{label}<textarea {...common} className="gw-draft-area" onInput={autoGrow} /></div>;
  if (field.type === 'select') return <div className="gw-draft-row">{label}<select {...common}><option value="">선택</option>{(field.options ?? []).map((option) => <option key={option.value ?? option} value={option.value ?? option}>{option.label ?? option}</option>)}</select></div>;
  return <div className="gw-draft-row">{label}<input type={['number', 'date', 'text'].includes(field.type) ? field.type : 'text'} {...common} /></div>;
}

const stepKindLabel = (kind) => ({ approval: '결재', agreement: '합의', cooperation: '협조' }[kind] ?? kind);
const lineModeLabel = (line) => line.line_mode === 'parallel_required_count' ? `${line.required_count ?? 1}명 승인` : line.line_mode === 'parallel_all' ? '전원 승인' : '순차 처리';
function lineTargetLabel(line, userNames) {
  if (Array.isArray(line.assignee_user_ids)) return line.assignee_user_ids.map((id) => userNames[id] ?? '지정 사용자').join(', ');
  if (line.target_type === 'management') return '관리자 중 1명';
  if (line.target_type === 'drafter_department_head') return '기안자 부서장';
  return line.target_id || '양식 지정 대상';
}

function formatApprovalError(error) {
  const message = String(error?.message || '');
  if (message.includes('approval_line_has_no_assignee')) return '결재선에 결재자가 지정되지 않았습니다. [직접 지정] 버튼을 눌러 결재자를 선택해 주세요.';
  if (message.includes('approval_line_required')) return '최소 1명 이상의 결재자를 결재선에 포함해야 합니다.';
  if (message.includes('approval_required_count_exceeds_assignees')) return '결재선 인원이 양식의 최소 승인 필요 인원보다 적습니다.';
  if (message.includes('approval_template_unavailable')) return '선택한 결재 양식을 현재 사용할 수 없습니다.';
  if (message.includes('approved_member_required')) return '승인된 조직원만 기안서를 작성할 수 있습니다.';
  if (message.includes('approval_submit_denied')) return '본인이 작성한 임시 저장/반려/회수 문서만 기안 제출할 수 있습니다.';
  if (message.includes('approval_draft_update_denied')) return '임시 저장, 반려 또는 회수된 본인 문서만 수정할 수 있습니다.';
  if (message.includes('invalid_approval_title')) return '제목은 1~240자 이내로 입력해 주세요.';
  return `처리하지 못했습니다. ${error?.message ?? '입력값과 결재선을 확인해 주세요.'}`;
}
