// supabase-js 호환 클라이언트(부분집합). 같은 이름(`supabase`, `requireSupabase` …)으로 Cloudflare Worker API(/api/gw)에 말한다.
// 지원: rpc, auth.*, functions.invoke, channel/removeChannel.  .from() 과 storage 는 지원하지 않는다 — 서비스 코드가 전용 rpc/엔드포인트를 쓴다.
import {
  apiFetch, captureRecoveryToken, clearRecoveryToken, clearSession, getAccessToken, getRecoveryToken, makeError,
  readSession, saveSession, sessionNeedsRefresh, subscribeAuth,
} from './api.js';
import { configureRealtime, createChannel, removeChannel as removeRealtimeChannel } from './realtime.js';

export const SUPABASE_CONFIGURATION_MESSAGE = 'Supabase 연결 설정이 필요합니다.'; // authService 가 이 문자열로 비교한다.
export const isSupabaseConfigured = true;

captureRecoveryToken();
configureRealtime({ getToken: getAccessToken });

const unwrap = ({ data, error }) => (error ? { data: null, error } : { data, error: null });
const unsupported = (what) => () => { throw new Error(`${what} 는 지원하지 않습니다. 서비스에서 전용 rpc/엔드포인트를 사용하세요.`); };

let refreshing = null;
async function refreshSession() {
  if (!getAccessToken()) return { data: { session: null, user: null }, error: makeError(400, { error: { message: 'Auth session missing!', code: 'session_not_found' } }) };
  refreshing ??= apiFetch('/auth/refresh', { method: 'POST' }).finally(() => { refreshing = null; });
  const { data, error } = await refreshing;
  if (error) return { data: { session: null, user: null }, error };
  saveSession(data.session, 'TOKEN_REFRESHED');
  return { data: { session: data.session, user: data.user }, error: null };
}

const auth = {
  async signInWithPassword({ email, password }) {
    const { data, error } = await apiFetch('/auth/signin', { method: 'POST', body: { email, password } });
    if (error) return { data: { user: null, session: null }, error };
    saveSession(data.session, 'SIGNED_IN');
    return { data: { user: data.user, session: data.session }, error: null };
  },

  async signUp({ email, password, options = {} }) {
    const { data, error } = await apiFetch('/auth/signup', { method: 'POST', body: { email, password, options: { data: options.data ?? {} } } });
    if (error) return { data: { user: null, session: null }, error };
    return { data: { user: data.user, session: null }, error: null };
  },

  async signOut() {
    if (getAccessToken()) await apiFetch('/auth/signout', { method: 'POST' }); // 서버 실패와 무관하게 이 기기는 로그아웃한다.
    clearSession('SIGNED_OUT');
    return { error: null };
  },

  async getSession() {
    let session = readSession();
    if (session && sessionNeedsRefresh(session)) {
      await refreshSession(); // 실패해도 기존 세션으로 계속한다.
      session = readSession();
    }
    return { data: { session }, error: null };
  },

  // shortcut: 서버 확인 없이 저장된 세션의 사용자만 돌려준다. 서버는 모든 호출에서 토큰을 다시 검증한다.
  async getUser() {
    const session = readSession();
    if (!session) return { data: { user: null }, error: makeError(400, { error: { message: 'Auth session missing!', code: 'session_not_found' } }) };
    return { data: { user: session.user }, error: null };
  },

  refreshSession,

  // 이메일 발송이 없다. 항상 성공으로 응답하고, 관리자가 재설정 링크를 발급해 전달한다.
  async resetPasswordForEmail(email) {
    const { error } = await apiFetch('/auth/reset-request', { method: 'POST', body: { email } });
    return error ? { data: null, error } : { data: {}, error: null };
  },

  // 복구 링크로 들어왔으면(reset_token) 토큰으로, 아니면 로그인한 사용자의 비밀번호를 바꾼다.
  async updateUser({ password, current_password: currentPassword }) {
    const recovery = getRecoveryToken();
    if (recovery) {
      const { error } = await apiFetch('/auth/reset', { method: 'POST', body: { token: recovery, password } });
      if (error) return { data: { user: null }, error };
      clearRecoveryToken();
      return { data: { user: null }, error: null };
    }
    const { data, error } = await apiFetch('/auth/password', { method: 'POST', body: { password, current_password: currentPassword } });
    return error ? { data: { user: null }, error } : { data: { user: data.user }, error: null };
  },

  hasRecoveryToken: () => !!getRecoveryToken(),

  onAuthStateChange(callback) {
    const unsubscribe = subscribeAuth((event, session) => callback(event, session));
    return { data: { subscription: { unsubscribe } } };
  },
};

export const supabase = {
  auth,

  // POST /api/gw/rpc/:name → { data, error }
  async rpc(name, params = {}) {
    return unwrap(await apiFetch(`/rpc/${encodeURIComponent(name)}`, { method: 'POST', body: params ?? {} }));
  },

  functions: {
    // FormData 면 multipart 그대로 보낸다. 오류는 supabase-js FunctionsHttpError 처럼 error.context(Response) 를 갖는다.
    async invoke(name, { body, headers = {}, method = 'POST' } = {}) {
      const result = await apiFetch(`/fn/${encodeURIComponent(name)}`, { method, body, headers });
      if (result.error) return { data: null, error: Object.assign(result.error, { context: result.response }) };
      return { data: result.data, error: null };
    },
  },

  channel: (name, options) => createChannel(name, { getToken: getAccessToken, ...(options || {}) }),
  removeChannel: (channel) => removeRealtimeChannel(channel),

  from: unsupported('supabase.from()'),
  storage: { from: unsupported('supabase.storage') },
};

export function requireSupabase() {
  return supabase;
}
