// 상단 고정 글의 카드 썸네일 왼쪽 위에 붙는 투명한 핀. 장식이라 스크린리더에는 "상단 고정" 한 마디만 읽힌다.
// 아이콘은 Lucide "pin"(ISC 라이선스)의 선 그림이다.
export default function PinBadge() {
  return (
    <span className="news-card-pin" role="img" aria-label="상단 고정">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 17v5" />
        <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
      </svg>
    </span>
  );
}
