#!/usr/bin/env node
// portal 종단 검증: 비공개 로컬 D1(.wrangler/state-portal)에 마이그레이션·샘플 이관·시드를 넣고 wrangler dev 를 띄워
// 공개 엔드포인트(로그인 없이)와 권한(관리자/직원/미승인)을 HTTP 로 확인한다. 배포·원격 호출 없음.
//
//   node scripts/test/portal-e2e.mjs            # 저장소 루트에서. 끝나면 wrangler dev 를 스스로 종료한다(wrangler.jsonc 에서 ai·routes 를 뺀 임시 설정 사용).
//   PORT=8797 KEEP=1 node scripts/test/portal-e2e.mjs   # KEEP=1: 끝나도 서버를 남겨 둔다
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const PORT = Number(process.env.PORT || 8797);
const BASE = `http://127.0.0.1:${PORT}`;
const STATE = '.wrangler/state-portal';
const sh = (cmd) => execSync(cmd, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
const d1 = (file) => sh(`npx wrangler d1 execute DB --local --persist-to ${STATE} --file ${file}`);

const ADMIN = '11111111-1111-4111-8111-111111111111';
const EMP = '22222222-2222-4222-8222-222222222222';
const BOSS = '33333333-3333-4333-8333-333333333333';
const PENDING = '44444444-4444-4444-8444-444444444444';
const BOARD = 'bbbbbbbb-0000-4000-8000-000000000001';
const SECRET = 'bbbbbbbb-0000-4000-8000-000000000002';
const TOKENS = { admin: 'tok-admin', emp: 'tok-emp', boss: 'tok-boss', pending: 'tok-pending' };
const sha = (t) => createHash('sha256').update(t).digest('hex');

function seedSql() {
  const users = [[ADMIN, 'admin@example.com', 'approved', 'admin', TOKENS.admin], [EMP, 'emp@example.com', 'approved', 'employee', TOKENS.emp],
    [BOSS, 'boss@example.com', 'approved', 'super_admin', TOKENS.boss], [PENDING, 'pending@example.com', 'pending', null, TOKENS.pending]];
  const out = [];
  for (const [id, email, status, role, token] of users) {
    out.push(`INSERT INTO users (id,email,password_hash) VALUES ('${id}','${email}','x');`);
    out.push(`INSERT INTO profiles (id,name,email,full_name,membership_status,department_id) VALUES ('${id}','${email.split('@')[0]}','${email}','${email.split('@')[0]}','${status}','00000000-0000-4000-8000-000000000001');`);
    if (role) out.push(`INSERT INTO user_role_assignments (user_id,role_code) VALUES ('${id}','${role}');`);
    out.push(`INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ('${sha(token)}','${id}','2099-01-01T00:00:00.000Z');`);
  }
  out.push(`INSERT INTO boards (id,name,slug,board_type) VALUES ('${BOARD}','공지사항','company-notice','notice'),('${SECRET}','비밀','secret','general');`);
  out.push(`INSERT INTO board_permission_rules (id,board_id,action,target_type,effect) VALUES ('r1','${BOARD}','list_read','all','allow');`);
  const post = (id, board, title, notice, at) => `INSERT INTO board_posts (id,board_id,author_user_id,title,is_notice,status,created_at) VALUES ('${id}','${board}','${ADMIN}','${title}',${notice},'published','${at}');`;
  out.push(post('p1', BOARD, '공지 하나', 1, '2026-11-10T00:00:00.000Z'), post('p2', BOARD, '일반 글', 0, '2026-11-11T00:00:00.000Z'),
    post('p3', SECRET, '비밀 공지', 1, '2026-11-12T00:00:00.000Z'));
  return out.join('\n');
}

// 큰 본문(>100KB)은 D1 문 길이 한도 때문에 조각으로 나눠 이어 붙인다 — 합친 결과가 원본과 같은지 확인한다.
async function chunkCheck() {
  const { buildPortalSql } = await import('../migrate/portal.mjs');
  const html = `<p>${'가나다라마바사'.repeat(9000)}</p>`; // 약 190KB(UTF-8)
  const { sql } = buildPortalSql({ site_articles: [{ id: 'e1111111-0000-4000-8000-000000000001', title: '긴 글', content_html: html, published_at: '2026-11-01T00:00:00Z' }] });
  const longest = Math.max(...sql.split('\n').map((l) => Buffer.byteLength(l)));
  assert.ok(longest < 100_000, `문 하나가 ${longest} 바이트`);
  fs.writeFileSync('.wrangler/portal-long.sql', sql);
  return html.length;
}

let server;
const results = [];
const ok = (name) => { results.push(name); console.log(`  ok  ${name}`); };

async function call(path, { method = 'POST', body, token, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${TOKENS[token] ?? token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const type = res.headers.get('content-type') || '';
  const json = type.includes('json') ? await res.json() : null;
  return { status: res.status, json, data: json?.data, error: json?.error, res };
}
const rpc = (name, params, token) => call(`/api/gw/rpc/${name}`, { body: params ?? {}, token });
const expectOk = async (name, params, token) => { const r = await rpc(name, params, token); assert.equal(r.status, 200, `${name}: ${r.status} ${JSON.stringify(r.error)}`); return r.data; };
const expectFail = async (status, name, params, token) => { const r = await rpc(name, params, token); assert.equal(r.status, status, `${name} → ${r.status} ${JSON.stringify(r.data ?? r.error)}`); return r.error; };

async function waitReady() {
  for (let i = 0; i < 90; i += 1) {
    try { if ((await fetch(`${BASE}/api/gw/rpc/get_public_site_articles`, { method: 'POST', body: '{}' })).status) return; } catch { /* 아직 */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('wrangler dev 가 뜨지 않았습니다.');
}

try {
  console.log('준비: 로컬 D1 만들기');
  fs.rmSync(STATE, { recursive: true, force: true });
  for (const f of ['0001_core', '0010_identity', '0100_boards', '0300_portal']) d1(`d1/migrations/${f}.sql`);
  fs.mkdirSync('.wrangler', { recursive: true });
  fs.writeFileSync('.wrangler/portal-seed.sql', seedSql());
  d1('.wrangler/portal-seed.sql');
  sh('node scripts/migrate/portal.mjs --from-dir scripts/migrate/sample/portal --out .wrangler/migrate-out-portal');
  d1('.wrangler/migrate-out-portal/portal.sql');
  d1('.wrangler/migrate-out-portal/portal.sql'); // 두 번 돌려도 같다(멱등)
  const htmlLength = await chunkCheck();
  d1('.wrangler/portal-long.sql'); d1('.wrangler/portal-long.sql');
  ok('이관 SQL 두 번 적용(멱등) + 큰 본문 조각 이어 붙이기');

  // wrangler.jsonc 에서 원격 연결이 필요한 바인딩(ai)과 라우트를 뺀 로컬 전용 설정을 만든다(.wrangler 안, 경로는 상위 기준).
  const cfg = JSON.parse(fs.readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  delete cfg.ai; delete cfg.routes; delete cfg.account_id; delete cfg.placement;
  cfg.main = '../worker.js'; cfg.assets.directory = '..'; cfg.d1_databases[0].migrations_dir = '../d1/migrations';
  fs.writeFileSync('.wrangler/portal-test.jsonc', JSON.stringify(cfg, null, 2));
  server = spawn(`npx wrangler dev -c .wrangler/portal-test.jsonc --persist-to ${STATE} --port ${PORT}`, { shell: true, stdio: 'ignore' });
  await waitReady();

  // ---------------- 공개 (로그인 없이) ----------------
  const list = await expectOk('get_public_site_articles');
  assert.deepEqual(list.map((a) => a.title), ['본문 첫 이미지가 썸네일인 글', '긴 글', '물류 시장 동향 11월', '위험 이미지 글']); // 서비스 칼럼·예약·보관·비활성 제외, 작성일 최신순(같은 날은 나중에 만든 글이 먼저)
  assert.equal(list[0].thumbnail_url, 'https://example.com/first.jpg'); // 본문 첫 이미지 자동 썸네일
  assert.equal(list[2].thumbnail_url, '/api/gw/public-media/articles/5f0c5d0e-0000-4000-8000-000000000001.jpg'); // Supabase 주소 → 내부 경로
  assert.equal(list[3].thumbnail_url, null); // javascript:/http: 는 쓰지 않는다
  assert.ok(!('content_html' in list[0]) && 'author' in list[0]);
  assert.equal((await expectOk('get_public_site_articles', { p_limit: 1 })).length, 1);
  assert.equal((await expectOk('get_public_site_articles', { p_limit: 0 })).length, 1); // greatest(1, …)
  ok('get_public_site_articles: 게시된 글만·최신순·자동 썸네일·limit');

  const svc = await expectOk('get_public_service_articles', { p_service_key: 'storage' });
  assert.deepEqual(svc.map((a) => a.title), ['보관물류 칼럼']);
  assert.deepEqual(await expectOk('get_public_service_articles', { p_service_key: 'nope' }), []);
  assert.deepEqual(await expectOk('get_public_service_articles', { p_service_key: '' }), []);
  ok('get_public_service_articles');

  const one = await expectOk('get_public_site_article', { p_id: 'e0000000-0000-4000-8000-000000000001' });
  assert.equal(one.length, 1);
  assert.match(one[0].content_html, /public-media\/articles\/5f0c5d0e-0000-4000-8000-000000000003\.png/);
  assert.equal(one[0].author, '재경 편집팀');
  for (const hidden of ['4', '5', '6', '9']) assert.deepEqual(await expectOk('get_public_site_article', { p_id: `e0000000-0000-4000-8000-00000000000${hidden}` }), []);
  const longRow = await expectOk('get_public_site_article', { p_id: 'e1111111-0000-4000-8000-000000000001' });
  assert.equal(longRow[0].content_html.length, htmlLength); // 조각으로 이어 붙인 본문이 그대로
  ok('get_public_site_article: 예약·보관·비활성·없는 글은 빈 배열, 긴 본문 보존');

  assert.deepEqual((await expectOk('get_active_popup_documents', { p_target: 'public_home' })).map((p) => p.title), ['공개 공지 팝업']);
  assert.deepEqual(await expectOk('get_active_popup_documents', { p_target: 'groupware_dashboard' }), []); // 로그인 없으면 그룹웨어 팝업 없음
  assert.deepEqual((await expectOk('get_active_popup_documents', { p_target: 'groupware_dashboard' }, 'emp')).map((p) => p.title), ['그룹웨어 안내']);
  assert.deepEqual(await expectOk('get_active_popup_documents', { p_target: 'groupware_dashboard' }, 'pending'), []);
  await expectFail(400, 'get_active_popup_documents', { p_target: 'public_all' });
  ok('get_active_popup_documents: 기간·대상·로그인 규칙');

  const sitemap = await fetch(`${BASE}/sitemap.xml`);
  const sitemapText = await sitemap.text();
  assert.equal(sitemap.status, 200);
  assert.match(sitemapText, /news\/\?article=e0000000-0000-4000-8000-000000000001/);
  assert.ok(!sitemapText.includes('e0000000-0000-4000-8000-000000000004') && !sitemapText.includes('e0000000-0000-4000-8000-000000000003'));
  const rss = await (await fetch(`${BASE}/rss.xml`)).text();
  assert.match(rss, /<title>물류 시장 동향 11월<\/title>/);
  assert.match(rss, /<author>재경 편집팀<\/author>/);
  ok('sitemap.xml / rss.xml 이 D1 글로 만들어진다');

  const og = await (await fetch(`${BASE}/news/?article=e0000000-0000-4000-8000-000000000001`)).text();
  assert.match(og, /물류 시장 동향 11월 \| 재경로지스/);
  assert.match(og, /property="og:image" content="http:\/\/127\.0\.0\.1:\d+\/api\/gw\/public-media\/articles\//);
  const ogHidden = await (await fetch(`${BASE}/news/?article=e0000000-0000-4000-8000-000000000004`)).text();
  assert.ok(!ogHidden.includes('예약 발행 글'));
  const newsList = await (await fetch(`${BASE}/news/`)).text();
  assert.match(newsList, /ssr-news/);
  assert.ok(newsList.includes('위험 이미지 글') && !newsList.includes('예약 발행 글'));
  ok('뉴스 SSR·OG 메타 주입(상대 이미지는 절대 주소로), 숨은 글은 주입 안 함');

  // ---------------- 이미지 업로드 (R2) ----------------
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const upload = (token, bytes = PNG, folder = 'articles', type = 'image/png') => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), 'x.png');
    form.append('folder', folder);
    return call('/api/gw/portal/media', { form, token });
  };
  assert.equal((await upload('emp')).status, 403);
  assert.equal((await upload(undefined)).status, 401);
  assert.equal((await upload('admin', Buffer.from('<svg onload=alert(1)/>'), 'articles', 'image/svg+xml')).status, 400);
  assert.equal((await upload('admin', PNG, '../etc')).status, 400);
  const up = await upload('admin');
  assert.equal(up.status, 200);
  assert.match(up.data.url, /^\/api\/gw\/public-media\/articles\/[0-9a-f-]{36}\.png$/);
  const served = await fetch(`${BASE}${up.data.url}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(`${BASE}/api/gw/public-media/articles/not-a-file.png`)).status, 404);
  ok('공개 이미지 업로드(관리자만, 형식 확인)·로그인 없이 조회');

  // ---------------- 대시보드 ----------------
  const empWidgets = await expectOk('get_my_dashboard_widgets', {}, 'emp');
  assert.deepEqual(empWidgets.map((w) => w.title), ['최근 게시글', '공지사항']); // 직원 선호 순서(5) < 공지(10), 관리자 전용 위젯 없음
  const notices = empWidgets.find((w) => w.widget_type === 'notices');
  assert.deepEqual(notices.configuration.items.map((i) => i.title), ['공지 하나']); // 비밀 게시판·일반 글 제외
  assert.equal(notices.is_required, true); assert.equal(notices.is_hidden, false);
  const recent = empWidgets.find((w) => w.widget_type === 'recent_posts');
  assert.deepEqual(recent.configuration.items.map((i) => i.title), ['일반 글', '공지 하나']);
  assert.equal(recent.configuration.limit, 5);
  assert.deepEqual(Object.keys(empWidgets[0]).sort(), ['allow_user_hide', 'allow_user_reorder', 'configuration', 'description', 'display_order', 'id', 'is_hidden', 'is_required', 'route', 'size', 'title', 'widget_type']);
  const adminWidgets = await expectOk('get_my_dashboard_widgets', {}, 'admin');
  assert.ok(adminWidgets.some((w) => w.widget_type === 'mail_link'));
  const bossWidgets = await expectOk('get_my_dashboard_widgets', {}, 'boss');
  assert.ok(!bossWidgets.some((w) => w.widget_type === 'recent_posts')); // 사용자 deny
  assert.deepEqual(bossWidgets.find((w) => w.widget_type === 'notices').configuration.items.map((i) => i.title), ['비밀 공지', '공지 하나']); // 최고 관리자는 모든 게시판
  assert.deepEqual(await expectOk('get_my_dashboard_widgets', {}, 'pending'), []);
  assert.deepEqual(await expectOk('get_my_dashboard_widgets'), []);
  ok('get_my_dashboard_widgets: 배포 규칙(allow/deny/역할)·게시판 권한·반환 모양');

  const W1 = 'a0000000-0000-4000-8000-000000000001';
  const W2 = 'a0000000-0000-4000-8000-000000000002';
  const W3 = 'a0000000-0000-4000-8000-000000000003';
  await expectFail(403, 'set_my_dashboard_preference', { p_widget_id: W1, p_custom_order: null, p_is_hidden: true }, 'emp'); // 필수 위젯 숨김 불가
  await expectFail(403, 'set_my_dashboard_preference', { p_widget_id: W3, p_custom_order: 1, p_is_hidden: false }, 'emp'); // 배포되지 않은 위젯
  await expectFail(403, 'set_my_dashboard_preference', { p_widget_id: W3, p_custom_order: 1, p_is_hidden: false }, 'admin'); // 순서 변경 불가 위젯
  await expectFail(401, 'set_my_dashboard_preference', { p_widget_id: W2, p_custom_order: 1, p_is_hidden: false });
  await expectFail(404, 'set_my_dashboard_preference', { p_widget_id: 'a0000000-0000-4000-8000-0000000000ff', p_custom_order: 1, p_is_hidden: false }, 'emp');
  assert.equal(await expectOk('set_my_dashboard_preference', { p_widget_id: W2, p_custom_order: 99, p_is_hidden: true }, 'emp'), null);
  const after = await expectOk('get_my_dashboard_widgets', {}, 'emp');
  assert.deepEqual(after.map((w) => [w.title, w.display_order, w.is_hidden]), [['공지사항', 10, false], ['최근 게시글', 99, true]]);
  ok('set_my_dashboard_preference: 숨김·순서 규칙과 저장');

  await expectFail(403, 'get_dashboard_admin_catalog', {}, 'emp');
  await expectFail(401, 'get_dashboard_admin_catalog');
  const catalog = await expectOk('get_dashboard_admin_catalog', {}, 'admin');
  assert.equal(catalog.widgets.length, 3); assert.equal(catalog.assignments.length, 4);
  assert.equal(typeof catalog.widgets[0].configuration, 'object'); assert.equal(typeof catalog.widgets[0].is_required, 'boolean');
  await expectFail(403, 'manage_dashboard_widget', { p_widget: { widget_type: 'notices', title: 'x' }, p_assignments: [] }, 'emp');
  await expectFail(400, 'manage_dashboard_widget', { p_widget: { widget_type: 'nope', title: 'x' }, p_assignments: [] }, 'admin');
  await expectFail(400, 'manage_dashboard_widget', { p_widget: { widget_type: 'notices', title: 'x' }, p_assignments: [{ target_type: 'all', target_id: 'x', effect: 'allow' }] }, 'admin');
  const newId = await expectOk('manage_dashboard_widget', { p_widget: { widget_type: 'custom_notice', title: '새 위젯', size: 'small', sort_order: 40, configuration: { text: 'hi' } }, p_assignments: [{ target_type: 'role', target_id: 'employee', effect: 'allow' }] }, 'admin');
  assert.match(newId, /^[0-9a-f-]{36}$/);
  await expectOk('manage_dashboard_widget', { p_widget: { id: newId, widget_type: 'custom_notice', title: '새 위젯(수정)', size: 'small', sort_order: 41 }, p_assignments: [] }, 'admin');
  assert.equal((await expectOk('get_dashboard_admin_catalog', {}, 'admin')).assignments.filter((a) => a.widget_id === newId).length, 0);
  assert.equal(await expectOk('reorder_dashboard_widgets', { p_orders: [{ id: newId, sort_order: 5 }, { id: W3, sort_order: 31 }, { id: 'a0000000-0000-4000-8000-0000000000ff', sort_order: 1 }] }, 'admin'), 2);
  await expectFail(403, 'reorder_dashboard_widgets', { p_orders: [] }, 'emp');
  assert.equal(await expectOk('delete_or_archive_dashboard_widget', { p_widget_id: newId }, 'admin'), 'deleted');
  assert.equal(await expectOk('delete_or_archive_dashboard_widget', { p_widget_id: W2 }, 'admin'), 'archived'); // 사용자 설정이 있어 보관만
  assert.ok(!(await expectOk('get_my_dashboard_widgets', {}, 'emp')).some((w) => w.id === W2));
  await expectFail(403, 'delete_or_archive_dashboard_widget', { p_widget_id: W1 }, 'emp');
  ok('위젯 관리자 카탈로그·저장·순서·삭제/보관(관리자만)');

  // ---------------- 페이지 이동 버튼 ----------------
  const ql = (token) => expectOk('get_quick_links', {}, token);
  const empLinks = await ql('emp');
  assert.deepEqual(empLinks.map((l) => [l.label, l.can_open, l.url === null]), [['사내메일', true, false], ['대표님', false, true], ['관리자 도구', false, true]]);
  assert.deepEqual((await ql('admin')).map((l) => l.can_open), [true, false, true]);
  assert.deepEqual((await ql('boss')).map((l) => l.can_open), [true, true, true]);
  assert.deepEqual((await ql('pending')).map((l) => l.can_open), [true, false, false]);
  await expectFail(401, 'get_quick_links');
  assert.deepEqual(await expectOk('admin_get_quick_links', {}, 'emp'), []);
  assert.equal((await expectOk('admin_get_quick_links', {}, 'admin')).length, 3);
  await expectFail(403, 'manage_quick_link', { p_link: { label: 'a', url: 'https://x.com' } }, 'emp');
  await expectFail(400, 'manage_quick_link', { p_link: { label: 'a', url: 'javascript:alert(1)' } }, 'admin');
  await expectFail(400, 'manage_quick_link', { p_link: { label: 'a', url: 'https://x.com', variant: 'rainbow' } }, 'admin');
  const qid = await expectOk('manage_quick_link', { p_link: { label: '새 버튼', url: '/approval', open_in: 'tab', visibility: 'admin', sort_order: 5 } }, 'admin');
  const saved = (await expectOk('admin_get_quick_links', {}, 'admin')).find((l) => l.id === qid);
  assert.equal(saved.open_in, 'frame'); assert.equal(saved.visibility, 'admin'); assert.equal(saved.is_active, true); // 내부 경로는 늘 액자
  await expectOk('manage_quick_link', { p_link: { id: qid, label: '이름 변경', url: 'https://x.com/a', sort_order: 6 } }, 'admin');
  await expectFail(404, 'manage_quick_link', { p_link: { id: 'd0000000-0000-4000-8000-0000000000ff', label: 'a', url: 'https://x.com' } }, 'admin');
  await expectFail(403, 'delete_quick_link', { p_id: qid }, 'emp');
  await expectOk('delete_quick_link', { p_id: qid }, 'admin');
  await expectFail(404, 'delete_quick_link', { p_id: qid }, 'admin');
  ok('quick_links: 공개 범위(주소 숨김)·관리자 CRUD·URL 검사');

  // ---------------- 버튼 박스 / 링크 페이지 ----------------
  const BOX = 'b0000000-0000-4000-8000-000000000001';
  const box = await expectOk('get_button_box', { p_id: BOX }, 'emp');
  assert.equal(box.box.style, 'folders'); assert.equal(box.items.length, 3);
  assert.equal(box.items[0].thumbnail_url, '/api/gw/public-media/buttons/5f0c5d0e-0000-4000-8000-000000000002.png');
  assert.equal(box.items[1].board_slug, 'company-notice');
  await expectFail(403, 'get_button_box', { p_id: BOX }, 'pending');
  await expectFail(404, 'get_button_box', { p_id: 'b0000000-0000-4000-8000-0000000000ff' }, 'emp');
  assert.equal(await expectOk('admin_get_button_boxes', {}, 'emp'), null);
  assert.equal((await expectOk('admin_get_button_boxes', {}, 'admin'))[0].items.length, 3);
  await expectFail(403, 'manage_button_box', { p_box: { title: 'x' }, p_items: [] }, 'emp');
  await expectFail(400, 'manage_button_box', { p_box: { title: 'x' }, p_items: [{ label: 'a', link_type: 'external', url: 'javascript:1' }] }, 'admin');
  await expectFail(400, 'manage_button_box', { p_box: { title: 'x' }, p_items: [{ label: 'a', link_type: 'embed', url: 'http://insecure.com' }] }, 'admin');
  await expectFail(400, 'manage_button_box', { p_box: { title: 'x' }, p_items: [{ label: 'a', link_type: 'board', board_id: 'bbbbbbbb-0000-4000-8000-0000000000ff' }] }, 'admin');
  const newBox = await expectOk('manage_button_box', { p_box: { title: '새 박스', style: 'tiles' }, p_items: [
    { label: '게시판', link_type: 'board', board_id: BOARD, thumbnail_url: '/api/gw/public-media/buttons/a.png' }, { label: '자리', link_type: 'external', url: '#' }] }, 'admin');
  const fetched = await expectOk('get_button_box', { p_id: newBox }, 'emp');
  assert.deepEqual(fetched.items.map((i) => i.url), ['/groupware/boards/company-notice', '#']);
  await expectOk('manage_button_box', { p_box: { id: newBox, title: '새 박스', style: 'list', is_active: false }, p_items: [] }, 'admin');
  await expectFail(404, 'get_button_box', { p_id: newBox }, 'emp'); // 꺼진 박스
  await expectOk('delete_button_box', { p_id: newBox }, 'admin');
  ok('button boxes: 조회·관리자 CRUD·대상 주소 만들기·URL 검사');

  const myPages = await expectOk('get_my_link_pages', {}, 'emp');
  assert.deepEqual(myPages.map((p) => [p.slug, p.item_count]), [['work-page', 2]]);
  assert.deepEqual((await expectOk('get_my_link_pages', {}, 'boss')).map((p) => p.slug), ['work-page', 'ceo-private']);
  assert.deepEqual(await expectOk('get_my_link_pages', {}, 'pending'), []);
  const page = await expectOk('get_link_page', { p_slug: 'work-page' }, 'emp');
  assert.equal(page.page.button_box_id, BOX); assert.equal(page.button_box.items.length, 3);
  assert.equal(page.items[0].board_slug, 'company-notice'); assert.equal(page.items[0].button_box.title, '업무 바로가기');
  assert.equal(page.items[1].button_box, null);
  assert.match(page.items[1].content.html, /public-media\/articles\/5f0c5d0e-0000-4000-8000-000000000001\.jpg/);
  const denied = await expectFail(403, 'get_link_page', { p_slug: 'ceo-private' }, 'emp');
  assert.match(denied.message, /권한/);
  await expectFail(403, 'get_link_page', { p_slug: 'ceo-private' }, 'admin');
  assert.equal((await expectOk('get_link_page', { p_slug: 'ceo-private' }, 'boss')).items[0].url, 'https://secret.example.com/ceo');
  await expectFail(404, 'get_link_page', { p_slug: 'nope' }, 'emp');
  assert.equal(await expectOk('admin_get_link_pages', {}, 'emp'), null);
  const adminPages = await expectOk('admin_get_link_pages', {}, 'admin');
  assert.equal(adminPages.find((p) => p.slug === 'ceo-private').visibility, 'super_admin');
  assert.equal(adminPages.find((p) => p.slug === 'work-page').items[0].button_box_id, BOX);

  await expectFail(403, 'manage_link_page', { p_page: { title: 't', slug: 'new-page' }, p_items: [] }, 'emp');
  await expectFail(400, 'manage_link_page', { p_page: { title: 't', slug: 'Bad Slug' }, p_items: [] }, 'admin');
  await expectFail(409, 'manage_link_page', { p_page: { title: 't', slug: 'work-page' }, p_items: [] }, 'admin');
  await expectFail(400, 'manage_link_page', { p_page: { title: 't', slug: 'new-page' }, p_items: [{ label: 'b', item_type: 'buttons', content: { buttons: [{ url: 'javascript:1' }] } }] }, 'admin');
  const PAGE = 'c0000000-0000-4000-8000-000000000001';
  const pid = await expectOk('manage_link_page', { p_page: { title: '새 페이지', slug: 'new-page', visibility: 'admin', button_box_id: BOX }, p_items: [
    { label: '게시판', item_type: 'board', board_id: BOARD, button_box_id: BOX }, { label: '다른 페이지', item_type: 'page', target_page_id: PAGE },
    { label: '글', item_type: 'richtext', content: { document: { type: 'doc' } } }, { label: '버튼들', item_type: 'buttons', content: { buttons: [{ label: 'a', url: '/x' }] } },
    { label: '외부', item_type: 'external', url: 'https://ex.com' }, { label: '액자', item_type: 'embed', url: 'https://ex.com/e' }] }, 'admin');
  await expectFail(403, 'get_link_page', { p_slug: 'new-page' }, 'emp'); // visibility=admin
  const created = await expectOk('get_link_page', { p_slug: 'new-page' }, 'admin');
  assert.deepEqual(created.items.map((i) => i.item_type), ['board', 'page', 'richtext', 'buttons', 'external', 'embed']);
  assert.equal(created.items[1].url, '/groupware/pages/work-page');
  await expectFail(409, 'delete_link_page', { p_id: PAGE }, 'admin'); // 새 페이지의 '페이지' 버튼이 가리키는 중
  await expectFail(400, 'manage_link_page', { p_page: { id: pid, title: '새 페이지', slug: 'new-page' }, p_items: [{ label: '나', item_type: 'page', target_page_id: pid }] }, 'admin');
  // 키 없이 다시 저장해도 공개 범위는 그대로(전용 페이지가 풀리지 않는다)
  await expectOk('manage_link_page', { p_page: { id: pid, title: '새 페이지', slug: 'new-page' }, p_items: [{ label: '게시판', item_type: 'board', board_id: BOARD }] }, 'admin');
  assert.equal((await expectOk('admin_get_link_pages', {}, 'admin')).find((p) => p.id === pid).visibility, 'admin');
  await expectFail(403, 'delete_link_page', { p_id: pid }, 'emp');
  await expectOk('delete_link_page', { p_id: pid }, 'admin');
  await expectFail(404, 'get_link_page', { p_slug: 'new-page' }, 'admin');
  ok('link pages: 공개 범위·탭별 버튼 박스·항목 유형 검사·slug 중복·자기 참조·기존 범위 유지');

  // ---------------- 소식/칼럼 관리 ----------------
  await expectFail(403, 'get_site_article_admin_catalog', {}, 'emp');
  const arts = (await expectOk('get_site_article_admin_catalog', {}, 'admin')).articles;
  assert.ok(arts.length >= 8 && arts[0].archived_at === null && arts.at(-1).archived_at !== null); // 보관된 글이 맨 뒤
  assert.ok(arts.some((a) => a.service_key === 'storage') && typeof arts[0].is_active === 'boolean');
  const art = (over) => ({ title: '새 글', content_html: '<p>안녕</p>', ...over });
  await expectFail(403, 'manage_site_article', { p_article: art() }, 'emp');
  await expectFail(400, 'manage_site_article', { p_article: art({ content_html: '<script>alert(1)</script>' }) }, 'admin');
  await expectFail(400, 'manage_site_article', { p_article: art({ content_html: '<p onclick="x()">a</p>' }) }, 'admin');
  await expectFail(400, 'manage_site_article', { p_article: art({ content_html: '<a href="javascript:alert(1)">a</a>' }) }, 'admin');
  await expectFail(400, 'manage_site_article', { p_article: art({ thumbnail_url: 'javascript:1' }) }, 'admin');
  await expectFail(400, 'manage_site_article', { p_article: art({ service_key: 'Bad Key' }) }, 'admin');
  await expectFail(400, 'manage_site_article', { p_article: art({ title: '' }) }, 'admin');
  const aid = await expectOk('manage_site_article', { p_article: art({ author: '편집팀', category: '안내', thumbnail_url: up.data.url, published_at: '2026-11-15T00:00:00Z' }) }, 'admin');
  assert.equal((await expectOk('get_public_site_articles')).at(0).id, aid); // 가장 최근 작성일
  await expectOk('manage_site_article', { p_article: art({ id: aid, title: '고친 글', archived: true }) }, 'admin');
  assert.ok(!(await expectOk('get_public_site_articles')).some((a) => a.id === aid)); // 보관하면 공개에서 사라진다
  await expectFail(404, 'manage_site_article', { p_article: art({ id: 'e0000000-0000-4000-8000-0000000000ff' }) }, 'admin');
  await expectFail(403, 'delete_site_article', { p_id: aid }, 'emp');
  await expectOk('delete_site_article', { p_id: aid }, 'admin');
  await expectFail(404, 'delete_site_article', { p_id: aid }, 'admin');
  ok('site articles 관리: 권한·HTML/썸네일 검사·보관·삭제');

  await expectFail(403, 'get_popup_admin_catalog', {}, 'emp');
  assert.ok(Array.isArray((await expectOk('get_popup_admin_catalog', {}, 'admin')).documents[0].targets));
  await expectFail(403, 'manage_popup_document', { p_document: { title: 't', content_html: '<p>x</p>', targets: ['public_home'] } }, 'emp');
  await expectFail(400, 'manage_popup_document', { p_document: { title: 't', content_html: '<p>x</p>', targets: ['bogus'] } }, 'admin');
  await expectFail(400, 'manage_popup_document', { p_document: { title: 't', content_html: '<p>x</p>', targets: ['public_home'], starts_at: '2026-01-02T00:00:00Z', ends_at: '2026-01-01T00:00:00Z' } }, 'admin');
  const popId = await expectOk('manage_popup_document', { p_document: { title: '새 팝업', content_html: '<p>x</p>', targets: ['public_all'], size: 'huge' } }, 'admin');
  const popups = (await expectOk('get_popup_admin_catalog', {}, 'admin')).documents;
  assert.equal(popups.find((p) => p.id === popId).size, 'medium'); // 허용 밖 크기는 medium
  assert.ok((await expectOk('get_active_popup_documents', { p_target: 'public_privacy' })).some((p) => p.id === popId)); // public_all 은 모든 공개 화면
  await expectFail(403, 'delete_popup_document', { p_id: popId }, 'emp');
  await expectOk('delete_popup_document', { p_id: popId }, 'admin');
  await expectFail(404, 'delete_popup_document', { p_id: popId }, 'admin');
  ok('popup 문서 관리');

  // ---------------- 출퇴근 ----------------
  await expectFail(403, 'punch_in', {}, 'pending');
  await expectFail(401, 'punch_in');
  const pin = await expectOk('punch_in', {}, 'emp');
  assert.equal(pin.profile_id, EMP); assert.equal(pin.checked_out_at, null); assert.match(pin.work_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match((await expectFail(409, 'punch_in', {}, 'emp')).message, /이미/);
  await expectFail(400, 'punch_out', {}, 'admin'); // 출근 전
  const pout = await expectOk('punch_out', {}, 'emp');
  assert.ok(pout.checked_out_at >= pin.checked_in_at);
  await expectFail(409, 'punch_out', {}, 'emp');
  const mine = await expectOk('get_my_attendance', {}, 'emp');
  assert.equal(mine[0].work_date, pin.work_date); assert.equal(typeof mine[0].worked_minutes, 'number');
  const old = await expectOk('get_my_attendance', { p_from: '2026-11-01', p_to: '2026-11-30' }, 'emp');
  assert.deepEqual(old.find((r) => r.work_date === '2026-11-10'), { work_date: '2026-11-10', checked_in_at: '2026-11-10T00:01:00.000Z', checked_out_at: '2026-11-10T09:30:00.000Z', worked_minutes: 569 });
  await expectFail(400, 'get_my_attendance', { p_from: 'yesterday' }, 'emp');
  assert.deepEqual(await expectOk('get_my_attendance', {}, 'admin'), []); // 남의 기록은 보이지 않는다
  await expectFail(403, 'get_member_attendance', {}, 'emp');
  const everyone = await expectOk('get_member_attendance', { p_from: '2026-11-01' }, 'admin');
  assert.ok(everyone.some((r) => r.profile_id === EMP && r.display_name === 'emp' && r.department_name === '[미정] 소속 부서'));
  assert.equal((await expectOk('get_member_attendance', { p_profile_id: ADMIN, p_from: '2026-11-01' }, 'admin')).length, 0);
  // 한 번 적힌 시각은 DB 방아쇠가 어떤 경로로도 못 바꾼다
  fs.writeFileSync('.wrangler/portal-tamper.sql', "UPDATE attendance_records SET checked_in_at='2026-11-10T01:00:00.000Z' WHERE id='90000000-0000-4000-8000-0000000000a1';");
  assert.throws(() => d1('.wrangler/portal-tamper.sql'), /수 없습니다|SQLITE_CONSTRAINT|RAISE|Command failed/);
  ok('출퇴근: 서버 시각·중복 거부·본인 기록만·관리자 조회·변조 방지');

  // ---------------- 구글 기록 / 사용량 ----------------
  await expectFail(403, 'admin_get_google_activity_logs', {}, 'emp');
  const glogs = await expectOk('admin_get_google_activity_logs', { p_limit: 300 }, 'admin');
  assert.deepEqual(glogs.map((l) => [l.kind, l.user_name]), [['event_create', 'admin'], ['doc_create', 'emp']]);
  assert.deepEqual(Object.keys(glogs[0]).sort(), ['created_at', 'id', 'kind', 'title', 'url', 'user_email', 'user_name']);
  const docLogs = await expectOk('get_doc_create_logs', {}, 'emp');
  assert.deepEqual(docLogs.map((l) => l.title), ['[문서] 회의록']); assert.ok(!('user_email' in docLogs[0]));
  await expectFail(403, 'get_doc_create_logs', {}, 'pending');
  ok('google activity logs: 관리자 전체 / 직원은 문서 만들기만');

  await expectFail(403, 'get_admin_system_usage', {}, 'emp');
  const usage = await expectOk('get_admin_system_usage', {}, 'admin');
  assert.deepEqual(Object.keys(usage).sort(), ['activity', 'attachments', 'boards', 'cloudflare', 'content', 'dashboards', 'generated_at', 'members']);
  assert.equal(usage.members.total, 4); assert.equal(usage.members.pending, 1); assert.equal(usage.members.approved, 3);
  assert.equal(usage.content.boards_total, 2); assert.equal(usage.content.posts_published, 3);
  assert.equal(usage.dashboards.widgets_total, 3);
  assert.ok(usage.cloudflare.d1_bytes > 0);
  assert.equal(usage.boards.find((b) => b.slug === 'company-notice').posts, 2);
  assert.equal(usage.attachments.object_count, 0); // 게시판 형식 키가 없다
  ok('get_admin_system_usage: 집계·D1 용량·권한');

  // ---------------- 캘린더 Worker 가 D1 세션을 쓴다 ----------------
  const cal = (token) => call('/api/calendar?start=2026-11-01&end=2026-11-30', { method: 'GET', token });
  assert.equal((await cal(undefined)).status, 401);
  assert.equal((await cal('pending')).status, 403);
  assert.equal((await cal('emp')).status, 503); // 승인 회원은 통과 → 캘린더 주소가 설정돼 있지 않음
  assert.equal((await call('/api/docs', { token: 'emp', body: {} })).status, 503); // 구글 연동 설정 없음(승인 확인은 통과)
  assert.equal((await call('/api/docs', { token: 'pending', body: {} })).status, 403);
  ok('calendar/docs Worker: Supabase 없이 D1 세션으로 승인 확인');

  console.log(`\n통과 ${results.length}개 묶음`);
} catch (e) {
  console.error('실패:', e?.message || e);
  if (e?.stack) console.error(e.stack.split('\n').slice(0, 4).join('\n'));
  process.exitCode = 1;
} finally {
  if (server && !process.env.KEEP) {
    try { execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: 'ignore' }); } catch { try { server.kill(); } catch { /* 이미 종료 */ } }
  }
}
