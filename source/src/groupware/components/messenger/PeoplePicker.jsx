import { useEffect, useMemo, useState } from 'react';

import { useAuth } from '../../context/AuthContext.jsx';
import { getEmployeeDirectory } from '../../services/directoryService.js';

// 직원 고르기(재경톡 대화 상대, 재경사서함 받는 사람). 고른 사람은 위에 이름표로, 아래는 검색되는 직원 목록.
// value: [{ id, display_name, department_name }] / exclude: 고를 수 없는 id(이미 방에 있는 사람 등)
let directoryCache = null;
export const loadDirectory = async () => {
  directoryCache ??= getEmployeeDirectory().catch((error) => { directoryCache = null; throw error; });
  return directoryCache;
};

const matches = (person, query) => {
  if (!query) return true;
  const hay = [person.display_name, person.full_name, person.department_name, person.position_name, person.job_title_name].filter(Boolean).join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => hay.includes(word));
};

export default function PeoplePicker({ value, onChange, exclude = [], label = '받는 사람', autoFocus = false }) {
  const { user } = useAuth();
  const [people, setPeople] = useState([]);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    loadDirectory().then((rows) => alive && setPeople(rows)).catch(() => alive && setError('직원 목록을 불러오지 못했습니다.'));
    return () => { alive = false; };
  }, []);

  const chosen = new Set(value.map((p) => p.id));
  const blocked = new Set([user?.id, ...exclude]);
  const list = useMemo(() => people.filter((p) => !blocked.has(p.id) && matches(p, query.trim())), [people, query, exclude.join(','), user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (person) => {
    onChange(chosen.has(person.id) ? value.filter((p) => p.id !== person.id) : [...value, { id: person.id, display_name: person.display_name, department_name: person.department_name }]);
  };

  return (
    <div className="gw-picker">
      <div className="gw-picker-chips" aria-label={`고른 ${label}`}>
        {value.length === 0 && <span className="gw-picker-hint">아래에서 {label}을 고르세요.</span>}
        {value.map((p) => (
          <button type="button" key={p.id} className="gw-picker-chip" onClick={() => toggle(p)} aria-label={`${p.display_name} 빼기`}>
            {p.display_name}<span aria-hidden="true">×</span>
          </button>
        ))}
      </div>
      <input type="search" className="gw-picker-search" value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder="이름·부서로 찾기" aria-label={`${label} 찾기`} autoFocus={autoFocus} />
      {error && <p className="gw-picker-empty" role="alert">{error}</p>}
      <ul className="gw-picker-list" aria-label="직원 목록">
        {list.map((p) => (
          <li key={p.id}>
            <label className={chosen.has(p.id) ? 'is-chosen' : ''}>
              <input type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p)} />
              <strong>{p.display_name}</strong>
              <small>{[p.department_name, p.position_name].filter(Boolean).join(' · ')}</small>
            </label>
          </li>
        ))}
        {!error && people.length > 0 && list.length === 0 && <li className="gw-picker-empty">찾는 직원이 없습니다.</li>}
      </ul>
    </div>
  );
}
