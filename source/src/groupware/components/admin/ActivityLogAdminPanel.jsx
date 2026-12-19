import { useCallback, useEffect, useState } from 'react';

import { getActivityLogs } from '../../services/activityLogService.js';

const PAGE_SIZE = 100;

function formatMoment(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// 날짜 입력(yyyy-mm-dd, 한국 시간 기준 하루)을 서버 ISO 범위로 바꾼다.
const dayStartIso = (day) => (day ? new Date(`${day}T00:00:00+09:00`).toISOString() : null);
const dayEndIso = (day) => (day ? new Date(new Date(`${day}T00:00:00+09:00`).getTime() + 864e5).toISOString() : null);

export default function ActivityLogAdminPanel() {
  const [rows, setRows] = useState([]);
  const [users, setUsers] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [userId, setUserId] = useState('');
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState('');
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const [offset, setOffset] = useState(0);

  const load = useCallback(async (nextOffset = 0, append = false) => {
    setLoading(true); setError('');
    try {
      const result = await getActivityLogs({
        userId, kind, query: query.trim(),
        from: dayStartIso(fromDay), to: dayEndIso(toDay),
        limit: PAGE_SIZE, offset: nextOffset,
      });
      setRows((prev) => (append ? [...prev, ...(result?.rows ?? [])] : (result?.rows ?? [])));
      setTotal(result?.total ?? 0);
      if (result?.users?.length) setUsers(result.users);
      setOffset(nextOffset);
    } catch {
      setError('활동 로그를 불러오지 못했습니다. 활성 관리자 역할을 확인해 주세요.');
    } finally {
      setLoading(false);
    }
  }, [userId, kind, query, fromDay, toDay]);

  useEffect(() => { load(0); }, [userId, kind, fromDay, toDay]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="gw-admin-section" aria-labelledby="activity-log-title">
      <div className="gw-admin-section-heading">
        <div>
          <span className="gw-eyebrow">ACTIVITY LOG</span>
          <h2 id="activity-log-title">활동 로그</h2>
          <p>사용자별 페이지 이동과 업무 행동(게시글·결재·메일·톡·일정·출퇴근·증명서·관리자 작업 등)을 시간순으로 봅니다. 최근 90일만 보관합니다.</p>
        </div>
        <span className="gw-count-badge">총 {total.toLocaleString()}건</span>
      </div>

      <form
        className="gw-activity-filters"
        onSubmit={(event) => { event.preventDefault(); load(0); }}
      >
        <label>
          사용자
          <select value={userId} onChange={(event) => setUserId(event.target.value)}>
            <option value="">전체 사용자</option>
            {users.map((user) => (
              <option key={user.user_id} value={user.user_id}>
                {user.display_name}{user.department_name ? ` (${user.department_name})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          종류
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="">전체</option>
            <option value="page">페이지 이동</option>
            <option value="action">업무 행동</option>
          </select>
        </label>
        <label>
          시작일
          <input type="date" value={fromDay} onChange={(event) => setFromDay(event.target.value)} />
        </label>
        <label>
          종료일
          <input type="date" value={toDay} onChange={(event) => setToDay(event.target.value)} />
        </label>
        <label className="gw-activity-search">
          검색
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="이름·행동·경로·제목"
          />
        </label>
        <button className="gw-secondary-button" type="submit" disabled={loading}>
          {loading ? '불러오는 중…' : '조회'}
        </button>
      </form>

      {error && <p className="gw-form-status" role="alert">{error}</p>}
      {!error && rows.length === 0 && !loading && (
        <p className="gw-empty-state">조건에 맞는 활동 기록이 없습니다. 사용자가 화면을 이동하거나 업무를 하면 여기에 쌓입니다.</p>
      )}

      {rows.length > 0 && (
        <div className="gw-activity-table-wrap">
          <table className="gw-activity-table">
            <thead>
              <tr><th>시각</th><th>사용자</th><th>종류</th><th>내용</th><th>경로/대상</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="gw-activity-time">{formatMoment(row.created_at)}</td>
                  <td>
                    <strong>{row.display_name || row.email || '알 수 없음'}</strong>
                    {row.department_name && <small>{row.department_name}</small>}
                  </td>
                  <td><span className={`gw-activity-kind is-${row.kind}`}>{row.kind === 'page' ? '페이지 이동' : '업무 행동'}</span></td>
                  <td>
                    {row.label}
                    {row.target_label && <small className="gw-activity-target">{row.target_label}</small>}
                  </td>
                  <td className="gw-activity-path">
                    {row.path || ''}
                    {row.target_id && <small>{row.target_type ? `${row.target_type}: ` : ''}{row.target_id}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.length < total && (
        <button
          className="gw-secondary-button gw-activity-more"
          type="button"
          disabled={loading}
          onClick={() => load(offset + PAGE_SIZE, true)}
        >
          {loading ? '불러오는 중…' : `더 보기 (${rows.length.toLocaleString()} / ${total.toLocaleString()})`}
        </button>
      )}
    </section>
  );
}
