import { Link } from 'react-router-dom';
import CompanyMark from './CompanyMark.jsx';

export default function GroupwareBrand({ compact = false, to = '/' }) {
  const content = (
    <>
      <CompanyMark className="gw-brand-mark" />
      <span className="gw-brand-copy">
        <strong>재경솔루션</strong>
        <small>재경로지스<i className="gw-brand-sep" aria-hidden="true" />물류</small>
      </span>
    </>
  );

  if (to) {
    return (
      <Link className={`gw-brand${compact ? ' gw-brand--compact' : ''}`} to={to} aria-label="재경솔루션 (재경로지스｜물류)">
        {content}
      </Link>
    );
  }

  return (
    <span className={`gw-brand${compact ? ' gw-brand--compact' : ''}`}>
      {content}
    </span>
  );
}
