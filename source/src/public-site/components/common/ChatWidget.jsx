import { useEffect, useRef, useState } from 'react';

import './chatWidget.css';

// 공개 사이트 오른쪽 아래 문자 문의 단추(수리위키 FloatingActions 와 같은 방식).
// 팝업·글자 없이 단추 자체가 `sms:` 링크라서, 휴대폰에서 누르면 곧바로 받는 사람이 정해진 새 문자 화면이 열린다.
// 문자 앱이 없는 PC(터치 없는 기기)에서는 번호를 보여 주고 복사하게 한다. 홈페이지 서버에는 아무것도 저장하지 않는다.
const SMS_NUMBER = '01055160301';
const SMS_DISPLAY = '010-5516-0301';
const SMS_HREF = `sms:${SMS_NUMBER}`; // 문구는 채우지 않는다. 받는 사람만 정해진 새 문자가 열린다.

// 문자 메시지 모양: 점 세 개가 든 말풍선(Lucide "message-square-more" 의 선 그림, ISC 라이선스).
const Icon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    <path d="M8 10h.01M12 10h.01M16 10h.01" strokeWidth="2.6" />
  </svg>
);

export default function ChatWidget() {
  const [showNumber, setShowNumber] = useState(false);
  const [copied, setCopied] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!showNumber) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') setShowNumber(false); };
    const onDown = (event) => { if (rootRef.current && !rootRef.current.contains(event.target)) setShowNumber(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDown); };
  }, [showNumber]);

  // 터치 기기(휴대폰·태블릿)만 문자 앱을 연다. 그 밖에는 링크 이동을 막고 번호 안내를 띄운다.
  function onClick(event) {
    const canText = window.matchMedia?.('(pointer: coarse)').matches;
    if (canText) return;
    event.preventDefault();
    setShowNumber((v) => !v);
  }

  async function copyNumber() {
    try { await navigator.clipboard.writeText(SMS_DISPLAY); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* 복사 권한이 없으면 화면의 번호를 직접 복사한다 */ }
  }

  return (
    <div className="chat-widget" ref={rootRef}>
      {showNumber && (
        <div className="chat-contact" role="dialog" aria-label="문자 문의 번호">
          <p className="chat-contact-label">문자 문의</p>
          <p className="chat-contact-id">{SMS_DISPLAY}</p>
          <p className="chat-contact-hint">휴대폰에서 이 번호로 문자를 보내 주세요.</p>
          <button type="button" className="chat-contact-copy" onClick={copyNumber}>{copied ? '복사했습니다' : '번호 복사'}</button>
        </div>
      )}
      {/* 글자 없는 둥근 말풍선 아이콘. 글자가 없으니 aria-label 로 용도를 알린다. */}
      <a className="chat-launcher chat-launcher--icon" href={SMS_HREF} onClick={onClick} aria-label="문자로 문의하기" title="문자로 문의하기">
        <Icon />
      </a>
    </div>
  );
}
