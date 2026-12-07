import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { useAuth } from '../../context/AuthContext.jsx';
import { useMailUnread } from '../../context/ChatLauncherContext.jsx';
import { MAIL_MAX_FILES, MAIL_MAX_TOTAL_BYTES, mailService } from '../../services/mailService.js';
import PeoplePicker from '../../components/messenger/PeoplePicker.jsx';
import BoardPostEditor from '../../components/editor/BoardPostEditor.jsx';
import BoardDocumentRenderer from '../../components/editor/BoardDocumentRenderer.jsx';
import { CHAT_ACCEPT, CHAT_ALLOWED, CHAT_MAX_BYTES, sizeLabel } from '../../components/messenger/ChatBubbles.jsx';

// 사내레터(사내 레터). 왼쪽 메뉴(레터 쓰기·전체·받은·보낸), 오른쪽에 목록 → 누르면 그 자리에서 읽기.
// 주소(box 는 지금 보고 있는 사내레터이라 읽기·쓰기 화면의 '목록으로'가 그 함으로 돌아간다):
//   /mailbox?box=all    전체(받은+보낸)   /mailbox?box=inbox  받은 레터함   /mailbox?box=sent  보낸 레터함
//   /mailbox?compose=1  레터 쓰기        &reply=<id>[&all=1] 답장(보낸 사람에게만 / 전체 답장)
//   /mailbox/<id>?box=… 레터 읽기(받는 사람이 열면 읽음 처리, 상단 알림도 읽음)

const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] };
// 레터 편집기는 게시판 편집기를 쓴다. 사진 올리기는 끄고(첨부로 보낸다), 붙여넣은 사진은 안내만 한다.
const MAIL_EDITOR_BOARD = { id: null, board_type: 'mail', settings: { allow_images: false, max_inline_images: 1, max_inline_image_size_mb: 1, max_total_attachment_mb: 1 } };
const refuseInlineImage = async () => { throw new Error('사진은 아래 ‘파일 첨부’로 보내 주세요.'); };

const dateLabel = (iso) => {
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('ko-KR', { year: '2-digit', month: 'numeric', day: 'numeric' });
};
const fullDate = (iso) => new Date(iso).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
const reSubject = (subject) => (/^re:/i.test(subject) ? subject : `RE: ${subject}`);
const BOXES = { all: '전체 레터함', inbox: '받은 레터함', sent: '보낸 레터함' };
const EMPTY_TEXT = { all: '주고받은 레터가 없습니다.', inbox: '받은 레터가 없습니다.', sent: '보낸 레터가 없습니다.' };
const listUrl = (box) => `/mailbox?box=${box || 'inbox'}`;

function AttachmentItem({ attachment }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!attachment.is_image || attachment.archived) return undefined;
    let alive = true;
    mailService.fileUrl(attachment.id).then((url) => alive && setSrc(url)).catch(() => {});
    return () => { alive = false; };
  }, [attachment.id, attachment.is_image, attachment.archived]);
  if (attachment.archived) {
    return (
      <li className="gw-mail-file is-archived">
        <span><strong>{attachment.name}</strong><small>10일이 지나 구글 드라이브로 옮겼습니다.</small></span>
        {attachment.drive_url && <a href={attachment.drive_url} target="_blank" rel="noopener noreferrer">드라이브에서 열기 ↗</a>}
      </li>
    );
  }
  const save = async () => {
    setError('');
    try { await mailService.saveFile(attachment); } catch (problem) { setError(problem?.code === 'file_archived' ? '구글 드라이브로 옮겨졌습니다.' : '파일을 받을 수 없습니다.'); }
  };
  return (
    <li className="gw-mail-file">
      {src && <a href={src} target="_blank" rel="noopener noreferrer" className="gw-mail-file-thumb"><img src={src} alt={attachment.name} /></a>}
      <button type="button" onClick={save}>
        <strong>{attachment.name}</strong><small>{sizeLabel(attachment.size)} · 눌러서 받기</small>
      </button>
      {error && <small className="gw-mail-error">{error}</small>}
    </li>
  );
}

function MailList({ box, unread }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(() => new Set());

  const load = useCallback(async (before = null) => {
    setError('');
    try {
      const page = await mailService.list(box, before);
      setRows((prev) => (before ? [...prev, ...page] : page));
      setMore(page.length >= 50);
    } catch { setError('레터 목록을 불러오지 못했습니다.'); }
    finally { setLoading(false); }
  }, [box]);
  useEffect(() => { setLoading(true); setRows([]); setPicked(new Set()); load(); }, [load]);
  // 새 사내레터가 오면(안 읽은 수가 바뀌면) 받은 레터함을 다시 받는다.
  useEffect(() => { if (box !== 'sent' && !loading) load(); }, [unread]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id) => setPicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const remove = async () => {
    if (!picked.size || !window.confirm(`고른 레터 ${picked.size}통을 내 사서함에서 지울까요? 상대방 사서함에는 남습니다.`)) return;
    try { await mailService.remove([...picked]); setRows((prev) => prev.filter((r) => !picked.has(r.id))); setPicked(new Set()); }
    catch (problem) { setError(problem?.message || '지우지 못했습니다.'); }
  };

  return (
    <section className="gw-mail-list" aria-label={BOXES[box]}>
      <div className="gw-mail-list-tools">
        <h2 className="gw-mail-list-title">{BOXES[box]}</h2>
        <label className="gw-mail-check-all">
          <input type="checkbox" checked={rows.length > 0 && picked.size === rows.length} onChange={(event) => setPicked(event.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} aria-label="모두 고르기" />
        </label>
        <button type="button" className="gw-secondary-button" disabled={!picked.size} onClick={remove}>지우기{picked.size ? ` (${picked.size})` : ''}</button>
      </div>
      {error && <p className="gw-mail-error" role="alert">{error}</p>}
      {loading && <p className="gw-mail-empty">불러오는 중…</p>}
      {!loading && rows.length === 0 && !error && <p className="gw-mail-empty">{EMPTY_TEXT[box]}</p>}
      <ul>
        {rows.map((row) => {
          const out = row.direction === 'out';
          const isUnread = !out && !row.read_at;
          const who = out
            ? `${row.recipient_names || ''}${row.recipient_count > 3 ? ` 외 ${row.recipient_count - 3}명` : ''}`
            : row.sender_name;
          return (
            <li key={row.id} className={`gw-mail-row${isUnread ? ' is-unread' : ''}`}>
              <input type="checkbox" checked={picked.has(row.id)} onChange={() => toggle(row.id)} aria-label={`${row.subject} 고르기`} />
              <button type="button" className="gw-mail-row-main" onClick={() => navigate(`/mailbox/${row.id}?box=${box}`)}>
                <span className="gw-mail-row-who">
                  {isUnread && <span className="gw-mail-dot" aria-label="안 읽음" />}
                  {box === 'all' && <span className={`gw-mail-dir is-${row.direction}`}>{out ? '보냄' : '받음'}</span>}
                  {out && box !== 'all' && <small>받는 사람</small>}
                  {who || '(알 수 없음)'}
                </span>
                <span className="gw-mail-row-subject">
                  <strong>{row.subject}</strong>
                  {row.attachment_count > 0 && <span className="gw-mail-clip" aria-label={`첨부 ${row.attachment_count}개`}>📎{row.attachment_count}</span>}
                  {row.preview && <small>{row.preview}</small>}
                </span>
                <span className="gw-mail-row-meta">
                  <time dateTime={row.created_at}>{dateLabel(row.created_at)}</time>
                  {out && <small>{row.read_count}/{row.recipient_count} 읽음</small>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {more && <button type="button" className="gw-secondary-button gw-mail-more" onClick={() => load(rows.at(-1)?.created_at)}>이전 레터 더 보기</button>}
    </section>
  );
}

function MailView({ id, box }) {
  const navigate = useNavigate();
  const [mail, setMail] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    setMail(null); setError('');
    mailService.get(id).then((m) => alive && setMail(m)).catch((problem) => alive && setError(problem?.message || '레터를 불러오지 못했습니다.'));
    return () => { alive = false; };
  }, [id]);

  if (error) return <div className="gw-mail-view"><div className="gw-mail-view-tools"><Link to={listUrl(box)} className="gw-secondary-button">‹ 목록으로</Link></div><p className="gw-mail-error" role="alert">{error}</p></div>;
  if (!mail) return <div className="gw-mail-view"><p className="gw-mail-empty">불러오는 중…</p></div>;

  const remove = async () => {
    if (!window.confirm('이 레터를 내 사서함에서 지울까요? 상대방 사서함에는 남습니다.')) return;
    await mailService.remove([mail.id]);
    navigate(back);
  };
  const back = listUrl(box || (mail.is_sender && !mail.is_recipient ? 'sent' : 'inbox'));

  return (
    <article className="gw-mail-view">
      <div className="gw-mail-view-tools">
        <Link to={back} className="gw-secondary-button">‹ 목록으로</Link>
        <span className="gw-mail-view-spacer" />
        {mail.is_recipient && <button type="button" className="gw-primary-button" onClick={() => navigate(`/mailbox?compose=1&reply=${mail.id}&box=${box || 'inbox'}`)}>답장</button>}
        {mail.recipients.length > 1 || mail.is_sender
          ? <button type="button" className="gw-secondary-button" onClick={() => navigate(`/mailbox?compose=1&reply=${mail.id}&all=1&box=${box || 'inbox'}`)}>전체 답장</button>
          : null}
        <button type="button" className="gw-secondary-button" onClick={remove}>지우기</button>
      </div>
      <header className="gw-mail-view-head">
        <h2>{mail.subject}</h2>
        <dl>
          <div><dt>보낸 사람</dt><dd>{mail.sender.display_name}{mail.sender.department_name && <small> · {mail.sender.department_name}</small>}</dd></div>
          <div><dt>받는 사람</dt><dd className="gw-mail-to">
            {mail.recipients.map((r) => (
              <span key={r.user_id} className={mail.is_sender ? (r.read_at ? 'is-read' : 'is-unread') : ''} title={mail.is_sender ? (r.read_at ? `${fullDate(r.read_at)} 읽음` : '아직 안 읽음') : undefined}>
                {r.display_name}{mail.is_sender && <small>{r.read_at ? ' 읽음' : ' 안 읽음'}</small>}
              </span>
            ))}
          </dd></div>
          <div><dt>보낸 시각</dt><dd><time dateTime={mail.created_at}>{fullDate(mail.created_at)}</time></dd></div>
        </dl>
      </header>
      <div className="gw-mail-body"><BoardDocumentRenderer documentValue={mail.body} /></div>
      {mail.attachments.length > 0 && (
        <section className="gw-mail-files" aria-label="첨부파일">
          <h3>첨부 {mail.attachments.length}개</h3>
          <ul>{mail.attachments.map((a) => <AttachmentItem key={a.id} attachment={a} />)}</ul>
        </section>
      )}
    </article>
  );
}

function Compose({ replyId, replyAll, box }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [to, setTo] = useState([]);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState(EMPTY_DOC);
  const [initial, setInitial] = useState(replyId ? null : EMPTY_DOC);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  // 답장: 받는 사람·제목을 채우고, 원래 레터를 본문 아래에 인용한다.
  useEffect(() => {
    if (!replyId) return;
    let alive = true;
    mailService.get(replyId).then((m) => {
      if (!alive) return;
      const people = [m.sender, ...(replyAll ? m.recipients : [])]
        .filter((p, i, list) => p.user_id !== user?.id && list.findIndex((q) => q.user_id === p.user_id) === i)
        .map((p) => ({ id: p.user_id, display_name: p.display_name, department_name: p.department_name }));
      setTo(people);
      setSubject(reSubject(m.subject));
      const quoted = {
        type: 'doc',
        content: [
          { type: 'paragraph' },
          { type: 'paragraph' },
          { type: 'paragraph', content: [{ type: 'text', text: `----- 원본 레터 · ${m.sender.display_name} · ${fullDate(m.created_at)} -----` }] },
          { type: 'blockquote', content: m.body?.content?.length ? m.body.content : [{ type: 'paragraph' }] },
        ],
      };
      setBody(quoted); setInitial(quoted);
    }).catch(() => alive && setInitial(EMPTY_DOC));
    return () => { alive = false; };
  }, [replyId, replyAll, user?.id]);

  const addFiles = (list) => {
    setError('');
    const next = [...files];
    for (const file of list) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!CHAT_ALLOWED.has(ext)) { setError(`이 종류의 파일은 보낼 수 없습니다: ${file.name}`); continue; }
      if (file.size < 1) { setError(`빈 파일은 보낼 수 없습니다: ${file.name}`); continue; }
      if (file.size > CHAT_MAX_BYTES) { setError(`파일은 하나에 20MB까지 보낼 수 있습니다: ${file.name}`); continue; }
      next.push(file);
    }
    if (next.length > MAIL_MAX_FILES) { setError(`첨부는 ${MAIL_MAX_FILES}개까지 보낼 수 있습니다.`); next.length = MAIL_MAX_FILES; }
    if (next.reduce((sum, f) => sum + f.size, 0) > MAIL_MAX_TOTAL_BYTES) { setError('첨부는 모두 합쳐 30MB까지 보낼 수 있습니다.'); return; }
    setFiles(next);
  };

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!to.length) return setError('받는 사람을 고르세요.');
    if (!subject.trim()) return setError('제목을 입력하세요.');
    setBusy(true); setError('');
    try {
      const sent = await mailService.send({ subject: subject.trim(), body, recipientIds: to.map((p) => p.id), parentId: replyId, files });
      navigate(`/mailbox/${sent.id}?box=sent`, { replace: true });
    } catch (problem) { setError(problem?.message || '레터를 보내지 못했습니다.'); setBusy(false); }
  };

  return (
    <form className="gw-mail-compose" onSubmit={submit}>
      <div className="gw-mail-view-tools">
        <Link to={listUrl(box)} className="gw-secondary-button">‹ 목록으로</Link>
        <h2 className="gw-mail-list-title">{replyId ? (replyAll ? '전체 답장' : '답장') : '레터 쓰기'}</h2>
      </div>
      <div className="gw-mail-compose-row">
        <span className="gw-mail-compose-label">받는 사람</span>
        <PeoplePicker value={to} onChange={setTo} label="받는 사람" />
      </div>
      <label className="gw-mail-compose-row">
        <span className="gw-mail-compose-label">제목</span>
        <input className="gw-mail-subject" value={subject} maxLength={200} onChange={(event) => setSubject(event.target.value)} placeholder="제목" required />
      </label>
      <div className="gw-mail-compose-editor">
        {initial
          ? <BoardPostEditor key={replyId || 'new'} board={MAIL_EDITOR_BOARD} postId={replyId || 'mail'} initialDocument={initial} onChange={setBody} onImageIdsChange={() => {}} uploadImage={refuseInlineImage} />
          : <p className="gw-mail-empty">원본 레터를 불러오는 중…</p>}
      </div>
      <div className="gw-mail-compose-files">
        <input ref={fileRef} type="file" multiple accept={CHAT_ACCEPT} hidden onChange={(event) => { addFiles([...event.target.files]); event.target.value = ''; }} />
        <button type="button" className="gw-secondary-button" onClick={() => fileRef.current?.click()} disabled={files.length >= MAIL_MAX_FILES}>📎 파일 첨부</button>
        <small>사진·문서 {MAIL_MAX_FILES}개, 합쳐서 30MB까지 · 첨부는 10일 뒤 구글 드라이브로 옮겨집니다.</small>
        {files.length > 0 && (
          <ul>
            {files.map((file, index) => (
              <li key={`${file.name}-${index}`}>
                <span>{file.name}</span><small>{sizeLabel(file.size)}</small>
                <button type="button" onClick={() => setFiles(files.filter((_, i) => i !== index))} aria-label={`${file.name} 빼기`}>×</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && <p className="gw-mail-error" role="alert">{error}</p>}
      <div className="gw-mail-compose-actions">
        <button type="button" className="gw-secondary-button" onClick={() => navigate(listUrl(box))} disabled={busy}>취소</button>
        <button type="submit" className="gw-primary-button" disabled={busy}>{busy ? '보내는 중…' : `보내기${to.length ? ` (${to.length}명)` : ''}`}</button>
      </div>
    </form>
  );
}

export default function MailboxPage() {
  const { messageId } = useParams();
  const [params] = useSearchParams();
  const unread = useMailUnread();
  const boxParam = params.get('box');
  const box = BOXES[boxParam] ? boxParam : 'inbox';
  const composing = params.get('compose') === '1';
  const current = composing ? 'compose' : box;
  const menu = [
    ['all', '📂', '전체'],
    ['inbox', '📥', '받은 레터함'],
    ['sent', '📤', '보낸 레터함'],
  ];

  return (
    <div className="gw-mail">
      <aside className="gw-mail-side" aria-label="사내레터 메뉴">
        <h1>사내레터</h1>
        <Link to={`/mailbox?compose=1&box=${box}`} className={`gw-primary-button gw-mail-write${current === 'compose' && !params.get('reply') ? ' is-active' : ''}`}>✏️ 레터 쓰기</Link>
        <nav className="gw-mail-menu">
          {menu.map(([key, icon, label]) => {
            const active = !composing && box === key;
            return (
              <Link key={key} to={listUrl(key)} className={active ? 'is-active' : ''} aria-current={active && !messageId ? 'page' : undefined}>
                <span aria-hidden="true">{icon}</span>
                <span className="gw-mail-menu-label">{label}</span>
                {key !== 'sent' && unread > 0 && <span className="gw-talk-badge" aria-label={`안 읽은 레터 ${unread}통`}>{unread > 99 ? '99+' : unread}</span>}
              </Link>
            );
          })}
        </nav>
      </aside>
      <div className="gw-mail-main">
        {composing && <Compose key={params.toString()} replyId={params.get('reply')} replyAll={params.get('all') === '1'} box={box} />}
        {!composing && messageId && <MailView id={messageId} box={boxParam} />}
        {!composing && !messageId && <MailList box={box} unread={unread} />}
      </div>
    </div>
  );
}
