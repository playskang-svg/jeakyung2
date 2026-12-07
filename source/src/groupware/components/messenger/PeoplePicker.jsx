import { useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from '../../context/AuthContext.jsx';
import { getEmployeeDirectory } from '../../services/directoryService.js';

// 직원 고르기(재경톡 대화 상대, 사내레터 받는 사람). 메일 받는 사람 칸처럼 한 줄 입력칸에 이름을 치면
// 맞는 직원만 아래에 잠깐 뜨고(목록을 늘 펼쳐 두지 않는다), ↑↓·Enter/Tab 으로 고르면 이름표가 붙는다.
// 빈 칸에서 Backspace 는 마지막 이름표를 뗀다. 초성(ㅅㅎㄴ)으로도 찾는다.
// value: [{ id, display_name, department_name }] / exclude: 고를 수 없는 id(이미 방에 있는 사람 등)
let directoryCache = null;
export const loadDirectory = async () => {
  directoryCache ??= getEmployeeDirectory().catch((error) => { directoryCache = null; throw error; });
  return directoryCache;
};

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const initials = (s) => [...String(s ?? '')].map((ch) => {
  const code = ch.charCodeAt(0) - 0xac00;
  return code >= 0 && code < 11172 ? CHO[Math.floor(code / 588)] : ch;
}).join('');
const MAX_SUGGEST = 8;

const matches = (person, query) => {
  if (!query) return false;
  const fields = [person.display_name, person.full_name, person.department_name, person.position_name, person.job_title_name].filter(Boolean);
  const hay = fields.join(' ').toLowerCase();
  const hayCho = initials(fields.join(' '));
  return query.toLowerCase().split(/\s+/).every((word) => hay.includes(word) || (/^[ㄱ-ㅎ]+$/.test(word) && hayCho.includes(word)));
};

export default function PeoplePicker({ value, onChange, exclude = [], label = '받는 사람', autoFocus = false }) {
  const { user } = useAuth();
  const [people, setPeople] = useState([]);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  const rootRef = useRef(null);

  useEffect(() => {
    let alive = true;
    loadDirectory().then((rows) => alive && setPeople(rows)).catch(() => alive && setError('직원 목록을 불러오지 못했습니다.'));
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const chosen = new Set(value.map((p) => p.id));
  const blocked = new Set([user?.id, ...exclude]);
  const suggestions = useMemo(
    () => {
      const q = query.trim().toLowerCase();
      // 이름이 친 글자(또는 초성)로 시작하는 사람을 앞에 둔다.
      const rank = (p) => (String(p.display_name).toLowerCase().startsWith(q) || initials(p.display_name).startsWith(q) ? 0 : 1);
      return people.filter((p) => !blocked.has(p.id) && !chosen.has(p.id) && matches(p, q))
        .sort((a, b) => rank(a) - rank(b)).slice(0, MAX_SUGGEST);
    },
    [people, query, exclude.join(','), user?.id, value.map((p) => p.id).join(',')], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const add = (person) => {
    if (!person || chosen.has(person.id)) return;
    onChange([...value, { id: person.id, display_name: person.display_name, department_name: person.department_name }]);
    setQuery(''); setActive(0); setOpen(false);
    inputRef.current?.focus();
  };
  const remove = (id) => { onChange(value.filter((p) => p.id !== id)); inputRef.current?.focus(); };

  const onKeyDown = (e) => {
    if (e.nativeEvent.isComposing) return; // 한글 조합 중 Enter 는 글자 확정용
    if (e.key === 'ArrowDown' && suggestions.length) { e.preventDefault(); setOpen(true); setActive((i) => (i + 1) % suggestions.length); }
    else if (e.key === 'ArrowUp' && suggestions.length) { e.preventDefault(); setOpen(true); setActive((i) => (i - 1 + suggestions.length) % suggestions.length); }
    else if ((e.key === 'Enter' || e.key === 'Tab' || e.key === ',') && query.trim() && suggestions.length) { e.preventDefault(); add(suggestions[active] ?? suggestions[0]); }
    else if (e.key === 'Enter' && query.trim()) e.preventDefault(); // 맞는 사람이 없을 때 Enter 로 폼이 넘어가지 않게
    else if (e.key === 'Backspace' && !query && value.length) remove(value[value.length - 1].id);
    else if (e.key === 'Escape') setOpen(false);
  };

  const listId = `gw-picker-list-${label}`;
  const showList = open && query.trim() !== '';

  return (
    <div className="gw-picker gw-picker--inline" ref={rootRef}>
      <div className="gw-picker-field" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); inputRef.current?.focus(); } }}>
        {value.map((p) => (
          <span key={p.id} className="gw-picker-chip" title={p.department_name || undefined}>
            {p.display_name}
            <button type="button" onClick={() => remove(p.id)} aria-label={`${p.display_name} 빼기`}>×</button>
          </span>
        ))}
        <input
          ref={inputRef}
          className="gw-picker-input"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
          onFocus={() => query && setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder={value.length ? '' : '이름이나 부서를 입력하세요 (초성 가능)'}
          aria-label={label}
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && suggestions[active] ? `${listId}-${suggestions[active].id}` : undefined}
          autoFocus={autoFocus}
          autoComplete="off"
        />
      </div>
      {error && <p className="gw-picker-empty" role="alert">{error}</p>}
      {showList && (
        <ul className="gw-picker-suggest" id={listId} role="listbox" aria-label={`${label} 후보`}>
          {suggestions.map((p, i) => (
            <li key={p.id} id={`${listId}-${p.id}`} role="option" aria-selected={i === active}
              className={i === active ? 'is-active' : undefined}
              onMouseDown={(e) => { e.preventDefault(); add(p); }} onMouseEnter={() => setActive(i)}>
              <strong>{p.display_name}</strong>
              <small>{[p.department_name, p.position_name].filter(Boolean).join(' · ')}</small>
            </li>
          ))}
          {suggestions.length === 0 && <li className="gw-picker-empty">찾는 직원이 없습니다.</li>}
        </ul>
      )}
    </div>
  );
}
