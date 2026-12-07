import './chatWidget.css';
import { CONSULTATION_URL } from '../../data/navigation.js';

// 공개 사이트 오른쪽 아래 상담 단추. 누르면 재경 채널톡(카카오톡 채널 1:1 채팅)이 새 창으로 열린다.
// 상단 '빠른 상담하기'와 같은 주소(CONSULTATION_URL)를 쓴다. 홈페이지 서버에는 아무것도 저장하지 않는다.

// 말풍선(Lucide "message-square-more" 의 선 그림, ISC 라이선스).
const Icon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    <path d="M8 10h.01M12 10h.01M16 10h.01" strokeWidth="2.6" />
  </svg>
);

export default function ChatWidget() {
  return (
    <div className="chat-widget">
      <a className="chat-launcher chat-launcher--icon" href={CONSULTATION_URL} target="_blank" rel="noopener noreferrer"
        aria-label="재경 채널톡으로 상담하기, 카카오톡 채널 새 창" title="재경 채널톡으로 상담하기">
        <Icon />
      </a>
    </div>
  );
}