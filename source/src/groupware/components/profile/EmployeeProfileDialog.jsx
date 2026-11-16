import { useEffect } from 'react';

import { useAuth } from '../../context/AuthContext.jsx';
import { useChatLauncher } from '../../context/ChatLauncherContext.jsx';
import ProfileAvatar from './ProfileAvatar.jsx';

// 직원 검색에서 고른 사람의 등록 정보를 보여 주는 작은 팝업. 전화·메일은 눌러서 바로 걸고 보낼 수 있다.
function Row({ label, children }) {
  if (!children) return null;
  return (
    <div className="gw-emp-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export default function EmployeeProfileDialog({ employee, onClose }) {
  const { user } = useAuth();
  const openChat = useChatLauncher();
  useEffect(() => {
    const onKeyDown = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const name = employee.display_name || employee.full_name;
  const org = [...new Set([employee.department_name, employee.position_name, employee.job_title_name].filter(Boolean))].join(' · ');
  const tel = (value) => (value ? <a href={`tel:${String(value).replace(/[^0-9+]/g, '')}`}>{value}</a> : null);

  return (
    <div className="gw-target-dialog-layer" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="gw-emp-dialog" role="dialog" aria-modal="true" aria-label={`${name} 직원 정보`}>
        <button type="button" className="gw-target-dialog-close gw-emp-close" onClick={onClose} aria-label="닫기" autoFocus>×</button>
        <header className="gw-emp-head">
          <ProfileAvatar profile={employee} size="large" />
          <h2>{name}</h2>
          {org && <p>{org}</p>}
        </header>
        <dl className="gw-emp-list">
          <Row label="휴대전화">{tel(employee.mobile_phone)}</Row>
          <Row label="사무실 전화">{tel(employee.office_phone)}</Row>
          <Row label="내선">{employee.extension_number}</Row>
          <Row label="이메일">{employee.company_email ? <a href={`mailto:${employee.company_email}`}>{employee.company_email}</a> : null}</Row>
          <Row label="근무지">{employee.work_location}</Row>
          <Row label="소개">{employee.introduction}</Row>
        </dl>
        {!employee.mobile_phone && !employee.office_phone && !employee.company_email && !employee.extension_number && (
          <p className="gw-emp-empty">등록된 연락처가 없습니다.</p>
        )}
        {employee.id && employee.id !== user?.id && (
          <button type="button" className="gw-primary-button gw-emp-chat" onClick={() => { openChat(employee); onClose(); }}>재경톡 대화하기</button>
        )}
      </section>
    </div>
  );
}
