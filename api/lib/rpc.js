// Supabase rpc('name', params) 호환 레지스트리. 프론트는 POST /api/gw/rpc/:name  body=params 를 그대로 보낸다.
// 핸들러 시그니처: (ctx, params) => data. 결과는 { data } 로 감싸 반환, 오류는 HttpError 를 던진다.
const handlers = new Map();
export const rpc = (name, fn) => { handlers.set(name, fn); };
export const getRpc = (name) => handlers.get(name);
