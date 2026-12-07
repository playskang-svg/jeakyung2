// 홈페이지 게시판 글: 슬러그 자동 생성·중복 처리·SEO 항목 저장, 공개 조회(슬러그). 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv } from './d1shim.mjs';
import { getRpc } from '../lib/rpc.js';
import { register as registerPortal } from '../routes/portal.js';
import { slugify } from '../routes/portal-content.js';
import { getPublicArticleBySlug, listPublicArticles } from '../lib/publicSite.js';
import { boardHeadExtras, boardArticleSsr, llmsTxt } from '../../boardSeo.js';

registerPortal({ add() {} });
const root = new URL('../../d1/migrations/', import.meta.url);
const env = createEnv(['0001_core.sql', '0010_identity.sql', '0100_boards.sql', '0300_portal.sql', '0501_site_article_pin.sql', '0513_site_article_seo.sql'].map((f) => new URL(f, root)));
const exec = (sql, ...a) => env.sqlite.prepare(sql).run(...a);
const admin = 'e0000000-0000-4000-8000-000000000001';
exec('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)', admin, 'a@x.kr', 'x');
exec('INSERT INTO profiles (id,name,email,membership_status) VALUES (?,?,?,?)', admin, '관리자', 'a@x.kr', 'approved');
exec('INSERT INTO user_role_assignments (user_id,role_code) VALUES (?,?)', admin, 'admin');
const ctx = { env, params: {}, query: {}, _user: { id: admin }, user: async () => ({ id: admin }), request: new Request('http://x/', { method: 'POST' }), body: async () => ({}) };
const save = (article) => getRpc('manage_site_article')(ctx, { p_article: article });
const past = new Date(Date.now() - 60_000).toISOString();

test('slugify: 한글·영문·숫자만 남기고 하이픈으로 잇는다', () => {
  assert.equal(slugify('2026년 3PL 물류대행, 비용은 얼마?'), '2026년-3pl-물류대행-비용은-얼마');
  assert.equal(slugify('  ---  '), '');
});

test('게시판 글: 슬러그 자동·중복 -2·SEO 항목·구조화 데이터', async () => {
  const base = { service_key: 'board', content_html: '<p>본문 내용입니다.</p>', published_at: past, summary: '요약 한 줄' };
  const id1 = await save({ ...base, title: '물류대행 비용 안내', keywords: '물류대행, 3PL ,비용', seo_title: '물류대행 비용 정리', meta_description: '설명', faq: [{ q: '최소 물량은?', a: '월 100건부터입니다.' }, { q: '', a: '빈 질문은 버림' }] });
  const id2 = await save({ ...base, title: '물류대행 비용 안내' });
  const row1 = env.sqlite.prepare('SELECT slug, keywords, faq_json FROM site_articles WHERE id=?').get(id1);
  const row2 = env.sqlite.prepare('SELECT slug FROM site_articles WHERE id=?').get(id2);
  assert.equal(row1.slug, '물류대행-비용-안내');
  assert.equal(row2.slug, '물류대행-비용-안내-2');
  assert.equal(row1.keywords, '물류대행, 3PL, 비용');
  assert.equal(JSON.parse(row1.faq_json).length, 1);
  await assert.rejects(save({ ...base, title: 'x', slug: '!!!' }), /슬러그/);
  // 수정해도 슬러그는 유지
  await save({ ...base, id: id1, title: '제목을 바꿔도', slug: '', keywords: '물류대행', faq: [{ q: '최소 물량은?', a: '월 100건부터입니다.' }] });
  assert.equal(env.sqlite.prepare('SELECT slug FROM site_articles WHERE id=?').get(id1).slug, '물류대행-비용-안내');

  const art = await getPublicArticleBySlug(env, '물류대행-비용-안내');
  assert.equal(art.id, id1);
  const head = boardHeadExtras(art);
  assert.match(head, /"@type":"BlogPosting"/);
  assert.match(head, /"@type":"FAQPage"/);
  assert.match(head, /board\/%EB%AC%BC/);
  assert.match(boardArticleSsr(art), /핵심 요약/);
  const list = await listPublicArticles(env, { serviceKey: 'board', limit: 10 });
  assert.equal(list.length, 2);
  assert.ok(list.every((a) => a.slug));
  assert.match(llmsTxt(list, []), /## 게시판/);
  // 소식/정보 목록에는 섞이지 않는다
  assert.equal((await listPublicArticles(env, { limit: 10 })).length, 0);
});
