import { CONSULTATION_URL } from '../../data/navigation.js';
import HeroNetwork from './HeroNetwork.jsx';

export default function HeroSection() {
  return (
    <section className="hero" id="top" aria-labelledby="hero-title">
      <div className="hero-media" aria-hidden="true">
        {/* 실사 물류센터 루프. 캔버스 물류망이 그 위에 겹친다. */}
        <video className="hero-video" src="/assets/hero-logistics.mp4" autoPlay muted loop playsInline preload="metadata" />
        <HeroNetwork />
        <div className="hero-overlay" />
        <div className="hero-grid" />
      </div>

      <div className="hero-inner content-width">
        <div className="hero-copy reveal">
          <span className="eyebrow eyebrow-light"><i /> 3PL &amp; Fresh Fulfillment Partner</span>
          {/* 단어마다 따로 떠오르고, 윤곽선 줄은 빛이 훑고 지나간다. 읽는 말은 그대로 한 문장이라 aria-label 로 통째로 알린다. */}
          <h1 id="hero-title" aria-label="Logistics Simplified. Success Delivered.">
            <span className="hero-line" aria-hidden="true">
              <span className="hero-word" style={{ '--i': 0 }}>Logistics</span>{' '}
              <span className="hero-word" style={{ '--i': 1 }}>Simplified.</span>
            </span>
            <br aria-hidden="true" />
            <span className="hero-line hero-line--outline" aria-hidden="true">
              <span className="hero-word" style={{ '--i': 2 }}>Success</span>{' '}
              <span className="hero-word" style={{ '--i': 3 }}>Delivered.</span>
            </span>
          </h1>
          <p>3PL 물류대행과 신선식품 풀필먼트부터 기업운송, 보관물류, 물류컨설팅까지.<br className="desktop-only" /> 비즈니스 운영에 필요한 물류 서비스를 한곳에서 살펴보세요.</p>
          <div className="hero-actions">
            <a className="button button-primary" href="#services">
              <span className="hero-action-label">서비스 살펴보기</span>
              <span className="hero-action-symbol" aria-hidden="true">↘</span>
            </a>
            <a
              className="button button-ghost kakao-cta kakao-cta-hero"
              href={CONSULTATION_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="빠른 상담하기, 카카오톡 채널 새 창"
            >
              <span className="kakao-cta-label hero-action-label">빠른 상담하기</span>
              <span className="kakao-cta-arrow" aria-hidden="true">↗</span>
            </a>
          </div>
        </div>

        <div className="hero-index reveal" aria-label="주요 서비스">
          <p>Service spectrum</p>
          <ol>
            <li><span>01</span> 3PL 물류대행</li>
            <li><span>02</span> 신선식품 풀필먼트</li>
            <li><span>03</span> 기업운송</li>
            <li><span>04</span> 보관물류</li>
            <li><span>05</span> 물류컨설팅</li>
            <li><span>06</span> 물류업무 자동화(AX)</li>
          </ol>
        </div>
      </div>

      <a className="scroll-cue" href="#about">
        <span>Scroll to explore</span>
        <i aria-hidden="true" />
      </a>
    </section>
  );
}
