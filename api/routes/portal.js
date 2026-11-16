// portal 도메인(대시보드·링크 페이지·버튼 박스·공개 사이트 글·팝업·출퇴근·구글 기록·사용량). 구현은 portal-*.js 에 나눠 두었다.
import { registerDashboard, registerQuickLinks } from './portal-dashboard.js';
import { registerButtonBoxes, registerLinkPages } from './portal-links.js';
import { registerContent } from './portal-content.js';
import { registerMisc } from './portal-misc.js';
import { registerBusinessCard } from './portal-card.js';
import { registerDirectory } from './portal-directory.js';

export function register(router) {
  registerDashboard();
  registerQuickLinks();
  registerButtonBoxes();
  registerLinkPages();
  registerContent(router);
  registerMisc();
  registerBusinessCard();
  registerDirectory();
}
