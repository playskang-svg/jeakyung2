// Cloudflare Worker API(/api/gw) 호출 + 로그인 세션 저장소. supabase.js(호환 클라이언트)가 이 위에서 동작한다.
const API_BASE = '/api/gw';
const SESSION_KEY = 'gw.auth.session';
const RECOVERY_KEY = 'gw.auth.reset_token';
const REFRESH_WHEN_LEFT_SEC = 15 * 86400; // 만료까지 15일 미만이면 갱신(슬라이딩 30일)

let memorySession = null; // localStorage 를 못 쓰는 환경(사생활 보호 모드 등)에서만 쓴다.
const listeners = new Set();

const nowSec = () => Math.floor(Date.now() / 1000);

function parse(raw) {
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}

function readStored() {
  try { return parse(localStorage.getItem(SESSION_KEY)); } catch { return memorySession; }
}

export function emitAuthEvent(event, session) {
  listeners.forEach((cb) => { try { cb(event, session); } catch { /* 구독자 오류는 무시 */ } });
}

export function subscribeAuth(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function writeSession(session, event) {
  memorySession = session;
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* 메모리 사본만 쓴다 */ }
  if (event) emitAuthEvent(event, session);
}

export const saveSession = (session, event = 'SIGNED_IN') => writeSession(session, event);
export const clearSession = (event = 'SIGNED_OUT') => writeSession(null, event);

// 만료된 세션은 없는 것으로 본다.
export function readSession() {
  const session = readStored();
  if (!session?.access_token) return null;
  if (session.expires_at && session.expires_at <= nowSec()) { writeSession(null); return null; }
  return session;
}

export const getAccessToken = () => readSession()?.access_token ?? '';
export const sessionNeedsRefresh = (session) => !!session?.expires_at && session.expires_at - nowSec() < REFRESH_WHEN_LEFT_SEC;

// 다른 탭에서 로그인/로그아웃하면 이 탭도 알아챈다.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== SESSION_KEY) return;
    const next = parse(event.newValue);
    memorySession = next;
    emitAuthEvent(next ? 'SIGNED_IN' : 'SIGNED_OUT', next);
  });
}

// ---- 비밀번호 재설정 링크의 토큰(?reset_token=…): 주소창에 남지 않도록 sessionStorage 로 옮긴다. ----
export function captureRecoveryToken() {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get('reset_token');
    if (!token) return;
    sessionStorage.setItem(RECOVERY_KEY, token);
    url.searchParams.delete('reset_token');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  } catch { /* 무시 */ }
}
export const getRecoveryToken = () => { try { return sessionStorage.getItem(RECOVERY_KEY) || ''; } catch { return ''; } };
export const clearRecoveryToken = () => { try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* 무시 */ } };

// ---- 요청 ----
export function makeError(status, body, fallback = '요청을 처리하지 못했습니다.') {
  const detail = body?.error;
  const message = (typeof detail === 'string' ? detail : detail?.message) || fallback;
  const code = (typeof detail === 'object' && detail?.code) || '';
  return Object.assign(new Error(message), { name: 'ApiError', status, code, error_code: code });
}

// 결과: { ok, status, data, error, response }.  data 는 서버가 { data } 로 감싼 값, 오류는 supabase-js 처럼 Error 객체.
export async function apiFetch(path, { method = 'GET', body, headers = {}, token } = {}) {
  const auth = token ?? getAccessToken();
  const init = { method, headers: { ...headers } };
  if (auth) init.headers.Authorization = `Bearer ${auth}`;
  if (body instanceof FormData || typeof body === 'string' || body instanceof Blob) {
    init.body = body;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch {
    return { ok: false, status: 0, data: null, response: null, error: Object.assign(new Error('서버에 연결하지 못했습니다.'), { name: 'ApiError', status: 0, code: 'network_error', error_code: 'network_error' }) };
  }
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('json') ? await response.clone().json().catch(() => null) : null;
  if (response.ok) return { ok: true, status: response.status, data: payload && 'data' in payload ? payload.data : payload, error: null, response };

  const error = makeError(response.status, payload);
  // 토큰이 서버에서 거부되면(만료·강제 로그아웃) 이 기기의 세션도 비운다.
  if (response.status === 401 && auth && error.code === 'not_authenticated') clearSession();
  return { ok: false, status: response.status, data: null, error, response };
}

// 로그인 여부와 무관하게 쓰는 단순 호출(오류는 throw).
export async function apiJson(path, options) {
  const result = await apiFetch(path, options);
  if (result.error) throw result.error;
  return result.data;
}

// 공개 이미지 등을 <img> 로 보여 주기 위한 인증 다운로드 → object URL (경로별로 캐시).
const blobCache = new Map();
export async function fetchBlobUrl(path) {
  if (blobCache.has(path)) return blobCache.get(path);
  const promise = (async () => {
    const token = getAccessToken();
    const response = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!response.ok) throw makeError(response.status, await response.json().catch(() => null));
    return URL.createObjectURL(await response.blob());
  })();
  blobCache.set(path, promise);
  promise.catch(() => blobCache.delete(path));
  return promise;
}
