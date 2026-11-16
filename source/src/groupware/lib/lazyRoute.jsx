import { Component, lazy, Suspense } from 'react';

// 지연 로딩하는 화면(글쓰기 편집기, 관리자 등)의 안전장치.
// 배포할 때마다 부품 파일 이름이 바뀌고 예전 파일은 지워진다. 배포 전에 열어 둔 화면(특히 휴대폰의 열린 탭)에서 그 화면을
// 누르면 지워진 파일을 요청해 "불러오고 있습니다"에서 멈추거나 화면이 하얗게 되었다.
//  1) 불러오기에 실패하면 새로 고쳐 최신 화면을 받는다(15초 안에 다시 실패하면 되풀이하지 않는다).
//  2) 그래도 안 되면 하얀 화면 대신 안내와 새로고침 단추를 보여 준다.
const RELOAD_KEY = 'gw.chunk-reload-at';

export const lazyRoute = (factory) => lazy(() => factory().catch((error) => {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last > 15000) {
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      window.location.reload();
      return new Promise(() => {}); // 새로 고치는 동안 화면을 그대로 둔다
    }
  } catch { /* sessionStorage 를 못 쓰는 환경이면 아래 안내로 간다 */ }
  throw error;
}));

class LoadFailed extends Component {
  constructor(props) { super(props); this.state = { failed: false }; }

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="gw-notice gw-notice--warning" role="alert">
        <p>화면을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.</p>
        <button type="button" className="gw-secondary-button" onClick={() => window.location.reload()}>새로고침</button>
      </div>
    );
  }
}

export function LazyBoundary({ message, children }) {
  return (
    <LoadFailed>
      <Suspense fallback={<p className="gw-empty-state" role="status">{message}</p>}>{children}</Suspense>
    </LoadFailed>
  );
}
