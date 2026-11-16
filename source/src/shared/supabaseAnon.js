// 공개 사이트는 로그인 없이 읽기만 한다. 그룹웨어 세션과 섞이지 않도록 토큰을 싣지 않는 작은 rpc 클라이언트만 둔다.
// 서버(/api/gw/rpc/:name)가 게시된 글·활성 팝업만 돌려준다. supabase-js 를 끌고 오지 않아 마케팅 페이지 번들이 가볍다.
async function rpc(name, params = {}) {
  try {
    const response = await fetch(`/api/gw/rpc/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params ?? {}),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = body?.error;
      return { data: null, error: Object.assign(new Error((typeof detail === 'string' ? detail : detail?.message) || '요청을 처리하지 못했습니다.'), { status: response.status }) };
    }
    return { data: body && 'data' in body ? body.data : null, error: null };
  } catch {
    return { data: null, error: new Error('서버에 연결하지 못했습니다.') };
  }
}

export const publicSupabase = { rpc };
