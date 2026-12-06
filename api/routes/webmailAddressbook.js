// E-mail 주소록: 개인 주소(내가 저장) · 그룹 · 수집된 수신자(보낸 주소 자동) · 직원(그룹웨어 회원, 읽기 전용).
// 가져오기: vCard(.vcf)·CSV, 내보내기: vCard·CSV. 메일 쓰기의 받는 사람 자동완성·주소록 고르기에 연동된다.
import { fail } from '../lib/http.js';
import { all, first, run, batch, stmt, uuid, nowIso } from '../lib/db.js';
import { requireMember } from '../lib/auth.js';
import { parseVcards, buildVcards, parseCsvContacts, buildCsv } from '../lib/contactsFormat.js';

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const FIELDS = ['name', 'email', 'company', 'department', 'title', 'phone', 'mobile', 'memo'];
const MAX_CONTACTS = 5000;
const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);

async function groupIdFor(env, userId, name, cache) {
  const n = clean(name, 60);
  if (!n) return null;
  if (cache?.has(n)) return cache.get(n);
  let row = await first(env, 'SELECT id FROM webmail_address_groups WHERE user_id=? AND name=?', userId, n);
  if (!row) {
    row = { id: uuid() };
    await run(env, 'INSERT INTO webmail_address_groups (id,user_id,name,created_at) VALUES (?,?,?,?)', row.id, userId, n, nowIso());
  }
  cache?.set(n, row.id);
  return row.id;
}

// 여러 건 한꺼번에 넣기. 같은 주소가 있으면 비어 있는 칸만 채우고 이름은 새 값으로.
export async function upsertContacts(env, userId, list, { source = 'import', overwrite = false } = {}) {
  const count = await first(env, 'SELECT COUNT(*) AS n FROM webmail_address_book WHERE user_id=?', userId);
  if ((count?.n || 0) + list.length > MAX_CONTACTS) fail(400, `주소록은 ${MAX_CONTACTS}명까지 저장할 수 있습니다.`, 'addressbook_full');
  const cache = new Map();
  const now = nowIso();
  const seen = new Set();
  const statements = [];
  let added = 0;
  for (const c of list) {
    const email = clean(c.email, 254).toLowerCase();
    if (!EMAIL.test(email) || seen.has(email)) continue;
    seen.add(email);
    const groupId = c.group_id !== undefined ? (c.group_id || null) : await groupIdFor(env, userId, c.group, cache);
    const v = Object.fromEntries(FIELDS.map((f) => [f, clean(c[f], f === 'memo' ? 2000 : 200)]));
    statements.push(stmt(env,
      `INSERT INTO webmail_address_book (id,user_id,group_id,name,email,company,department,title,phone,mobile,memo,source,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(user_id,email) DO UPDATE SET
         name=CASE WHEN ?15 OR webmail_address_book.name='' THEN excluded.name ELSE webmail_address_book.name END,
         company=CASE WHEN ?15 OR webmail_address_book.company='' THEN excluded.company ELSE webmail_address_book.company END,
         department=CASE WHEN ?15 OR webmail_address_book.department='' THEN excluded.department ELSE webmail_address_book.department END,
         title=CASE WHEN ?15 OR webmail_address_book.title='' THEN excluded.title ELSE webmail_address_book.title END,
         phone=CASE WHEN ?15 OR webmail_address_book.phone='' THEN excluded.phone ELSE webmail_address_book.phone END,
         mobile=CASE WHEN ?15 OR webmail_address_book.mobile='' THEN excluded.mobile ELSE webmail_address_book.mobile END,
         memo=CASE WHEN ?15 OR webmail_address_book.memo='' THEN excluded.memo ELSE webmail_address_book.memo END,
         group_id=COALESCE(excluded.group_id, webmail_address_book.group_id),
         updated_at=excluded.updated_at`,
      uuid(), userId, groupId, v.name, email, v.company, v.department, v.title, v.phone, v.mobile, v.memo, source, now, now, overwrite ? 1 : 0));
    added += 1;
  }
  for (let i = 0; i < statements.length; i += 50) await batch(env, statements.slice(i, i + 50));
  return added;
}

const listContacts = (env, userId) => all(env,
  `SELECT b.*, g.name AS group_name FROM webmail_address_book b LEFT JOIN webmail_address_groups g ON g.id=b.group_id
    WHERE b.user_id=? ORDER BY b.starred DESC, b.name COLLATE NOCASE, b.email`, userId);

export function register(router) {
  const P = '/api/gw/webmail/addressbook';

  // 전체(개인 주소 + 그룹 + 수집된 수신자 + 직원). 사람 수가 수천 명을 넘지 않으므로 한 번에 내려 화면에서 거른다.
  router.add('GET', P, async (ctx) => {
    const { user } = await requireMember(ctx);
    const [groups, contacts, collected, staff] = await Promise.all([
      all(ctx.env, 'SELECT id, name FROM webmail_address_groups WHERE user_id=? ORDER BY sort_order, name', user.id),
      listContacts(ctx.env, user.id),
      all(ctx.env, 'SELECT name, address AS email, used_count, last_used_at FROM webmail_contacts WHERE user_id=? ORDER BY used_count DESC, last_used_at DESC LIMIT 1000', user.id),
      all(ctx.env, `SELECT p.id, COALESCE(NULLIF(p.name,''), u.email) AS name, COALESCE(w.email, u.email) AS email, d.name AS department
                      FROM profiles p JOIN users u ON u.id=p.id LEFT JOIN departments d ON d.id=p.department_id
                      LEFT JOIN webmail_accounts w ON w.user_id=p.id
                     WHERE p.membership_status='approved' ORDER BY p.name`),
    ]);
    return { groups, contacts, collected, staff };
  });

  router.add('POST', `${P}/save`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const body = await ctx.body();
    const email = clean(body.email, 254).toLowerCase();
    if (!EMAIL.test(email)) fail(400, '메일 주소를 확인하세요.', 'addressbook_bad_email');
    const v = Object.fromEntries(FIELDS.map((f) => [f, clean(body[f], f === 'memo' ? 2000 : 200)]));
    const groupId = body.group_id ? (await first(ctx.env, 'SELECT id FROM webmail_address_groups WHERE id=? AND user_id=?', body.group_id, user.id))?.id || null : null;
    const now = nowIso();
    if (body.id) {
      const own = await first(ctx.env, 'SELECT id FROM webmail_address_book WHERE id=? AND user_id=?', body.id, user.id);
      if (!own) fail(404, '연락처를 찾을 수 없습니다.', 'addressbook_not_found');
      const dup = await first(ctx.env, 'SELECT id FROM webmail_address_book WHERE user_id=? AND email=? AND id<>?', user.id, email, body.id);
      if (dup) fail(409, '같은 메일 주소가 이미 주소록에 있습니다.', 'addressbook_duplicate');
      await run(ctx.env, `UPDATE webmail_address_book SET group_id=?, name=?, email=?, company=?, department=?, title=?, phone=?, mobile=?, memo=?, starred=?, updated_at=? WHERE id=? AND user_id=?`,
        groupId, v.name, email, v.company, v.department, v.title, v.phone, v.mobile, v.memo, body.starred ? 1 : 0, now, body.id, user.id);
      return { id: body.id };
    }
    const dup = await first(ctx.env, 'SELECT id FROM webmail_address_book WHERE user_id=? AND email=?', user.id, email);
    if (dup) fail(409, '같은 메일 주소가 이미 주소록에 있습니다.', 'addressbook_duplicate');
    const id = uuid();
    await run(ctx.env, `INSERT INTO webmail_address_book (id,user_id,group_id,name,email,company,department,title,phone,mobile,memo,starred,source,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'manual',?,?)`, id, user.id, groupId, v.name, email, v.company, v.department, v.title, v.phone, v.mobile, v.memo, body.starred ? 1 : 0, now, now);
    return { id };
  });

  router.add('POST', `${P}/delete`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const ids = (Array.isArray((await ctx.body()).ids) ? (await ctx.body()).ids : []).map(String).slice(0, 1000);
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      await run(ctx.env, `DELETE FROM webmail_address_book WHERE user_id=? AND id IN (${part.map(() => '?').join(',')})`, user.id, ...part);
    }
    return { deleted: ids.length };
  });

  // 고른 연락처를 그룹으로 옮기기(group_id 비우면 그룹 없음)
  router.add('POST', `${P}/move`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const body = await ctx.body();
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).slice(0, 1000);
    const groupId = body.group_id ? (await first(ctx.env, 'SELECT id FROM webmail_address_groups WHERE id=? AND user_id=?', body.group_id, user.id))?.id || null : null;
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      await run(ctx.env, `UPDATE webmail_address_book SET group_id=?, updated_at=? WHERE user_id=? AND id IN (${part.map(() => '?').join(',')})`, groupId, nowIso(), user.id, ...part);
    }
    return { moved: ids.length };
  });

  // 수집된 수신자 → 개인 주소로 저장 / 수집 목록에서 지우기
  router.add('POST', `${P}/collected`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const body = await ctx.body();
    const emails = (Array.isArray(body.emails) ? body.emails : []).map((e) => String(e).toLowerCase()).slice(0, 500);
    if (body.action === 'delete') {
      for (const e of emails) await run(ctx.env, 'DELETE FROM webmail_contacts WHERE user_id=? AND address=?', user.id, e);
      return { deleted: emails.length };
    }
    const rows = await all(ctx.env, 'SELECT name, address FROM webmail_contacts WHERE user_id=?', user.id);
    const pick = rows.filter((r) => emails.includes(String(r.address).toLowerCase())).map((r) => ({ name: r.name, email: r.address, group_id: body.group_id || null }));
    return { added: await upsertContacts(ctx.env, user.id, pick, { source: 'collected' }) };
  });

  router.add('POST', `${P}/groups`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const body = await ctx.body();
    if (body.delete) {
      await run(ctx.env, 'UPDATE webmail_address_book SET group_id=NULL WHERE user_id=? AND group_id=?', user.id, String(body.id || ''));
      await run(ctx.env, 'DELETE FROM webmail_address_groups WHERE user_id=? AND id=?', user.id, String(body.id || ''));
      return { ok: true };
    }
    const name = clean(body.name, 60);
    if (!name) fail(400, '그룹 이름을 입력하세요.', 'addressbook_group_name');
    if (body.id) {
      await run(ctx.env, 'UPDATE webmail_address_groups SET name=? WHERE user_id=? AND id=?', name, user.id, String(body.id));
      return { id: body.id };
    }
    const dup = await first(ctx.env, 'SELECT id FROM webmail_address_groups WHERE user_id=? AND name=?', user.id, name);
    if (dup) return { id: dup.id };
    const id = uuid();
    await run(ctx.env, 'INSERT INTO webmail_address_groups (id,user_id,name,created_at) VALUES (?,?,?,?)', id, user.id, name, nowIso());
    return { id };
  });

  // 가져오기: { format: 'vcf'|'csv', text, group_id?, overwrite? } — 파일 글자 읽기(UTF-8/EUC-KR)는 화면이 한다.
  router.add('POST', `${P}/import`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const body = await ctx.body();
    const text = String(body.text || '');
    if (text.length > 5_000_000) fail(413, '파일이 너무 큽니다(5MB 이하).', 'addressbook_import_too_big');
    const format = body.format || (/BEGIN:VCARD/i.test(text) ? 'vcf' : 'csv');
    let list = format === 'vcf' ? parseVcards(text) : parseCsvContacts(text);
    if (!list.length) fail(400, '가져올 연락처(메일 주소)를 찾지 못했습니다. vCard(.vcf) 또는 CSV 파일인지 확인하세요.', 'addressbook_import_empty');
    if (body.target === 'collected') {
      // 기존 웹메일의 '수집된 수신자'는 수집 목록으로 그대로 옮긴다.
      const now = nowIso(); let added = 0;
      const st = list.filter((c) => EMAIL.test(c.email)).map((c) => { added += 1; return stmt(ctx.env,
        `INSERT INTO webmail_contacts (user_id,address,name,used_count,last_used_at) VALUES (?,?,?,1,?)
         ON CONFLICT(user_id,address) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE webmail_contacts.name END`,
        user.id, c.email.toLowerCase(), clean(c.name, 200), now); });
      for (let i = 0; i < st.length; i += 50) await batch(ctx.env, st.slice(i, i + 50));
      return { found: list.length, added };
    }
    if (body.group_id) list = list.map((c) => ({ ...c, group_id: body.group_id }));
    const added = await upsertContacts(ctx.env, user.id, list, { source: body.source || 'import', overwrite: !!body.overwrite });
    return { found: list.length, added };
  });

  router.add('GET', `${P}/export`, async (ctx) => {
    const { user } = await requireMember(ctx);
    let rows = await listContacts(ctx.env, user.id);
    if (ctx.query.group) rows = rows.filter((r) => r.group_id === ctx.query.group);
    if (ctx.query.ids) { const ids = new Set(String(ctx.query.ids).split(',')); rows = rows.filter((r) => ids.has(r.id)); }
    const csv = ctx.query.format === 'csv';
    const stamp = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
    return new Response(csv ? buildCsv(rows) : buildVcards(rows), {
      headers: {
        'Content-Type': csv ? 'text/csv; charset=utf-8' : 'text/vcard; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`주소록_${stamp}.${csv ? 'csv' : 'vcf'}`)}`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
