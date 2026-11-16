// portal 도메인 공용 보조 함수. 기존 api/lib 시그니처는 건드리지 않고 이 파일에만 둔다.
import { fail } from './http.js';
import { getEffectiveRole } from './auth.js';
import { run, uuid, nowIso } from './db.js';

export const bad = (message, code = 'invalid_argument') => fail(400, message, code);
export const missing = (message) => fail(404, message, 'not_found');

// 원본 `(x->>'k')::boolean` 처럼 true/false 문자열·숫자도 받는다. 비어 있으면 기본값.
export function toBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value).trim().toLowerCase();
  if (['true', 't', '1', 'yes', 'y', 'on'].includes(s)) return true;
  if (['false', 'f', '0', 'no', 'n', 'off'].includes(s)) return false;
  return bad('올바르지 않은 값입니다.', 'invalid_boolean');
}

export function toInt(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) return bad('숫자가 올바르지 않습니다.', 'invalid_integer');
  return n;
}

// timestamptz 입력 → ISO(밀리초 3자리, Z). 문자열 정렬·비교가 시간순과 같아지도록 항상 이 형식으로 저장한다.
export function toIso(value, code = 'invalid_timestamp') {
  if (value === undefined || value === null || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return bad('날짜 형식이 올바르지 않습니다.', code);
  return d.toISOString();
}

export const trimmed = (v) => String(v ?? '').trim();
export const nullIfEmpty = (v) => { const s = trimmed(v); return s === '' ? null : s; };

// 로그인했고 승인된 직원이면 {user, role}, 아니면 null (원본의 is_approved_member() 가 false 인 경우).
export async function memberOrNull(ctx) {
  const user = await ctx.user();
  if (!user) return null;
  const role = await getEffectiveRole(ctx.env, user.id);
  return role ? { user, role } : null;
}

// 한국 시각 기준 오늘(YYYY-MM-DD). 출퇴근 날짜를 끊는 기준.
export const seoulDate = (ms = Date.now()) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const uuidLike = (v) => typeof v === 'string' && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(v);
// 비어 있으면 null, 값이 있으면 uuid 형식이어야 한다(원본의 ::uuid 캐스팅).
export function toUuid(value, code = 'invalid_uuid') {
  const s = nullIfEmpty(value);
  if (s === null) return null;
  return uuidLike(s) ? s.toLowerCase() : bad('식별자 형식이 올바르지 않습니다.', code);
}

// 구글 문서·일정 작업 기록(google_activity_logs). Worker(calendar/google.js)와 rpc 가 함께 쓴다.
export const GOOGLE_KINDS = ['doc_create', 'event_create', 'event_update', 'event_delete'];
export async function logGoogleActivity(env, userId, kind, title, targetId = null, url = null) {
  if (!GOOGLE_KINDS.includes(kind)) return null;
  const id = uuid();
  await run(env, 'INSERT INTO google_activity_logs (id,user_id,kind,title,target_id,url,created_at) VALUES (?,?,?,?,?,?,?)',
    id, userId, kind, (trimmed(title) || '(제목 없음)').slice(0, 300), targetId ?? null, url ?? null, nowIso());
  return id;
}
