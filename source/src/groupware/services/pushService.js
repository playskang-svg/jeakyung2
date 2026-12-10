// 휴대폰 알림(웹 푸시) 켜기/끄기. 서버: /api/gw/push/*, 서비스 워커: /groupware/push-sw.js
import { apiJson } from '../lib/api.js';

const SW_URL = '/groupware/push-sw.js';

export const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
export const isMobile = () => /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent) || isIos();
export const permission = () => (pushSupported() ? Notification.permission : 'unsupported');

function keyBytes(b64) {
  const s = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function registration() {
  return (await navigator.serviceWorker.getRegistration('/groupware/')) || navigator.serviceWorker.register(SW_URL, { scope: '/groupware/' });
}

// 허용이 이미 돼 있으면 조용히 구독을 서버와 맞춘다(기기 교체·만료 대비).
export async function syncPush() {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const { publicKey } = await apiJson('/push/key');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  }
  await apiJson('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  return true;
}

// 반드시 버튼 클릭 안에서 부른다(브라우저가 사용자 동작 없이는 허용 창을 막는다).
export async function enablePush() {
  if (!pushSupported()) throw new Error(isIos() && !isStandalone()
    ? '아이폰은 Safari 공유 버튼 → "홈 화면에 추가" 후, 홈 화면의 재경솔루션 아이콘으로 열어서 켜 주세요.'
    : '이 브라우저는 알림을 지원하지 않습니다. 크롬이나 삼성인터넷으로 열어 주세요.');
  const reg = await registration();
  const result = await Notification.requestPermission();
  if (result !== 'granted') throw new Error('알림이 차단되어 있습니다. 브라우저 설정 → 사이트 설정 → 알림에서 jeakyung.com 을 허용해 주세요.');
  await navigator.serviceWorker.ready;
  const { publicKey } = await apiJson('/push/key');
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await apiJson('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  return true;
}

export async function disablePush() {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.getRegistration('/groupware/');
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await apiJson('/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
}

export const testPush = () => apiJson('/push/test', { method: 'POST', body: {} });
export const pushStatus = () => apiJson('/push/status');

// ---- 카카오톡 '나에게 보내기' 연결
export const kakaoStatus = () => apiJson('/kakao/status');
export async function startKakaoLink() {
  const { url } = await apiJson('/kakao/start', { method: 'POST', body: {} });
  window.location.href = url;
}
export const unlinkKakao = () => apiJson('/kakao/unlink', { method: 'POST', body: {} });
export const testKakao = () => apiJson('/kakao/test', { method: 'POST', body: {} });
