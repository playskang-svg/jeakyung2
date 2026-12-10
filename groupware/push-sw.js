// 재경솔루션 휴대폰 알림(웹 푸시) 서비스 워커. 범위: /groupware/
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(d.title || '재경솔루션', {
    body: d.body || '새 알림이 있습니다.',
    tag: d.tag || undefined,
    renotify: Boolean(d.tag),
    icon: '/groupware/icon-192.png',
    badge: '/groupware/badge-96.png',
    data: { url: d.url || '/groupware/dashboard' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/groupware/dashboard', self.location.origin).href;
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of list) {
      if (!client.url.startsWith(`${self.location.origin}/groupware`)) continue;
      try {
        await client.focus();
        if ('navigate' in client) { await client.navigate(url); return; }
      } catch { /* 아래에서 새 창 */ }
    }
    await self.clients.openWindow(url);
  })());
});

// 브라우저가 구독을 바꾸면(만료 갱신) 다시 등록한다.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const old = event.oldSubscription;
    const key = old?.options?.applicationServerKey;
    if (!key) return;
    const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await fetch('/api/gw/push/renew', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ old_endpoint: old.endpoint, subscription: sub.toJSON() }) }).catch(() => {});
  })());
});
