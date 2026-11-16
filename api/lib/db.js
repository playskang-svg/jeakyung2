// D1 헬퍼. env.DB 바인딩 사용. D1 batch() 는 하나의 트랜잭션이다(원자적 다중 쓰기에 쓴다).
export const uuid = () => crypto.randomUUID();
export const nowIso = () => new Date().toISOString();
export const stmt = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
export const all = async (env, sql, ...args) => (await stmt(env, sql, ...args).all()).results;
export const first = (env, sql, ...args) => stmt(env, sql, ...args).first();
export const run = (env, sql, ...args) => stmt(env, sql, ...args).run();
export const batch = (env, statements) => env.DB.batch(statements);
// IN (?, ?, ...) 용 자리표시자. D1 은 바인딩 100개 제한이 있으니 큰 목록은 나눠서 쓴다.
export const placeholders = (n) => Array(n).fill('?').join(',');
export const bool = (v) => (v ? 1 : 0);
export const parseJson = (s, fallback = null) => { try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; } };
