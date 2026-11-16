// 구글 드라이브 같은 외부 화면을 그룹웨어 위에 작은 별도 창(팝업)으로 연다.
// 같은 이름의 창을 재사용해 누를 때마다 창이 늘어나지 않는다. 팝업이 차단되면 null 을 돌려주니
// 호출한 쪽은 평소 링크 동작(새 탭)에 맡긴다.
export const isDriveUrl = (url) => /^https:\/\/drive\.google\.com\//i.test(String(url || ''));

export function openPopupWindow(url, name = 'gw-shared-files') {
  const width = Math.min(1200, window.screen.availWidth - 80);
  const height = Math.min(800, window.screen.availHeight - 80);
  const left = Math.max(0, Math.round((window.screen.availWidth - width) / 2));
  const top = Math.max(0, Math.round((window.screen.availHeight - height) / 2));
  const popup = window.open(url, name, `popup=yes,width=${width},height=${height},left=${left},top=${top},noopener,noreferrer`);
  return popup || null;
}

// <a href target="_blank" onClick={onPopupLinkClick}> 용. 팝업이 열리면 기본 이동(새 탭)을 막는다.
export function onPopupLinkClick(event) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) return;
  if (openPopupWindow(event.currentTarget.href)) event.preventDefault();
}
