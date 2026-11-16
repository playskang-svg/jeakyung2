// 물류동향: RSS 읽기, 주제 분류, AI 요약(원문 옮겨 쓰기 거부), 새 글만 넣기, 공개 목록. 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv } from './d1shim.mjs';
import { parseRss, parseDate, topicOf, copiesSource, collectLogisticsNews, listLogisticsNews, handleLogisticsNews } from '../lib/logisticsNews.js';

const root = new URL('../../d1/migrations/', import.meta.url);
const env = createEnv(['0507_logistics_news.sql'].map((f) => new URL(f, root)));

const rss = (items) => `<?xml version="1.0" encoding="UTF-8"?><rss><channel><title>물류신문</title>${items.map((i) => `
  <item><title><![CDATA[${i.title}]]></title><link>${i.link}</link>
  <description><![CDATA[<p>${i.desc}</p>]]></description><author>기자</author><pubDate>${i.date}</pubDate></item>`).join('')}</channel></rss>`;
const FEED = { key: 'klnews', name: '물류신문', url: 'https://feed.test/rss.xml' };
const items = [
  { title: '부산항 컨테이너 물동량 역대 최대', link: 'https://www.klnews.co.kr/news/articleView.html?idxno=1', desc: '부산항의 올해 컨테이너 처리량이 사상 최대를 기록할 전망이다. 환적 화물이 크게 늘었다.', date: '2026-11-16 15:35:02' },
  { title: '택배업계 연말 성수기 대비 인력 확충', link: 'https://www.klnews.co.kr/news/articleView.html?idxno=2', desc: '주요 택배사들이 연말 물량 증가에 대비해 분류 인력을 늘리고 있다.', date: '2026-11-16 09:00:00' },
];
const fetcher = (body) => async () => new Response(body);

test('RSS: 제목·링크·날짜(한국 시각)·본문 앞부분을 읽는다', () => {
  const parsed = parseRss(rss(items));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, '부산항 컨테이너 물동량 역대 최대');
  assert.equal(parsed[0].published_at, '2026-11-16T06:35:02.000Z');
  assert.ok(!parsed[0].description.includes('<p>'));
  assert.equal(parseDate('Mon, 16 Nov 2026 08:00:00 +0900'), '2026-11-15T23:00:00.000Z');
});

test('주제 분류', () => {
  assert.equal(topicOf('부산항 컨테이너 물동량'), 'port');
  assert.equal(topicOf('택배 성수기'), 'delivery');
  assert.equal(topicOf('인천공항 화물기 증편'), 'air');
  assert.equal(topicOf('국토부 화물차 안전운임 개정안'), 'policy');
  assert.equal(topicOf('물류센터 자동화 투자'), 'warehouse');
  assert.equal(topicOf('화물차 기사 부족'), 'road');
  assert.equal(topicOf('업계 동향'), 'general');
});

test('원문을 20자 넘게 그대로 옮긴 요약은 걸러낸다', () => {
  assert.equal(copiesSource('부산항의 올해 컨테이너 처리량이 사상 최대를 기록할 전망입니다.', items[0].desc), true);
  assert.equal(copiesSource('부산항 물동량이 올해 가장 많을 것으로 보입니다. 환적이 늘어난 덕분입니다.', items[0].desc), false);
});

test('새 글만 요약해 넣고, 같은 글은 다시 넣지 않는다', async () => {
  let calls = 0;
  env.AI = { run: async (_model, input) => {
    calls += 1;
    return { response: !input.messages[1].content.includes('택배업계')
      ? '부산항 물동량이 올해 가장 많을 것으로 보입니다. 환적이 늘어난 덕분입니다.'
      : '부산항의 올해 컨테이너 처리량이 사상 최대를 기록할 전망이다 그대로 옮김' };
  } };
  env.AI.run = env.AI.run.bind(env.AI);
  // 두 번째 글의 요약은 원문을 옮긴 것으로 꾸며 걸러지는지 본다(택배 기사 원문과 겹치게 만든다).
  const second = { ...items[1], desc: '부산항의 올해 컨테이너 처리량이 사상 최대를 기록할 전망이다 그대로 옮김 택배' };
  const first = await collectLogisticsNews(env, { feeds: [FEED], fetcher: fetcher(rss([items[0], second])) });
  assert.equal(first.added, 2);
  assert.equal(calls, 2);
  const again = await collectLogisticsNews(env, { feeds: [FEED], fetcher: fetcher(rss([items[0], second])) });
  assert.equal(again.added, 0, '이미 있는 글은 건너뛴다');
  assert.equal(calls, 2, 'AI 를 다시 부르지 않는다');

  const list = await listLogisticsNews(env, 10);
  assert.equal(list[0].title, '부산항 컨테이너 물동량 역대 최대', '최신순');
  assert.equal(list[0].summary, '부산항 물동량이 올해 가장 많을 것으로 보입니다. 환적이 늘어난 덕분입니다.');
  assert.equal(list[0].image, '/images/news-topics/port.webp');
  assert.equal(list[0].source_name, '물류신문');
  assert.equal(list[1].summary, null, '옮겨 쓴 요약은 보여 주지 않는다');
});

test('AI 오류로 요약이 비면 다음 실행에서 다시 요약한다(옮겨 써서 버린 글은 다시 하지 않는다)', async () => {
  const item = { title: '물류센터 자동화 투자 확대', link: 'https://www.klnews.co.kr/news/articleView.html?idxno=3', desc: '대형 물류센터들이 로봇 도입을 늘리고 있다.', date: '2026-11-17 09:00:00' };
  env.AI = { run: async () => { throw new Error('down'); } };
  await collectLogisticsNews(env, { feeds: [FEED], fetcher: fetcher(rss([item])) });
  assert.equal((await listLogisticsNews(env, 10)).find((r) => r.title === item.title).summary, null);
  let calls = 0;
  env.AI = { run: async () => { calls += 1; return { response: '큰 물류센터들이 로봇 같은 자동화 설비를 더 들이고 있습니다. 투자가 늘어나는 흐름입니다.' }; } };
  await collectLogisticsNews(env, { feeds: [FEED], fetcher: fetcher(rss([item, items[1]])) });
  assert.equal(calls, 1, 'NULL 인 글만 다시, 버린 글(빈 문자열)은 건너뛴다');
  assert.match((await listLogisticsNews(env, 10)).find((r) => r.title === item.title).summary, /자동화/);
  assert.equal(topicOf('CH로빈슨, 포워딩업무에 린AI 도입'), 'general', '영문 AI 를 항공으로 보지 않는다');
});

test('피드가 실패해도 멈추지 않고, 공개 API 는 목록을 돌려준다', async () => {
  const result = await collectLogisticsNews(env, { feeds: [FEED], fetcher: async () => new Response('', { status: 503 }) });
  assert.equal(result.added, 0);
  const res = await handleLogisticsNews(new Request('https://x/api/public/logistics-news?limit=1'), env);
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=600');
  const body = await res.json();
  assert.equal(body.items.length, 1);
  assert.ok(!('description' in body.items[0]), '기사 본문은 내보내지 않는다');
});
