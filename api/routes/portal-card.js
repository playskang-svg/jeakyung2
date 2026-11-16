// portal: 명함관리 저장. 본인 명함만 읽고 쓴다(남의 명함을 읽는 경로는 없다).
import { rpc } from '../lib/rpc.js';
import { first, run, nowIso, parseJson } from '../lib/db.js';
import { requireMember } from '../lib/auth.js';
import { bad } from '../lib/portalUtil.js';

// 사진이 data: 주소로 들어갈 수 있어 넉넉히 두되, D1 한 행 한도(약 2MB)보다는 작게 막는다.
const MAX_CARD_CHARS = 1_000_000;

export function registerBusinessCard() {
  rpc('get_my_business_card', async (ctx) => {
    const { user } = await requireMember(ctx);
    const row = await first(ctx.env, 'SELECT card FROM business_cards WHERE profile_id=?', user.id);
    return row ? parseJson(row.card, null) : null;
  });

  rpc('save_my_business_card', async (ctx, p) => {
    const { user } = await requireMember(ctx);
    const card = p?.p_card;
    if (card === null || typeof card !== 'object' || Array.isArray(card)) bad('명함 형식이 올바르지 않습니다.', 'invalid_business_card');
    const json = JSON.stringify(card);
    if (json.length > MAX_CARD_CHARS) bad('명함 내용이 너무 큽니다. 사진 크기를 줄여 주세요.', 'business_card_too_large');
    await run(ctx.env,
      `INSERT INTO business_cards (profile_id, card, updated_at) VALUES (?,?,?)
       ON CONFLICT(profile_id) DO UPDATE SET card=excluded.card, updated_at=excluded.updated_at`,
      user.id, json, nowIso());
    return { ok: true };
  });
}
