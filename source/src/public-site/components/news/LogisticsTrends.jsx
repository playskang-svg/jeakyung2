import { useEffect, useState } from 'react';

// 물류동향: 물류 전문지 최신 기사를 카드로 보여 준다. 요약은 AI 가 새로 쓴 글이고,
// 카드를 누르면 원문이 새 창으로 열린다. 사진은 주제별 대표 사진(기사 사진이 아님).
const formatDate = (value) => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Seoul' });
};

export default function LogisticsTrends({ limit = 10 }) {
  const [items, setItems] = useState(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/public/logistics-news?limit=${limit}`)
      .then((res) => (res.ok ? res.json() : { items: [] }))
      .then((data) => { if (alive) setItems(data.items ?? []); })
      .catch(() => { if (alive) setItems([]); });
    return () => { alive = false; };
  }, [limit]);

  // 아직 모인 기사가 없으면 섹션을 통째로 숨긴다.
  if (items && items.length === 0) return null;

  return (
    <section className="logistics-trends" aria-labelledby="logistics-trends-title">
      <header className="logistics-trends-head">
        <h2 id="logistics-trends-title">물류동향</h2>
        <p>물류 전문지의 최신 기사를 짧게 정리했습니다. 누르면 원문 기사로 이동합니다.</p>
      </header>
      <ul className="logistics-trends-grid">
        {!items && [0, 1, 2].map((key) => <li key={key}><span className="logistics-card logistics-card--skeleton" /></li>)}
        {items?.map((item) => (
          <li key={item.id}>
            <a className="logistics-card" href={item.link} target="_blank" rel="noopener noreferrer" aria-label={`${item.title} (${item.source_name} 원문, 새 창)`}>
              <span className="logistics-card-thumb">
                <img src={item.image} alt="" loading="lazy" decoding="async" width="800" height="450" />
              </span>
              <span className="logistics-card-body">
                <span className="logistics-card-meta">
                  <span className="logistics-card-source">{item.source_name}</span>
                  <time dateTime={item.published_at}>{formatDate(item.published_at)}</time>
                </span>
                <strong>{item.title}</strong>
                {item.summary && <span className="logistics-card-summary">{item.summary}</span>}
                <span className="logistics-card-more">원문 보기 <i aria-hidden="true">↗</i></span>
              </span>
            </a>
          </li>
        ))}
      </ul>
      <p className="logistics-trends-note">
        출처: 물류신문, 카고뉴스 · 요약은 AI가 작성했으며, 정확한 내용은 원문을 확인해 주세요. 사진은 주제별 참고 이미지(Unsplash)입니다.
      </p>
    </section>
  );
}
