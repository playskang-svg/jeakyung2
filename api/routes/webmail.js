// E-mail(웹메일): 회사 메일(mail.jeakyung.com, IWINV Dovecot/Postfix)을 그룹웨어 화면 안에서 쓴다.
//  - 브라우저는 메일 서버에 직접 붙지 않는다. Worker 가 요청마다 IMAP(993)/SMTP(465)로 붙었다가 끊는다.
//  - 메일 비밀번호는 암호화해 webmail_accounts.secret 에만 둔다(webmailCrypto.js). 그룹웨어 로그인 비밀번호와 같으면
//    로그인할 때 자동 연결(linkOnSignin), 다르면 화면에서 한 번 연결(/webmail/link).
//  - 새 메일 알림: 화면이 1분마다 /webmail/check 를 부르면 받은메일함의 새 메일을 상단 알림(groupware_notifications)
//    으로 쌓고 실시간으로 밀어 준다(미니팝업). 같은 메일을 두 번 알리지 않도록 last_uid 를 조건부로 올린다.
import { fail, json } from '../lib/http.js';
import { all, first, run, stmt, batch, uuid, nowIso } from '../lib/db.js';
import { requireMember, audit } from '../lib/auth.js';
import { notify } from '../do/hub-client.js';
import { alimtalkNotify } from '../lib/alimtalk.js';
import { ImapClient, ImapError, literal, litBytes, litText } from '../lib/imap.js';
import { parseMessage, parseHeaders, parseAddressList, parseBodystructure, decodeTransfer, decodeBytes, decodeWords, buildMessage } from '../lib/mime.js';
import { sendMail } from '../lib/smtp.js';
import { sealPassword, openPassword } from '../lib/webmailCrypto.js';

const DOMAIN = 'jeakyung.com';
const PAGE_SIZE = 30;
const MAX_ATTACH_BYTES = 25 * 1024 * 1024;
const MAX_RECIPIENTS = 100;
const CHECK_MIN_GAP_MS = 20_000;
const host = (env) => env.WEBMAIL_HOST || `mail.${DOMAIN}`;
// 직원 메일 계정 등록·변경은 이 사람만 한다(대표 지시 2026-12-07).
const MAIL_MANAGER = 'sk@jeakyung.com';
const isMailManager = (env, user) => String(user?.email || '').toLowerCase() === String(env.WEBMAIL_MANAGER || MAIL_MANAGER).toLowerCase();
async function requireMailManager(ctx) {
  const { user } = await requireMember(ctx);
  if (!isMailManager(ctx.env, user)) fail(403, '메일 계정은 지정된 관리자만 바꿀 수 있습니다.', 'forbidden');
  return { user };
}
const isCompanyMail = (email) => String(email || '').toLowerCase().endsWith(`@${DOMAIN}`);

const ROLES = [
  ['inbox', '받은메일함', (f) => f.path.toUpperCase() === 'INBOX'],
  ['sent', '보낸메일함', (f) => f.flags.includes('\\Sent') || /^sent/i.test(f.path)],
  ['drafts', '임시보관함', (f) => f.flags.includes('\\Drafts') || /^drafts?$/i.test(f.path)],
  ['junk', '스팸메일함', (f) => f.flags.includes('\\Junk') || /^(junk|spam)$/i.test(f.path)],
  ['trash', '휴지통', (f) => f.flags.includes('\\Trash') || /^(trash|deleted)/i.test(f.path)],
  ['archive', '보관함', (f) => f.flags.includes('\\Archive') || /^archive$/i.test(f.path)],
];

// ---- 공통 ----
function mailError(e) {
  if (e?.status && e?.code && !(e instanceof ImapError)) throw e;
  if (e instanceof ImapError) fail(e.status || 502, e.message, e.code);
  if (e?.code === 'mail_timeout') fail(504, '메일 서버 응답이 늦습니다. 잠시 후 다시 시도해 주세요.', 'mail_timeout');
  if (e?.code === 'mail_auth_failed') fail(409, e.message, 'webmail_relink');
  if (e?.status && e?.code) fail(e.status, e.message, e.code);
  console.error('webmail', e?.stack || e);
  fail(502, '메일 서버와 연결하지 못했습니다.', 'mail_server_error');
}

async function account(ctx) {
  const { user } = await requireMember(ctx);
  const row = await first(ctx.env, 'SELECT * FROM webmail_accounts WHERE user_id=?', user.id);
  if (!row) fail(409, '아직 메일 계정이 등록되지 않았습니다. 관리자에게 문의하세요.', 'webmail_not_linked');
  if (row.status === 'relink') fail(409, '등록된 메일 비밀번호가 맞지 않습니다. 관리자에게 문의하세요.', 'webmail_relink');
  return { user, row };
}

async function withImap(env, row, fn) {
  let client;
  try {
    const password = await openPassword(env, row.user_id, row.secret).catch(() => null);
    if (password == null) {
      await run(env, "UPDATE webmail_accounts SET status='relink', updated_at=? WHERE user_id=?", nowIso(), row.user_id);
      fail(409, '등록된 메일 정보를 다시 확인해야 합니다. 관리자에게 문의하세요.', 'webmail_relink');
    }
    client = await ImapClient.connect(host(env));
    try { await client.login(row.email, password); }
    catch (e) {
      if (e?.code === 'mail_auth_failed') {
        await run(env, "UPDATE webmail_accounts SET status='relink', updated_at=? WHERE user_id=?", nowIso(), row.user_id);
        fail(409, '등록된 메일 비밀번호가 맞지 않습니다. 관리자에게 문의하세요.', 'webmail_relink');
      }
      throw e;
    }
    return await fn(client, password);
  } catch (e) { return mailError(e); }
  finally { if (client) await client.logout(); }
}

async function folderMap(client) {
  const folders = await client.list();
  const roles = {};
  for (const [role, , test] of ROLES) {
    const hit = folders.find(test);
    if (hit) roles[role] = hit.path;
  }
  return { folders, roles };
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function internalDate(s) {
  const m = /^\s*(\d{1,2})-(\w{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  const utc = Date.UTC(+m[3], MONTHS[m[2].toLowerCase()], +m[1], +m[4], +m[5], +m[6]);
  const off = (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) * 60_000;
  return new Date(utc - off).toISOString();
}
const envAddr = (list) => (Array.isArray(list) ? list : []).map((a) => ({ name: decodeWords(litText(a?.[0]) || ''), address: `${litText(a?.[2])}@${litText(a?.[3])}` })).filter((a) => a.address !== '@');
const flagSet = (v) => new Set((Array.isArray(v) ? v : []).map((f) => String(f)));
const uidList = (uids) => {
  const list = (Array.isArray(uids) ? uids : [uids]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!list.length) fail(400, '메일을 고르세요.', 'webmail_no_selection');
  if (list.length > 500) fail(400, '한 번에 500통까지 처리할 수 있습니다.', 'webmail_too_many');
  return list.join(',');
};
const cleanAddr = (list) => {
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const address = String(a?.address ?? a ?? '').trim();
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address)) fail(400, `메일 주소가 올바르지 않습니다: ${address || '(빈 값)'}`, 'webmail_bad_address');
    if (!out.some((o) => o.address.toLowerCase() === address.toLowerCase())) out.push({ name: String(a?.name ?? '').trim().slice(0, 80), address });
  }
  return out;
};

function summaryRow(r) {
  const env = r.ENVELOPE || [];
  const flags = flagSet(r.FLAGS);
  const hk = Object.keys(r).find((k) => k.startsWith('BODY['));
  const head = hk ? litText(r[hk]) : '';
  let preview = litText(r.PREVIEW) || '';
  if (preview.includes('\uFFFD')) preview = '';
  return {
    uid: r.UID,
    subject: decodeWords(litText(env[1])) || '(제목 없음)',
    from: envAddr(env[2])[0] || null,
    to: envAddr(env[5]),
    date: internalDate(litText(r.INTERNALDATE)) || null,
    size: Number(r['RFC822.SIZE'] || 0),
    seen: flags.has('\\Seen'), flagged: flags.has('\\Flagged'), answered: flags.has('\\Answered'),
    forwarded: flags.has('$Forwarded'), draft: flags.has('\\Draft'),
    attachment: /multipart\/mixed/i.test(head),
    priority: /x-priority:\s*[12]/i.test(head),
    preview: preview.replace(/\s+/g, ' ').trim().slice(0, 140),
  };
}

// 받은 html 을 화면에 안전하게(스크립트·이벤트·폼 제거). 화면에서도 스크립트 없는 sandbox iframe 으로 그린다.
function cleanHtml(html, cidMap) {
  let out = String(html || '')
    .replace(/<(script|iframe|object|embed|form|frameset|frame|applet|noscript)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|iframe|object|embed|form|input|button|textarea|select|base|link|meta|frame|frameset|applet)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src|action|background)\s*=\s*(["']?)\s*(javascript|vbscript|data:text\/html)[^"'>\s]*\2/gi, '$1="#"');
  out = out.replace(/(["'(])cid:([^"')\s]+)/gi, (all_, q, cid) => (cidMap[cid] ? `${q}${cidMap[cid]}` : all_));
  const remote = /<img\b[^>]*\ssrc\s*=\s*["']?https?:/i.test(out) || /url\(\s*["']?https?:/i.test(out);
  return { html: out, remote };
}
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const textToHtml = (t) => `<div style="white-space:pre-wrap;font-family:inherit">${escapeHtml(t).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</div>`;

// 바이트 ↔ 1바이트 글자(latin1) 그대로 옮기기(TextDecoder('latin1') 은 windows-1252 라 0x80~0x9F 가 바뀐다)
const bin = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return s; };
const toB64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

// ---- 연결 ----
async function verifyAndStore(env, userId, email, password) {
  const client = await ImapClient.connect(host(env));
  let status;
  try {
    await client.login(email, password);
    status = await client.status('INBOX', 'UIDNEXT UIDVALIDITY UNSEEN');
  } finally { await client.logout(); }
  const now = nowIso();
  const secret = await sealPassword(env, userId, password);
  await run(env,
    `INSERT INTO webmail_accounts (user_id,email,secret,status,last_uid,uid_validity,unseen,checked_at,created_at,updated_at)
     VALUES (?,?,?,'ok',?,?,?,?,?,?)
     ON CONFLICT(user_id) DO UPDATE SET email=excluded.email, secret=excluded.secret, status='ok',
       last_uid=CASE WHEN webmail_accounts.uid_validity=excluded.uid_validity THEN webmail_accounts.last_uid ELSE excluded.last_uid END,
       uid_validity=excluded.uid_validity, unseen=excluded.unseen, checked_at=excluded.checked_at, updated_at=excluded.updated_at`,
    userId, email, secret, Math.max(0, (status.uidnext || 1) - 1), status.uidvalidity || 0, status.unseen || 0, now, now, now);
  return status;
}

// 투트랙(2026-12-07 대표 지시): 그룹웨어 로그인 계정과 메일 계정은 따로다.
//  - 메일 주소·비밀번호는 관리자가 iwinv 에서 정한 초기값으로 직원마다 한 번 등록하고 고정한다(직원은 보거나 바꿀 수 없다).
//  - 그룹웨어 비밀번호를 바꿔도 메일은 그대로 열린다. 로그인 비밀번호를 메일에 쓰지 않는다.

// ---- 새 메일 확인 + 알림 ----
async function checkNew(ctx, row, { force = false } = {}) {
  const { env } = ctx;
  if (!force && row.checked_at && Date.now() - Date.parse(row.checked_at) < CHECK_MIN_GAP_MS) return { unseen: row.unseen, fresh: 0 };
  return withImap(env, row, async (client) => {
    const st = await client.status('INBOX', 'UIDNEXT UIDVALIDITY UNSEEN');
    const top = Math.max(0, (st.uidnext || 1) - 1);
    const now = nowIso();
    if (row.uid_validity !== st.uidvalidity || row.last_uid === 0 || top <= row.last_uid) {
      await run(env, 'UPDATE webmail_accounts SET last_uid=?, uid_validity=?, unseen=?, checked_at=? WHERE user_id=?',
        row.uid_validity !== st.uidvalidity || row.last_uid === 0 ? top : row.last_uid, st.uidvalidity || 0, st.unseen || 0, now, row.user_id);
      return { unseen: st.unseen || 0, fresh: 0 };
    }
    // 다른 탭·기기가 먼저 처리했으면 알리지 않는다.
    const claimed = await run(env, 'UPDATE webmail_accounts SET last_uid=?, unseen=?, checked_at=? WHERE user_id=? AND last_uid=?',
      top, st.unseen || 0, now, row.user_id, row.last_uid);
    if (!claimed?.meta?.changes) return { unseen: st.unseen || 0, fresh: 0 };
    if (!row.notify) return { unseen: st.unseen || 0, fresh: 0 };
    await client.select('INBOX', true);
    const rows = (await client.fetch(`${row.last_uid + 1}:${top}`, 'UID FLAGS ENVELOPE'))
      .filter((r) => r.UID > row.last_uid && !flagSet(r.FLAGS).has('\\Seen'))
      .sort((a, b) => b.UID - a.UID);
    const notes = rows.slice(0, 5).map((r) => {
      const s = summaryRow(r);
      const who = s.from?.name || s.from?.address || '알 수 없음';
      return {
        id: uuid(), user_id: row.user_id, notification_type: 'webmail', title: `새 메일 · ${who}`,
        message: [...s.subject].slice(0, 80).join(''), route: `/webmail?folder=INBOX&uid=${s.uid}`,
        related_entity_type: 'webmail', related_entity_id: `INBOX:${s.uid}`, read_at: null, created_at: now,
      };
    });
    if (rows.length > 5) {
      notes.push({
        id: uuid(), user_id: row.user_id, notification_type: 'webmail', title: `새 메일 ${rows.length - 5}통 더`,
        message: '받은메일함에서 확인하세요.', route: '/webmail?folder=INBOX', related_entity_type: 'webmail',
        related_entity_id: 'INBOX:more', read_at: null, created_at: now,
      });
    }
    if (notes.length) {
      await batch(env, notes.map((n) => stmt(env,
        'INSERT INTO groupware_notifications (id,user_id,notification_type,title,message,route,related_entity_type,related_entity_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        n.id, n.user_id, n.notification_type, n.title, n.message, n.route, n.related_entity_type, n.related_entity_id, n.created_at)));
      ctx.execCtx?.waitUntil(Promise.all(notes.map((n) => notify(env, n.user_id, n))));
      // 휴대폰 알림톡: 몇 통 왔는지와 맨 위 메일 제목·보낸 사람만. 10분에 한 번.
      const top1 = summaryRow(rows[0]);
      const talk = alimtalkNotify(env, {
        userIds: [row.user_id], kind: 'E-mail', guide: rows.length > 1 ? `새 메일 ${rows.length}통이 도착했습니다.` : '새 메일이 도착했습니다.',
        title: top1.subject, sender: top1.from?.name || top1.from?.address || '알 수 없음',
        path: rows.length > 1 ? 'webmail?folder=INBOX' : `webmail?folder=INBOX&uid=${top1.uid}`,
        channel: 'webmail', ref: 'inbox', throttleMin: 10,
      });
      if (ctx.execCtx?.waitUntil) ctx.execCtx.waitUntil(talk); else await talk;
    }
    return { unseen: st.unseen || 0, fresh: rows.length };
  });
}

// 그룹웨어를 열어 두지 않아도 새 메일을 알 수 있게 5분마다(cron) 알림이 켜진 계정을 확인한다.
export async function pollWebmailAll(env, execCtx) {
  const rows = await all(env, `SELECT w.* FROM webmail_accounts w JOIN profiles p ON p.id=w.user_id
    WHERE w.status='ok' AND w.notify=1 AND p.membership_status='approved' AND p.employment_status<>'resigned'`);
  const ctx = { env, execCtx };
  for (const row of rows) {
    try { await checkNew(ctx, row); } catch (e) { console.error('webmail poll', row.user_id, e?.message || e); }
  }
}

// ---- 라우트 ----
export function register(router) {
  const P = '/api/gw/webmail';

  router.add('GET', `${P}/status`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const row = await first(ctx.env, 'SELECT email,status,signature,notify,unseen FROM webmail_accounts WHERE user_id=?', user.id);
    return {
      linked: !!row && row.status === 'ok', relink: row?.status === 'relink', email: row?.email || '',
      can_manage: isMailManager(ctx.env, user), signature: row?.signature || '', notify: row ? !!row.notify : true, unseen: row?.unseen || 0,
    };
  });

  // ---- 관리자: 직원별 메일 계정 등록(고정) ----
  router.add('GET', `${P}/admin/accounts`, async (ctx) => {
    await requireMailManager(ctx);
    return all(ctx.env,
      `SELECT p.id AS user_id, COALESCE(NULLIF(p.name,''), u.email) AS name, u.email AS login_email, d.name AS department,
              w.email AS mail_email, w.status, w.updated_at, w.checked_at
         FROM profiles p JOIN users u ON u.id=p.id LEFT JOIN departments d ON d.id=p.department_id
         LEFT JOIN webmail_accounts w ON w.user_id=p.id
        WHERE p.membership_status='approved'
        ORDER BY (w.user_id IS NULL), p.name`);
  });

  router.add('POST', `${P}/admin/link`, async (ctx) => {
    const { user: admin } = await requireMailManager(ctx);
    const body = await ctx.body();
    const target = await first(ctx.env, "SELECT p.id FROM profiles p WHERE p.id=? AND p.membership_status='approved'", String(body.user_id || ''));
    if (!target) fail(404, '승인된 직원을 찾을 수 없습니다.', 'webmail_user_not_found');
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password ?? '');
    if (!isCompanyMail(email)) fail(400, `회사 메일(@${DOMAIN}) 주소만 등록할 수 있습니다.`, 'webmail_domain');
    if (!password || password.length > 200) fail(400, '메일 비밀번호를 입력하세요.', 'webmail_password_required');
    try { await verifyAndStore(ctx.env, target.id, email, password); } catch (e) { mailError(e); }
    await audit(ctx.env, admin.id, 'webmail.linked', 'profile', target.id, null, { email });
    return { linked: true, email };
  });

  router.add('POST', `${P}/admin/unlink`, async (ctx) => {
    const { user: admin } = await requireMailManager(ctx);
    const body = await ctx.body();
    const userId = String(body.user_id || '');
    await run(ctx.env, 'DELETE FROM webmail_accounts WHERE user_id=?', userId);
    await audit(ctx.env, admin.id, 'webmail.unlinked', 'profile', userId);
    return { linked: false };
  });

  router.add('POST', `${P}/settings`, async (ctx) => {
    const { user, row } = await account(ctx);
    const body = await ctx.body();
    const signature = body.signature === undefined ? row.signature : String(body.signature || '').slice(0, 20000);
    const notifyOn = body.notify === undefined ? row.notify : (body.notify ? 1 : 0);
    await run(ctx.env, 'UPDATE webmail_accounts SET signature=?, notify=?, updated_at=? WHERE user_id=?', cleanHtml(signature, {}).html, notifyOn, nowIso(), user.id);
    return { ok: true };
  });

  router.add('POST', `${P}/check`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const row = await first(ctx.env, 'SELECT * FROM webmail_accounts WHERE user_id=?', user.id);
    if (!row || row.status !== 'ok') return { linked: false, unseen: 0, fresh: 0 };
    const body = await ctx.body();
    try { return { linked: true, ...(await checkNew(ctx, row, { force: !!body.force })) }; }
    catch (e) { if (e?.code === 'webmail_relink') return { linked: false, relink: true, unseen: 0, fresh: 0 }; throw e; }
  });

  router.add('GET', `${P}/folders`, async (ctx) => {
    const { row } = await account(ctx);
    return withImap(ctx.env, row, async (client) => {
      const { folders, roles } = await folderMap(client);
      const roleOf = Object.fromEntries(Object.entries(roles).map(([k, v]) => [v, k]));
      const out = [];
      for (const f of folders) {
        if (f.flags.some((x) => /\\Noselect|\\NonExistent/i.test(x))) continue;
        const st = await client.status(f.path, 'MESSAGES UNSEEN').catch(() => ({}));
        const role = roleOf[f.path] || null;
        out.push({ path: f.path, role, name: role ? ROLES.find((r) => r[0] === role)[1] : f.path.split(f.delimiter || '.').pop(), total: st.messages || 0, unseen: st.unseen || 0, delimiter: f.delimiter });
      }
      const order = (f) => (f.role ? ROLES.findIndex((r) => r[0] === f.role) : 50);
      out.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, 'ko'));
      const quota = await client.quota().catch(() => null);
      const inbox = out.find((f) => f.role === 'inbox');
      if (inbox) await run(ctx.env, 'UPDATE webmail_accounts SET unseen=? WHERE user_id=?', inbox.unseen, row.user_id);
      return { folders: out, roles, quota };
    });
  });

  router.add('POST', `${P}/folders`, async (ctx) => {
    const { row } = await account(ctx);
    const body = await ctx.body();
    const name = String(body.name || '').trim();
    if (!name || name.length > 60 || /[./\\*%"]/.test(name)) fail(400, '폴더 이름을 확인하세요(마침표·슬래시 등 제외, 60자 이내).', 'webmail_bad_folder');
    return withImap(ctx.env, row, async (client) => {
      const { encodeMailboxName, quote } = await import('../lib/imap.js');
      if (body.delete) {
        const { roles } = await folderMap(client);
        if (Object.values(roles).includes(name)) fail(400, '기본 메일함은 지울 수 없습니다.', 'webmail_folder_locked');
        await client.ok('DELETE ', quote(encodeMailboxName(name)));
      } else {
        await client.ok('CREATE ', quote(encodeMailboxName(name)));
        await client.command('SUBSCRIBE ', quote(encodeMailboxName(name)));
      }
      return { ok: true };
    });
  });

  router.add('GET', `${P}/list`, async (ctx) => {
    const { row } = await account(ctx);
    const folder = String(ctx.query.folder || 'INBOX');
    const page = Math.max(1, Number(ctx.query.page) || 1);
    const size = Math.min(100, Math.max(10, Number(ctx.query.size) || PAGE_SIZE));
    const filter = String(ctx.query.filter || 'all');
    const q = String(ctx.query.q || '').trim().slice(0, 100);
    const scope = String(ctx.query.scope || 'basic');
    return withImap(ctx.env, row, async (client) => {
      const info = await client.select(folder, true);
      const FILTER_CRIT = { unseen: 'UNSEEN', flagged: 'FLAGGED', attach: 'HEADER Content-Type "multipart/mixed"', priority: 'HEADER X-Priority "1"' };
      const qPart = !q ? [] : scope === 'body'
        ? [' OR OR OR SUBJECT ', literal(q), ' FROM ', literal(q), ' TO ', literal(q), ' BODY ', literal(q)]
        : [' OR OR SUBJECT ', literal(q), ' FROM ', literal(q), ' TO ', literal(q)];
      const criteria = [FILTER_CRIT[filter] || 'ALL', ...qPart];
      const uids = info.exists ? await client.sortUids(criteria) : [];
      // 보기 칩(전체·안 읽음·중요·첨부·긴급) 옆에 붙일 개수. 검색어가 있으면 그 안에서 센다.
      const counts = { all: 0, unseen: 0, flagged: 0, attach: 0, priority: 0 };
      if (info.exists) {
        for (const key of Object.keys(counts)) {
          if (key === filter || (key === 'all' && !FILTER_CRIT[filter])) { counts[key] = uids.length; continue; }
          try {
            const res = await client.ok('UID SEARCH CHARSET UTF-8 ', FILTER_CRIT[key] || 'ALL', ...qPart);
            const hit = res.untagged.find((t) => String(t[0]).toUpperCase() === 'SEARCH');
            counts[key] = hit ? hit.slice(1).filter((n) => Number(n) > 0).length : 0;
          } catch { counts[key] = null; }
        }
      }
      const total = uids.length;
      const pageUids = uids.slice((page - 1) * size, page * size);
      let rows = [];
      if (pageUids.length) {
        const items = 'UID FLAGS INTERNALDATE RFC822.SIZE ENVELOPE BODY.PEEK[HEADER.FIELDS (CONTENT-TYPE X-PRIORITY)]';
        let fetched;
        try { fetched = await client.fetch(pageUids.join(','), `${items}${client.capabilities.has('PREVIEW') ? ' PREVIEW' : ''}`); }
        catch { fetched = await client.fetch(pageUids.join(','), items); }
        const byUid = new Map(fetched.map((r) => [r.UID, summaryRow(r)]));
        rows = pageUids.map((u) => byUid.get(u)).filter(Boolean);
      }
      return { folder, page, size, total, pages: Math.max(1, Math.ceil(total / size)), rows, counts };
    });
  });

const safeIsoDate = (s) => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

const MESSAGE_HEADER_FIELDS = 'SUBJECT FROM TO CC REPLY-TO DATE MESSAGE-ID IN-REPLY-TO REFERENCES X-PRIORITY IMPORTANCE';
const VALID_PART_ID = /^\d+(?:\.\d+)*$/;

async function fetchMessageFast(client, uid) {
  const [meta] = await client.fetch(
    String(uid),
    `UID FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (${MESSAGE_HEADER_FIELDS})]`,
  );
  if (!meta) fail(404, '메일을 찾을 수 없습니다. 다른 곳에서 옮기거나 지웠을 수 있습니다.', 'webmail_not_found');
  const flags = flagSet(meta.FLAGS);
  if (!flags.has('\\Seen') && !flags.has('\\Draft')) await client.store(String(uid), '+', '\\Seen').catch(() => {});

  const size = Number(meta['RFC822.SIZE'] || 0);
  const hk = Object.keys(meta).find((k) => k.startsWith('BODY['));
  const headers = hk ? parseHeaders(bin(litBytes(meta[hk]))) : {};
  const h1 = (name) => (headers[name] ? headers[name][0] : '');

  const parsed = Array.isArray(meta.BODYSTRUCTURE) ? parseBodystructure(meta.BODYSTRUCTURE) : null;
  if (!parsed || (!parsed.textParts.length && !parsed.attachments.length)) {
    // BODYSTRUCTURE 를 못 받았을 때만 전체 원문 폴백 (3MB 이하만)
    if (size > 3 * 1024 * 1024) {
      fail(413, '메일 용량이 커서 본문을 불러오지 못했습니다. 원문(.eml)으로 내려받아 확인해 주세요.', 'webmail_too_large');
    }
    const [full] = await client.fetch(String(uid), 'UID BODY.PEEK[]');
    if (!full) fail(404, '메일을 찾을 수 없습니다. 다른 곳에서 옮기거나 지웠을 수 있습니다.', 'webmail_not_found');
    const m = parseMessage(litBytes(full['BODY[]']), { skipAttachmentBytes: true });
    const cidMap = {};
    let inlineBytes = 0;
    for (const a of m.attachments) {
      if (a.cid && a.type.startsWith('image/') && a.bytes?.length && inlineBytes + a.bytes.length < 3 * 1024 * 1024) {
        cidMap[a.cid] = `data:${a.type};base64,${toB64(a.bytes)}`;
        inlineBytes += a.bytes.length;
      }
    }
    const shown = cleanHtml(m.html || textToHtml(m.text || ''), cidMap);
    const usedCid = new Set(Object.keys(cidMap).filter((cid) => (m.html || '').includes(cid)));
    return {
      uid, subject: m.subject || '(제목 없음)', from: m.from, to: m.to, cc: m.cc, reply_to: m.replyTo,
      date: internalDate(litText(meta.INTERNALDATE)) || safeIsoDate(m.date),
      message_id: m.messageId, references: m.references, in_reply_to: m.inReplyTo, priority: m.priority,
      seen: true, flagged: flags.has('\\Flagged'), answered: flags.has('\\Answered'), draft: flags.has('\\Draft'),
      size, html: shown.html, remote_images: shown.remote, text: m.text,
      attachments: m.attachments.filter((a) => !(a.cid && usedCid.has(a.cid))).map((a) => ({ id: a.id, name: a.name, type: a.type, size: a.size })),
    };
  }

  // 본문(HTML/텍스트) + 작은 인라인(cid:) 이미지만 선택적으로 가져온다. 일반 대용량 첨부는 내려받지 않는다.
  const htmlParts = parsed.textParts.filter((p) => p.type === 'text/html');
  const plainParts = parsed.textParts.filter((p) => p.type === 'text/plain');
  const wantParts = [];
  let textBudget = 0;
  for (const p of htmlParts) {
    if (textBudget + p.size > 4 * 1024 * 1024 && wantParts.length) continue;
    wantParts.push(p); textBudget += p.size;
  }
  for (const p of plainParts) {
    if (htmlParts.length && p.size > 512 * 1024) continue;
    if (textBudget + p.size > 4 * 1024 * 1024 && wantParts.length) continue;
    wantParts.push(p); textBudget += p.size;
  }
  const wantInline = [];
  let inlineBudget = 0;
  for (const a of parsed.attachments) {
    if (a.inline && a.cid && a.encodedSize > 0 && a.encodedSize <= 1_500_000 && inlineBudget + a.encodedSize <= 3 * 1024 * 1024) {
      wantInline.push(a);
      inlineBudget += a.encodedSize;
    }
  }

  const fetchIds = [...new Set([...wantParts.map((p) => p.id), ...wantInline.map((a) => a.id)])].filter((id) => VALID_PART_ID.test(id));
  const bodyRow = fetchIds.length
    ? (await client.fetch(String(uid), fetchIds.map((id) => `BODY.PEEK[${id}]`).join(' ')))[0] || {}
    : {};

  let html = '';
  let text = '';
  for (const p of wantParts) {
    const rawBytes = litBytes(bodyRow[`BODY[${p.id}]`]);
    if (!rawBytes.length) continue;
    const str = decodeBytes(decodeTransfer(rawBytes, p.encoding), p.charset);
    if (p.type === 'text/html') html += (html ? '<hr>' : '') + str;
    else text += (text ? '\n\n' : '') + str;
  }

  const cidMap = {};
  for (const a of wantInline) {
    const rawBytes = litBytes(bodyRow[`BODY[${a.id}]`]);
    if (!rawBytes.length) continue;
    if (a.encoding === 'base64') {
      // 이미 base64 인코딩된 본문은 디코딩·재인코딩 없이 공백만 제거해 CPU 를 아낀다.
      const b64 = bin(rawBytes).replace(/[^A-Za-z0-9+/=]/g, '');
      if (b64) cidMap[a.cid] = `data:${a.type};base64,${b64}`;
    } else {
      cidMap[a.cid] = `data:${a.type};base64,${toB64(decodeTransfer(rawBytes, a.encoding))}`;
    }
  }

  const shown = cleanHtml(html || textToHtml(text || ''), cidMap);
  const usedCid = new Set(Object.keys(cidMap).filter((cid) => (html || '').includes(cid)));
  return {
    uid,
    subject: decodeWords(h1('subject')) || '(제목 없음)',
    from: parseAddressList(h1('from'))[0] || null,
    to: parseAddressList((headers.to || []).join(', ')),
    cc: parseAddressList((headers.cc || []).join(', ')),
    reply_to: parseAddressList(h1('reply-to')),
    date: internalDate(litText(meta.INTERNALDATE)) || safeIsoDate(h1('date')),
    message_id: h1('message-id'),
    references: h1('references'),
    in_reply_to: h1('in-reply-to'),
    priority: /^[12]/.test(h1('x-priority')) || /high|urgent/i.test(h1('importance')),
    seen: true,
    flagged: flags.has('\\Flagged'),
    answered: flags.has('\\Answered'),
    draft: flags.has('\\Draft'),
    size,
    html: shown.html,
    remote_images: shown.remote,
    text,
    attachments: parsed.attachments
      .filter((a) => !(a.cid && usedCid.has(a.cid)))
      .map((a) => ({ id: a.id, name: a.name, type: a.type, size: a.size })),
  };
}

  router.add('GET', `${P}/message`, async (ctx) => {
    const { user, row } = await account(ctx);
    const folder = String(ctx.query.folder || 'INBOX');
    const uid = Number(ctx.query.uid);
    if (!uid) fail(400, '메일 번호가 없습니다.', 'webmail_bad_uid');
    const out = await withImap(ctx.env, row, async (client) => {
      await client.select(folder);
      const data = await fetchMessageFast(client, uid);
      return { ...data, folder };
    });
    if (folder.toUpperCase() === 'INBOX') {
      const readAt = nowIso();
      await run(ctx.env, "UPDATE groupware_notifications SET read_at=COALESCE(read_at,?) WHERE user_id=? AND related_entity_type='webmail' AND related_entity_id=?", readAt, user.id, `INBOX:${uid}`);
    }
    return out;
  });

  router.add('GET', `${P}/part`, async (ctx) => {
    const { row } = await account(ctx);
    const folder = String(ctx.query.folder || 'INBOX');
    const uid = Number(ctx.query.uid);
    const partId = String(ctx.query.part || '');
    const part = await withImap(ctx.env, row, async (client) => {
      await client.select(folder, true);
      if (VALID_PART_ID.test(partId)) {
        const [meta] = await client.fetch(String(uid), 'UID BODYSTRUCTURE');
        if (!meta) fail(404, '메일을 찾을 수 없습니다.', 'webmail_not_found');
        const info = Array.isArray(meta.BODYSTRUCTURE)
          ? parseBodystructure(meta.BODYSTRUCTURE).attachments.find((x) => x.id === partId)
          : null;
        if (info) {
          const [pRow] = await client.fetch(String(uid), `BODY.PEEK[${partId}]`);
          const rawBytes = litBytes(pRow?.[`BODY[${partId}]`]);
          return { name: info.name, type: info.type, bytes: decodeTransfer(rawBytes, info.encoding) };
        }
      }
      const [r] = await client.fetch(String(uid), 'UID BODY.PEEK[]');
      if (!r) fail(404, '메일을 찾을 수 없습니다.', 'webmail_not_found');
      const a = parseMessage(litBytes(r['BODY[]'])).attachments.find((x) => x.id === partId);
      if (!a) fail(404, '첨부파일을 찾을 수 없습니다.', 'webmail_part_not_found');
      return a;
    });
    const inline = ctx.query.inline === '1' && /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)$/i.test(part.type);
    return new Response(part.bytes, {
      headers: {
        'Content-Type': part.type || 'application/octet-stream',
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(part.name)}`,
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      },
    });
  });

  // 원문(.eml) 내려받기
  router.add('GET', `${P}/raw`, async (ctx) => {
    const { row } = await account(ctx);
    const folder = String(ctx.query.folder || 'INBOX');
    const uid = Number(ctx.query.uid);
    const bytes = await withImap(ctx.env, row, async (client) => {
      await client.select(folder, true);
      const [r] = await client.fetch(String(uid), 'UID BODY.PEEK[]');
      if (!r) fail(404, '메일을 찾을 수 없습니다.', 'webmail_not_found');
      return litBytes(r['BODY[]']);
    });
    return new Response(bytes, { headers: { 'Content-Type': 'message/rfc822', 'Content-Disposition': `attachment; filename="mail-${uid}.eml"`, 'Cache-Control': 'private, no-store' } });
  });

  router.add('POST', `${P}/flags`, async (ctx) => {
    const { row } = await account(ctx);
    const body = await ctx.body();
    const folder = String(body.folder || 'INBOX');
    const flag = { seen: '\\Seen', flagged: '\\Flagged' }[body.flag];
    if (!flag) fail(400, '바꿀 표시를 고르세요.', 'webmail_bad_flag');
    return withImap(ctx.env, row, async (client) => {
      await client.select(folder);
      await client.store(body.all ? '1:*' : uidList(body.uids), body.value ? '+' : '-', flag);
      return { ok: true };
    });
  });

  router.add('POST', `${P}/move`, async (ctx) => {
    const { row } = await account(ctx);
    const body = await ctx.body();
    const folder = String(body.folder || 'INBOX');
    const set = uidList(body.uids);
    return withImap(ctx.env, row, async (client) => {
      const { roles } = await folderMap(client);
      let target = body.to ? (roles[body.to] || String(body.to)) : null;
      if (body.to === 'archive' && !roles.archive) {
        // 보관함이 아직 없으면 만든다.
        const { quote, encodeMailboxName } = await import('../lib/imap.js');
        await client.command('CREATE ', quote(encodeMailboxName('Archive')));
        await client.command('SUBSCRIBE ', quote(encodeMailboxName('Archive')));
        target = 'Archive';
      }
      await client.select(folder);
      if (body.delete) {
        // 휴지통·스팸함에서 지우면 영구 삭제, 그 밖에서는 휴지통으로
        if (!roles.trash || folder === roles.trash || folder === roles.junk) {
          await client.store(set, '+', '\\Deleted');
          await client.ok(`UID EXPUNGE ${set}`);
          return { ok: true, permanent: true };
        }
        await client.move(set, roles.trash);
        return { ok: true, permanent: false };
      }
      if (!target || target === folder) fail(400, '옮길 메일함을 고르세요.', 'webmail_bad_target');
      await client.move(set, target);
      return { ok: true };
    });
  });

  router.add('POST', `${P}/empty`, async (ctx) => {
    const { row } = await account(ctx);
    const body = await ctx.body();
    return withImap(ctx.env, row, async (client) => {
      const { roles } = await folderMap(client);
      const folder = roles[body.role];
      if (!folder || !['trash', 'junk'].includes(body.role)) fail(400, '휴지통·스팸메일함만 비울 수 있습니다.', 'webmail_bad_empty');
      const info = await client.select(folder);
      if (info.exists) { await client.store('1:*', '+', '\\Deleted'); await client.ok('EXPUNGE'); }
      return { ok: true };
    });
  });

  router.add('GET', `${P}/contacts`, async (ctx) => {
    const { user } = await requireMember(ctx);
    const q = String(ctx.query.q || '').trim();
    const like = `%${q.replace(/[%_]/g, '')}%`;
    const people = await all(ctx.env,
      `SELECT COALESCE(NULLIF(p.name,''), p.email) AS name, COALESCE(u.email, p.email) AS address, d.name AS department
         FROM profiles p JOIN users u ON u.id=p.id LEFT JOIN departments d ON d.id=p.department_id
        WHERE p.membership_status='approved' AND (?='' OR p.name LIKE ? OR u.email LIKE ? OR d.name LIKE ?)
        ORDER BY p.name LIMIT 12`, q, like, like, like);
    const recent = await all(ctx.env,
      `SELECT name, address FROM webmail_contacts WHERE user_id=? AND (?='' OR name LIKE ? OR address LIKE ?)
        ORDER BY used_count DESC, last_used_at DESC LIMIT 12`, user.id, q, like, like);
    const book = await all(ctx.env,
      `SELECT b.name, b.email AS address, TRIM(b.company || ' ' || b.department) AS department, g.name AS group_name
         FROM webmail_address_book b LEFT JOIN webmail_address_groups g ON g.id=b.group_id
        WHERE b.user_id=? AND (?='' OR b.name LIKE ? OR b.email LIKE ? OR b.company LIKE ? OR b.department LIKE ? OR g.name LIKE ?)
        ORDER BY b.starred DESC, b.name LIMIT 12`, user.id, q, like, like, like, like, like).catch(() => []);
    const seen = new Set();
    const out = [];
    for (const p of [...book.map((r) => ({ ...r, kind: 'book' })), ...recent.map((r) => ({ ...r, kind: 'recent' })), ...people.map((p) => ({ ...p, kind: 'staff' }))]) {
      const key = String(p.address || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key); out.push(p);
    }
    return out.slice(0, 15);
  });

  // ---- 메일 내보내기: 고른 메일 또는 메일함 전체(최근 300통)를 .eml 묶음 ZIP 으로(한 통이면 .eml) ----
  router.add('GET', `${P}/export`, async (ctx) => {
    const { row } = await account(ctx);
    const folder = String(ctx.query.folder || 'INBOX');
    const LIMIT = 300; const MAX_BYTES = 60 * 1024 * 1024;
    const out = await withImap(ctx.env, row, async (client) => {
      const info = await client.select(folder, true);
      let uids = ctx.query.uids ? String(ctx.query.uids).split(',').map(Number).filter((n) => n > 0) : (info.exists ? await client.sortUids(['ALL']) : []);
      const partial = uids.length > LIMIT;
      uids = uids.slice(0, LIMIT);
      const files = []; let total = 0; let cut = false;
      for (let i = 0; i < uids.length && !cut; i += 20) {
        const rows = await client.fetch(uids.slice(i, i + 20).join(','), 'UID INTERNALDATE ENVELOPE BODY.PEEK[]');
        rows.sort((a, b) => b.UID - a.UID);
        for (const r of rows) {
          const bytes = litBytes(r['BODY[]']);
          if (total + bytes.length > MAX_BYTES) { cut = true; break; }
          total += bytes.length;
          const date = internalDate(litText(r.INTERNALDATE));
          const stamp = date ? new Date(Date.parse(date) + 9 * 3600_000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_') : String(r.UID);
          const subject = (decodeWords(litText(r.ENVELOPE?.[1])) || '제목없음').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 60);
          files.push({ name: `${stamp}_${subject}.eml`, bytes, date: date ? new Date(date) : new Date() });
        }
      }
      return { files, partial: partial || cut };
    });
    if (!out.files.length) fail(404, '내보낼 메일이 없습니다.', 'webmail_export_empty');
    const { makeZip } = await import('../lib/zipStore.js');
    const single = out.files.length === 1;
    const name = single ? out.files[0].name : `메일_${folder}_${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '')}.zip`;
    return new Response(single ? out.files[0].bytes : makeZip(out.files), {
      headers: {
        'Content-Type': single ? 'message/rfc822' : 'application/zip',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'X-Export-Count': String(out.files.length), 'X-Export-Partial': out.partial ? '1' : '0',
        'Access-Control-Expose-Headers': 'X-Export-Count, X-Export-Partial', 'Cache-Control': 'no-store',
      },
    });
  });

  // ---- 메일 가져오기: .eml(여러 개)·.mbox 파일을 고른 메일함에 넣는다 ----
  router.add('POST', `${P}/import`, async (ctx) => {
    const { row } = await account(ctx);
    const form = await ctx.request.formData();
    const folder = String(form.get('folder') || 'INBOX');
    const files = form.getAll('files').filter((f) => f && typeof f === 'object' && 'arrayBuffer' in f);
    if (!files.length) fail(400, '가져올 파일을 고르세요.', 'webmail_import_empty');
    const messages = [];
    let total = 0;
    for (const f of files) {
      total += f.size;
      if (total > 40 * 1024 * 1024) fail(413, '한 번에 40MB까지 가져올 수 있습니다.', 'webmail_import_too_big');
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (/\.mbox$/i.test(f.name) || /^From /.test(bin(bytes.subarray(0, 5)))) {
        // mbox: 줄 머리 'From ' 으로 나뉠다. '>From ' 은 원래 글로 되돌린다.
        const text = bin(bytes);
        for (const chunk of text.split(/\r?\n(?=From [^\r\n]*\r?\n)/)) {
          const body = chunk.replace(/^From [^\r\n]*\r?\n/, '').replace(/^>(>*From )/gm, '$1');
          if (body.trim()) messages.push(Uint8Array.from(body, (ch) => ch.charCodeAt(0) & 255));
        }
      } else messages.push(bytes);
    }
    if (messages.length > 500) fail(400, '한 번에 500통까지 가져올 수 있습니다.', 'webmail_import_too_many');
    return withImap(ctx.env, row, async (client) => {
      let ok = 0; const failed = [];
      for (const [i, m] of messages.entries()) {
        // 줄바꿈을 CRLF 로 맞춘다(메일 서버 규칙)
        const text = bin(m).replace(/\r?\n/g, '\r\n');
        const raw = Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 255);
        try { await client.append(folder, raw, '\\Seen'); ok += 1; } catch { failed.push(i + 1); }
      }
      return { imported: ok, failed };
    });
  });

  router.add('POST', `${P}/send`, async (ctx) => {
    const { user, row } = await account(ctx);
    const form = await ctx.request.formData();
    let data;
    try { data = JSON.parse(String(form.get('data') || '{}')); } catch { fail(400, '보낼 내용을 읽지 못했습니다.', 'webmail_bad_payload'); }
    const draft = !!data.draft;
    const to = cleanAddr(data.to); const cc = cleanAddr(data.cc); const bcc = cleanAddr(data.bcc);
    if (!draft && !to.length && !cc.length && !bcc.length) fail(400, '받는 사람을 입력하세요.', 'webmail_no_recipient');
    if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) fail(400, `받는 사람은 ${MAX_RECIPIENTS}명까지입니다.`, 'webmail_too_many_recipients');
    const subject = String(data.subject || '').slice(0, 300);
    const html = String(data.html || '').slice(0, 3_000_000);

    const files = form.getAll('files').filter((f) => f && typeof f === 'object' && 'arrayBuffer' in f);
    const attachments = [];
    let totalBytes = 0;
    for (const f of files) {
      totalBytes += f.size;
      if (totalBytes > MAX_ATTACH_BYTES) fail(413, '첨부는 모두 합쳐 25MB까지 보낼 수 있습니다.', 'webmail_attach_too_big');
      attachments.push({ name: f.name || 'file', type: f.type || 'application/octet-stream', bytes: new Uint8Array(await f.arrayBuffer()) });
    }
    const profile = await first(ctx.env, 'SELECT name FROM profiles WHERE id=?', user.id);
    const from = { name: profile?.name || '', address: row.email };

    const result = await withImap(ctx.env, row, async (client, password) => {
      const { roles } = await folderMap(client);
      // 전달: 원본 메일의 첨부를 서버에서 그대로 붙인다(내려받았다 다시 올릴 필요 없음).
      if (data.forward?.uid && Array.isArray(data.forward.parts) && data.forward.parts.length) {
        await client.select(String(data.forward.folder || 'INBOX'), true);
        const [orig] = await client.fetch(String(Number(data.forward.uid)), 'UID BODY.PEEK[]');
        if (orig) {
          for (const a of parseMessage(litBytes(orig['BODY[]'])).attachments) {
            if (!data.forward.parts.includes(a.id)) continue;
            totalBytes += a.size;
            if (totalBytes > MAX_ATTACH_BYTES) fail(413, '첨부는 모두 합쳐 25MB까지 보낼 수 있습니다.', 'webmail_attach_too_big');
            attachments.push({ name: a.name, type: a.type, bytes: a.bytes });
          }
        }
      }
      const built = buildMessage({
        from, to, cc, subject, html, attachments, domain: DOMAIN,
        inReplyTo: data.in_reply_to || null, references: data.references || null,
        priority: !!data.priority, readReceipt: !!data.read_receipt,
      });

      if (draft) {
        if (!roles.drafts) fail(500, '임시보관함을 찾지 못했습니다.', 'webmail_no_drafts');
        const res = await client.append(roles.drafts, built.raw, '\\Draft \\Seen');
        if (data.draft_uid) { await client.select(roles.drafts); await client.store(String(Number(data.draft_uid)), '+', '\\Deleted'); await client.ok(`UID EXPUNGE ${Number(data.draft_uid)}`).catch(() => {}); }
        const m = /APPENDUID \d+ (\d+)/i.exec(res.text);
        return { draft: true, uid: m ? Number(m[1]) : null };
      }

      const { rejected } = await sendMail({
        host: host(ctx.env), user: row.email, password, from: row.email,
        recipients: [...to, ...cc, ...bcc].map((a) => a.address), raw: built.raw,
      });
      if (roles.sent) await client.append(roles.sent, built.raw, '\\Seen').catch((e) => console.error('webmail sent copy', e?.message));
      if (data.draft_uid && roles.drafts) {
        await client.select(roles.drafts);
        await client.store(String(Number(data.draft_uid)), '+', '\\Deleted').catch(() => {});
        await client.ok(`UID EXPUNGE ${Number(data.draft_uid)}`).catch(() => {});
      }
      if (data.origin?.uid) {
        await client.select(String(data.origin.folder || 'INBOX'));
        await client.store(String(Number(data.origin.uid)), '+', data.origin.kind === 'forward' ? '$Forwarded' : '\\Answered').catch(() => {});
      }
      return { sent: true, rejected, message_id: built.messageId };
    });

    if (result.sent) {
      const now = nowIso();
      const people = [...to, ...cc, ...bcc].filter((a) => a.address.toLowerCase() !== row.email.toLowerCase()).slice(0, 50);
      if (people.length) {
        await batch(ctx.env, people.map((a) => stmt(ctx.env,
          `INSERT INTO webmail_contacts (user_id,address,name,used_count,last_used_at) VALUES (?,?,?,1,?)
           ON CONFLICT(user_id,address) DO UPDATE SET used_count=used_count+1, last_used_at=excluded.last_used_at,
             name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE webmail_contacts.name END`,
          user.id, a.address, a.name, now)));
      }
    }
    return result;
  });
}

export const _test = { cleanHtml, internalDate, summaryRow, json };
