export default function PrivacyPolicyContent() {
  return (
    <>
      <section className="policy-hero">
        <div className="content-width">
          <span className="eyebrow eyebrow-light"><i /> Privacy Policy</span>
          <h1>개인정보처리방침</h1>
          <p>유한회사 재경로지스는 개인정보 보호를 중요하게 생각하며, 현재 재경로지스｜물류 웹사이트의 운영 방식과 문의 경로를 투명하게 안내합니다.</p>
        </div>
      </section>

      <section className="policy-content">
        <div className="content-width policy-layout">
          <article className="policy-article">
            <p className="policy-summary"><strong>재경로지스｜물류 웹사이트는 문의 양식으로 개인정보를 수집하거나 저장하지 않습니다.</strong> 문의는 전화, 문자, 카카오톡 채널로 받으며, 문자 문의 단추를 누르면 이용자의 문자 앱이 열려 담당자 번호로 직접 전송됩니다.</p>

            <section className="policy-section">
              <h2>1. 개인정보의 처리 목적 및 항목</h2>
              <p>홈페이지는 이용자가 입력하는 개인정보를 수집하지 않습니다. 전화, 문자, 카카오톡으로 문의하시면 문의 응대를 위해 이용자의 휴대전화 번호와 직접 작성한 내용이 담당자에게 전달됩니다. 주민등록번호, 결제 정보 등 민감한 정보는 보내지 마세요. 결제 기능은 운영하지 않습니다.</p>
            </section>

            <section className="policy-section">
              <h2>2. 보유 및 이용 기간</h2>
              <p>홈페이지 서버에는 문의 내용이 저장되지 않습니다. 담당자 휴대폰으로 받은 문자와 통화 기록은 상담이 끝난 뒤 6개월 이내에 삭제합니다. 관계 법령에 따라 보존해야 하는 경우에는 그 기간 동안 보관합니다. 문자와 통화에는 이용자가 가입한 통신사의 정책이, 카카오톡 등 외부 채널에는 해당 서비스의 정책이 적용됩니다.</p>
            </section>

            <section className="policy-section">
              <h2>3. 제3자 제공 및 처리 위탁</h2>
              <p>재경로지스는 문의 정보를 제3자에게 판매하거나 제공하지 않습니다. 웹사이트 운영을 위해 아래 업체를 이용합니다. 카카오톡 상담 또는 Google 지도 링크를 선택하면 외부 서비스로 이동하며 해당 서비스의 정책이 적용됩니다.</p>
              <ul>
                <li>Cloudflare, Inc.: 웹사이트 서버 운영</li>
                <li>이용자의 통신사: 이용자가 직접 보내는 문자의 전달</li>
                <li>카카오톡 채널: 서비스 상담 연결</li>
                <li>Google 지도: 본사 위치 확인</li>
              </ul>
            </section>

            <section className="policy-section">
              <h2>4. 쿠키 및 자동 수집 정보</h2>
              <p>현재 재경로지스｜물류는 맞춤형 광고나 방문자 분석을 위한 자체 쿠키를 사용하지 않습니다. 다만 호스팅·통신 과정에서 서비스 안정성과 보안을 위한 접속 기록 등이 관련 사업자의 시스템에 생성될 수 있으며, 이에 대해서는 해당 사업자의 정책이 적용됩니다.</p>
            </section>

            <section className="policy-section">
              <h2>5. 정보주체의 권리</h2>
              <p>이용자는 개인정보 처리 여부의 확인, 열람, 정정·삭제, 처리정지 등 관계 법령에서 정한 권리를 행사할 수 있습니다. 보낸 문의의 삭제를 원하시면 아래 담당 부서로 연락해 주세요. 확인 후 지체 없이 처리하겠습니다.</p>
            </section>

            <section className="policy-section">
              <h2>6. 개인정보의 안전성 확보 조치</h2>
              <p>웹사이트는 암호화된 통신(HTTPS)으로 제공합니다. 담당자 휴대폰으로 전달된 문의 내용은 담당자만 열람하도록 관리합니다.</p>
            </section>

            <section className="policy-section" id="privacy-contact">
              <h2>7. 개인정보 보호 문의</h2>
              <p>개인정보 보호와 관련한 문의 또는 권리 행사는 다음 담당 부서로 연락해 주세요.</p>
              <ul>
                <li>담당 부서: 경영지원부</li>
                <li>전화: <a href="tel:0708008100">070-800-8100</a></li>
                <li>이메일: <a href="mailto:sk@jeakyung.com">sk@jeakyung.com</a></li>
              </ul>
            </section>

            <section className="policy-section">
              <h2>8. 개정 고지</h2>
              <p>본 방침은 2026년 11월 16일부터 적용됩니다. 내용이 변경되는 경우 웹사이트를 통해 공지합니다.</p>
            </section>
          </article>
        </div>
      </section>
    </>
  );
}
