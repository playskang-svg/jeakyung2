// 핫라인(HOTLINE): 업무 관련 외부 연락처(노무사·세무사·변호사·보험·협력사 등)를 명함 카드로 모아 두는 곳.
//  - 보기: 승인 직원 모두. 추가·수정·삭제: 관리자(admin 이상).
//  - 테이블은 처음 쓸 때 만든다(hotline_contacts).
import { fail } from '../lib/http.js';
import { all, first, run, uuid, nowIso } from '../lib/db.js';
import { requireMember, getEffectiveRole, roleAtLeast } from '../lib/auth.js';

let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hotline_contacts (
      id TEXT PRIMARY KEY, category TEXT NOT NULL DEFAULT '기타', name TEXT NOT NULL, title TEXT, company TEXT,
      mobile TEXT, phone TEXT, fax TEXT, email TEXT, address TEXT, website TEXT, kakao TEXT, memo TEXT,
      is_pinned INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 100,
      created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS hotline_contacts_cat_idx ON hotline_contacts(category, sort_order)'),
  ]);
  ready = true;
}

const FIELDS = { category: 30, name: 60, title: 60, company: 100, mobile: 40, phone: 40, fax: 40, email: 200, address: 300, website: 300, kakao: 100, memo: 1000 };
const clean = (v, n) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };

async function canEdit(env, userId) { return roleAtLeast(await getEffectiveRole(env, userId), 'admin'); }

export function register(router) {
  const P = '/api/gw/hotline';

  router.add('GET', P, async (ctx) => {
    const { user } = await requireMember(ctx);
    await ensure(ctx.env);
    const rows = await all(ctx.env, 'SELECT * FROM hotline_contacts ORDER BY is_pinned DESC, sort_order, category, name');
    return { can_edit: await canEdit(ctx.env, user.id), contacts: rows.map((r) => ({ ...r, is_pinned: !!r.is_pinned })) };
  });

  router.add('POST', P, async (ctx) => {
    const { user } = await requireMember(ctx);
    if (!(await canEdit(ctx.env, user.id))) fail(403, '핫라인 연락처는 관리자만 고칠 수 있습니다.', 'hotline_edit_denied');
    await ensure(ctx.env);
    const b = await ctx.body();
    const v = Object.fromEntries(Object.entries(FIELDS).map(([k, n]) => [k, clean(b[k], n)]));
    if (!v.name) fail(400, '이름을 입력하세요.', 'name_required');
    v.category = v.category || '기타';
    const pinned = b.is_pinned ? 1 : 0;
    const sort = Number.isFinite(Number(b.sort_order)) ? Math.max(0, Math.min(9999, Math.trunc(Number(b.sort_order)))) : 100;
    const now = nowIso();
    const cols = Object.keys(FIELDS);
    if (b.id) {
      const ex = await first(ctx.env, 'SELECT id FROM hotline_contacts WHERE id=?', String(b.id));
      if (!ex) fail(404, '연락처를 찾을 수 없습니다.', 'not_found');
      await run(ctx.env, `UPDATE hotline_contacts SET ${cols.map((c) => `${c}=?`).join(',')}, is_pinned=?, sort_order=?, updated_by=?, updated_at=? WHERE id=?`,
        ...cols.map((c) => v[c]), pinned, sort, user.id, now, ex.id);
      return { id: ex.id };
    }
    const id = uuid();
    await run(ctx.env, `INSERT INTO hotline_contacts (id,${cols.join(',')},is_pinned,sort_order,created_by,created_at,updated_by,updated_at)
      VALUES (?,${cols.map(() => '?').join(',')},?,?,?,?,?,?)`, id, ...cols.map((c) => v[c]), pinned, sort, user.id, now, user.id, now);
    return { id };
  });

  router.add('POST', `${P}/delete`, async (ctx) => {
    const { user } = await requireMember(ctx);
    if (!(await canEdit(ctx.env, user.id))) fail(403, '핫라인 연락처는 관리자만 지울 수 있습니다.', 'hotline_edit_denied');
    await ensure(ctx.env);
    const b = await ctx.body();
    await run(ctx.env, 'DELETE FROM hotline_contacts WHERE id=?', String(b.id ?? ''));
    return { ok: true };
  });
}
