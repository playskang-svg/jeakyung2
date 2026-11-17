import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { useAuth } from '../../context/AuthContext.jsx';
import { announceTalkUnread, chatService } from '../../services/chatService.js';
import PeoplePicker from '../../components/messenger/PeoplePicker.jsx';
import { CHAT_ACCEPT, CHAT_ALLOWED, CHAT_MAX_BYTES, FileBubble, ImageBubble, timeLabel } from '../../components/messenger/ChatBubbles.jsx';

// 재경톡: 왼쪽은 대화방 목록, 오른쪽은 고른 방의 대화. 휴대폰에서는 목록 → 대화 화면으로 넘어간다.
// 주소: /talk(목록), /talk/<방 id>(대화), /talk?with=<직원 id>(그 사람과의 1:1 방을 열거나 만든다).

const dayLabel = (iso) => new Date(iso).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const listTime = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString()
    ? timeLabel(iso)
    : date.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' });
};
const initial = (name) => [...String(name || '?').trim()][0] || '?';
const sortRooms = (rooms) => [...rooms].sort((a, b) => String(b.last_message_at || b.created_at).localeCompare(String(a.last_message_at || a.created_at)));
const upsert = (rooms, room) => sortRooms([room, ...rooms.filter((r) => r.id !== room.id)]);
const previewOf = (m) => (m.attachment ? `📎 ${m.attachment.name}` : m.content);

function Avatar({ room }) {
  return <span className={`gw-talk-avatar${room.kind === 'group' ? ' is-group' : ''}`} aria-hidden="true">{room.kind === 'group' ? room.members.length : initial(room.title)}</span>;
}

function Dialog({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="gw-talk-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="gw-talk-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <header><h2>{title}</h2><button type="button" onClick={onClose} aria-label="닫기">×</button></header>
        {children}
      </section>
    </div>
  );
}

// 새 대화: 한 명을 고르면 1:1, 두 명 이상이면 그룹(이름은 선택).
function NewTalkDialog({ onClose, onCreated }) {
  const [picked, setPicked] = useState([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (!picked.length || busy) return;
    setBusy(true); setError('');
    try {
      const room = picked.length === 1
        ? await chatService.openDirect(picked[0].id)
        : await chatService.createGroup(name.trim(), picked.map((p) => p.id));
      onCreated(room);
    } catch (problem) { setError(problem?.message || '대화방을 만들지 못했습니다.'); setBusy(false); }
  };
  return (
    <Dialog title="새 대화" onClose={onClose}>
      <form className="gw-talk-dialog-body" onSubmit={submit}>
        <PeoplePicker value={picked} onChange={setPicked} label="대화 상대" autoFocus />
        {picked.length >= 2 && (
          <label className="gw-field"><span>그룹 대화방 이름 (선택)</span>
            <input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} placeholder={picked.map((p) => p.display_name).join(', ')} />
          </label>
        )}
        {error && <p className="gw-talk-error" role="alert">{error}</p>}
        <div className="gw-talk-dialog-actions">
          <button type="button" className="gw-secondary-button" onClick={onClose}>취소</button>
          <button type="submit" className="gw-primary-button" disabled={!picked.length || busy}>
            {busy ? '여는 중…' : picked.length >= 2 ? `${picked.length + 1}명 그룹 대화 시작` : '대화 시작'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function AddMembersDialog({ room, onClose, onDone }) {
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true); setError('');
    try { onDone(await chatService.addMembers(room.id, picked.map((p) => p.id))); }
    catch (problem) { setError(problem?.message || '추가하지 못했습니다.'); setBusy(false); }
  };
  return (
    <Dialog title="대화 상대 추가" onClose={onClose}>
      <form className="gw-talk-dialog-body" onSubmit={submit}>
        <PeoplePicker value={picked} onChange={setPicked} exclude={room.members.map((m) => m.user_id)} label="추가할 사람" autoFocus />
        {error && <p className="gw-talk-error" role="alert">{error}</p>}
        <div className="gw-talk-dialog-actions">
          <button type="button" className="gw-secondary-button" onClick={onClose}>취소</button>
          <button type="submit" className="gw-primary-button" disabled={!picked.length || busy}>{busy ? '추가 중…' : '추가'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function Conversation({ room, me, onBack, onRoomChange, onLeft, incoming, readEvent }) {
  const [messages, setMessages] = useState([]);
  const [reads, setReads] = useState({}); // 상대 user_id → 읽은 시각
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const endRef = useRef(null);
  const fileRef = useRef(null);
  const inputRef = useRef(null);
  const toBottom = () => window.requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: 'end' }));

  useEffect(() => {
    let alive = true;
    setMessages([]); setReads({}); setError(''); setLoading(true);
    chatService.history(room.id)
      .then(({ messages: rows, reads: list }) => { if (!alive) return; setMessages(rows); setReads(Object.fromEntries(list.map((r) => [r.user_id, r.last_read_at]))); toBottom(); chatService.markRead(room.id).catch(() => {}); })
      .catch(() => alive && setError('대화 내역을 불러오지 못했습니다.'))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [room.id]);

  // 이 방에 새 메시지가 오면(상위에서 넘겨줌) 이어 붙이고 바로 읽음 처리한다.
  useEffect(() => {
    if (!incoming || incoming.room_id !== room.id) return;
    setMessages((prev) => (prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]));
    chatService.markRead(room.id).catch(() => {});
    toBottom();
  }, [incoming, room.id]);

  // 상대가 방을 읽으면 그 시각을 반영한다(내 글 옆 "1"이 사라진다).
  useEffect(() => {
    if (!readEvent || readEvent.room_id !== room.id) return;
    setReads((prev) => ({ ...prev, [readEvent.user_id]: readEvent.last_read_at }));
  }, [readEvent, room.id]);

  // 내 글을 아직 안 읽은 사람 수. 상대가 읽은 시각이 글을 보낸 시각보다 이르면 안 읽은 것이다.
  const unreadBy = (m) => (m.pending ? 0 : Object.values(reads).filter((at) => String(at) < String(m.created_at)).length);

  const pushSaved = (saved, tempId) => {
    setMessages((prev) => (tempId ? prev.map((m) => (m.id === tempId ? saved : m)) : [...prev, saved]));
    onRoomChange({ ...room, last_message_at: saved.created_at, last_message_preview: previewOf(saved), unread: 0 });
  };

  const sendText = async (event) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    setText(''); setError('');
    const temp = { id: `temp-${Date.now()}`, room_id: room.id, sender_id: me, content: value, created_at: new Date().toISOString(), attachment: null, pending: true };
    setMessages((prev) => [...prev, temp]);
    toBottom();
    try { pushSaved(await chatService.send(room.id, value), temp.id); }
    catch (problem) {
      setMessages((prev) => prev.filter((m) => m.id !== temp.id));
      setText(value);
      setError(problem?.message || '메시지를 보내지 못했습니다.');
    }
    inputRef.current?.focus();
  };

  const sendFile = async (file) => {
    if (!file || busy) return;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!CHAT_ALLOWED.has(ext)) return setError('이 종류의 파일은 보낼 수 없습니다. (이미지, PDF, 오피스·한글 문서, 텍스트, 압축 파일)');
    if (file.size > CHAT_MAX_BYTES) return setError('파일은 20MB까지 보낼 수 있습니다.');
    if (file.size < 1) return setError('빈 파일은 보낼 수 없습니다.');
    setError(''); setBusy(`${file.name} 보내는 중…`);
    try { pushSaved(await chatService.sendFile(room.id, file)); toBottom(); }
    catch (problem) { setError(problem?.message || '파일을 보내지 못했습니다.'); }
    finally { setBusy(''); }
  };

  // 클립보드에 사진이 있으면(캡처 붙여넣기) 파일로 보낸다.
  const onPaste = (event) => {
    const file = [...(event.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) { event.preventDefault(); sendFile(new File([file], file.name && file.name !== 'image.png' ? file.name : `캡처-${Date.now()}.png`, { type: file.type })); }
  };

  const rename = async () => {
    const name = window.prompt('대화방 이름 (비우면 참여자 이름으로 보입니다)', room.name || '');
    if (name === null) return;
    try { onRoomChange(await chatService.renameRoom(room.id, name)); } catch (problem) { setError(problem?.message || '이름을 바꾸지 못했습니다.'); }
  };
  const leave = async () => {
    if (!window.confirm(`'${room.title}' 대화방에서 나갈까요? 나가면 이 대화를 다시 볼 수 없습니다.`)) return;
    try { await chatService.leaveRoom(room.id); onLeft(room.id); } catch (problem) { setError(problem?.message || '나가지 못했습니다.'); }
  };

  const others = room.members.filter((m) => m.user_id !== me);
  const subtitle = room.kind === 'direct' ? (others[0]?.department_name || '') : `${room.members.length}명 · ${room.members.map((m) => m.display_name).join(', ')}`;

  return (
    <section className="gw-talk-conv" aria-label={`${room.title} 대화`}>
      <header className="gw-talk-conv-head">
        <button type="button" className="gw-talk-back" onClick={onBack} aria-label="대화방 목록으로">‹</button>
        <Avatar room={room} />
        <div className="gw-talk-conv-title">
          <strong>{room.title}</strong>
          {subtitle && <small title={subtitle}>{subtitle}</small>}
        </div>
        {room.kind === 'group' && (
          <div className="gw-talk-conv-actions">
            <button type="button" onClick={() => setAdding(true)}>사람 추가</button>
            <button type="button" onClick={rename}>이름 변경</button>
            <button type="button" onClick={leave}>나가기</button>
          </div>
        )}
      </header>

      <div className="gw-talk-log" role="log" aria-live="polite">
        {loading && <p className="gw-talk-empty">대화 내역을 불러오는 중…</p>}
        {!loading && messages.length === 0 && !error && <p className="gw-talk-empty">첫 메시지를 보내 보세요.</p>}
        {messages.map((m, index) => {
          const prev = messages[index - 1];
          const mine = m.sender_id === me;
          const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
          const showName = room.kind === 'group' && !mine && (newDay || prev.sender_id !== m.sender_id);
          return (
            <div key={m.id}>
              {newDay && <p className="gw-talk-day"><span>{dayLabel(m.created_at)}</span></p>}
              <div className={`gw-chat-row${mine ? ' is-mine' : ''}${m.pending ? ' is-pending' : ''}`}>
                {showName && <span className="gw-talk-sender">{m.sender_name || '직원'}</span>}
                <div className="gw-chat-bubble">
                  {m.attachment ? (m.attachment.is_image ? <ImageBubble message={m} /> : <FileBubble message={m} />) : m.content}
                </div>
                <span className="gw-chat-foot">
                  {mine && unreadBy(m) > 0 && <b className="gw-chat-unread" aria-label={`안 읽은 사람 ${unreadBy(m)}명`}>{unreadBy(m)}</b>}
                  <time dateTime={m.created_at}>{timeLabel(m.created_at)}</time>
                </span>
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      {(error || busy) && <p className={error ? 'gw-chat-error' : 'gw-chat-busy'} role={error ? 'alert' : 'status'}>{error || busy}</p>}

      <form className="gw-chat-form gw-talk-form" onSubmit={sendText}>
        <input ref={fileRef} type="file" accept={CHAT_ACCEPT} hidden onChange={(event) => { sendFile(event.target.files?.[0]); event.target.value = ''; }} />
        <button type="button" className="gw-chat-attach" onClick={() => fileRef.current?.click()} disabled={Boolean(busy)} aria-label="사진·파일 첨부" title="사진·파일 첨부">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
        </button>
        <input ref={inputRef} type="text" value={text} onChange={(event) => setText(event.target.value)} onPaste={onPaste} maxLength={2000} placeholder="메시지를 입력하세요" aria-label="메시지" autoComplete="off" />
        <button type="submit" className="gw-chat-send" disabled={!text.trim() || Boolean(busy)} aria-label="보내기">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor"><path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" /></svg>
        </button>
      </form>
      <p className="gw-talk-note">첨부파일은 10일 뒤 구글 드라이브로 옮겨지고, 대화는 30일 뒤 삭제됩니다.</p>

      {adding && <AddMembersDialog room={room} onClose={() => setAdding(false)} onDone={(next) => { setAdding(false); onRoomChange(next); }} />}
    </section>
  );
}

export default function TalkPage() {
  const { user } = useAuth();
  const me = user?.id;
  const { roomId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [rooms, setRooms] = useState([]);
  const [extra, setExtra] = useState(null); // 목록에 아직 없는 방(글 없는 새 1:1 방)
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [incoming, setIncoming] = useState(null);
  const [readEvent, setReadEvent] = useState(null);
  const activeRef = useRef(roomId);
  activeRef.current = roomId;

  const load = useCallback(() => chatService.listRooms()
    .then((rows) => { setRooms(sortRooms(rows)); setError(''); })
    .catch(() => setError('대화방 목록을 불러오지 못했습니다.'))
    .finally(() => setLoading(false)), []);
  useEffect(() => { load(); }, [load]);

  // /talk?with=<직원 id>: 그 사람과의 1:1 방으로 바로 간다.
  const withId = params.get('with');
  useEffect(() => {
    if (!withId) return;
    chatService.openDirect(withId)
      .then((room) => { setExtra(room); navigate(`/talk/${room.id}`, { replace: true }); })
      .catch((problem) => { setError(problem?.message || '대화방을 열지 못했습니다.'); navigate('/talk', { replace: true }); });
  }, [withId, navigate]);

  useEffect(() => {
    if (!me) return undefined;
    const channel = chatService.subscribe(me, {
      onMessage: (msg) => {
        if (msg.room_id === activeRef.current) setIncoming(msg);
        setRooms((prev) => {
          const room = prev.find((r) => r.id === msg.room_id);
          if (!room) { load(); return prev; }
          return upsert(prev, { ...room, last_message_at: msg.created_at, last_message_preview: previewOf(msg),
            unread: msg.room_id === activeRef.current ? 0 : (room.unread || 0) + 1 });
        });
      },
      onRead: (ev) => setReadEvent({ ...ev }),
      onRoom: (room) => setRooms((prev) => upsert(prev, { ...room, unread: prev.find((r) => r.id === room.id)?.unread ?? room.unread ?? 0 })),
    });
    return () => { channel?.unsubscribe?.(); };
  }, [me, load]);

  const active = rooms.find((r) => r.id === roomId) || (extra?.id === roomId ? extra : null);

  // 목록에 없는 방 주소(30일이 지나 정리됐거나 나간 방).
  const notFound = Boolean(roomId && !loading && !active && extra?.id !== roomId);

  // 방을 열면 그 방의 안 읽은 수를 목록에서 지운다.
  useEffect(() => {
    if (!roomId) return;
    setRooms((prev) => prev.map((r) => (r.id === roomId && r.unread ? { ...r, unread: 0 } : r)));
    announceTalkUnread();
  }, [roomId]);

  const changeRoom = (room) => {
    setRooms((prev) => upsert(prev, room));
    if (extra?.id === room.id) setExtra(null);
  };

  const list = extra && !rooms.some((r) => r.id === extra.id) ? [extra, ...rooms] : rooms;

  return (
    <div className={`gw-talk${roomId ? ' has-room' : ''}`}>
      <aside className="gw-talk-side" aria-label="대화방 목록">
        <header className="gw-talk-side-head">
          <h1>재경톡</h1>
          <button type="button" className="gw-primary-button" onClick={() => setCreating(true)}>새 대화</button>
        </header>
        {error && !roomId && <p className="gw-talk-error" role="alert">{error}</p>}
        {loading && <p className="gw-talk-empty">불러오는 중…</p>}
        {!loading && list.length === 0 && (
          <div className="gw-talk-empty">
            <p>아직 대화가 없습니다.</p>
            <p>‘새 대화’로 직원을 골라 1:1 또는 그룹 대화를 시작하세요.</p>
          </div>
        )}
        <ul className="gw-talk-rooms">
          {list.map((room) => (
            <li key={room.id}>
              <button type="button" className={`gw-talk-room${room.id === roomId ? ' is-active' : ''}${room.unread ? ' is-unread' : ''}`}
                onClick={() => navigate(`/talk/${room.id}`)} aria-current={room.id === roomId ? 'true' : undefined}>
                <Avatar room={room} />
                <span className="gw-talk-room-main">
                  <strong>{room.title}</strong>
                  <small>{room.last_message_preview || (room.kind === 'group' ? `${room.members.length}명이 참여 중` : '새 대화')}</small>
                </span>
                <span className="gw-talk-room-meta">
                  <time>{listTime(room.last_message_at || room.created_at)}</time>
                  {room.unread > 0 && <span className="gw-talk-badge" aria-label={`안 읽은 메시지 ${room.unread}개`}>{room.unread > 99 ? '99+' : room.unread}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <div className="gw-talk-main">
        {active ? (
          <Conversation
            key={active.id}
            room={active}
            me={me}
            incoming={incoming}
            readEvent={readEvent}
            onBack={() => navigate('/talk')}
            onRoomChange={changeRoom}
            onLeft={(id) => { setRooms((prev) => prev.filter((r) => r.id !== id)); navigate('/talk'); }}
          />
        ) : (
          <div className="gw-talk-placeholder">
            {notFound ? <p role="alert">대화방을 찾을 수 없습니다. 대화가 30일이 지나 정리되었거나 방에서 나갔을 수 있습니다.</p> : (
              <>
                <span aria-hidden="true">💬</span>
                <p>왼쪽에서 대화방을 고르거나 새 대화를 시작하세요.</p>
              </>
            )}
          </div>
        )}
      </div>

      {creating && <NewTalkDialog onClose={() => setCreating(false)} onCreated={(room) => { setCreating(false); changeRoom(room); if (!room.last_message_at) setExtra(room); navigate(`/talk/${room.id}`); }} />}
    </div>
  );
}
