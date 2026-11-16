// 물류동향: 물류 전문지 RSS 를 하루 몇 번 읽어 D1 에 쌓고, 소식·정보 페이지에 최신 글을 보여 준다.
//  - 저장하는 것: 제목, 날짜, 원문 링크, 출처, 주제, AI 가 새로 쓴 두 문장 요약. 기사 본문·사진은 저장하지 않는다.
//  - 요약은 원문 문장을 옮기지 않도록 지시하고, 원문과 20자 넘게 겹치면 버린다(저작권: 승낙 없는 복제·변형 금지 약관).
//  - 사진은 주제별로 우리가 준비한 무료 사진(/images/news-topics/<topic>.webp, Unsplash 라이선스)을 쓴다.
import { all, first, run, uuid, nowIso, placeholders } from './db.js';

export const FEEDS = [
  { key: 'klnews', name: '물류신문', url: 'https://www.klnews.co.kr/rss/allArticle.xml' },
  { key: 'cargonews', name: '카고뉴스', url: 'http://www.cargonews.co.kr/rss/allArticle.xml' },
];
export const NEWS_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const PER_FEED = 15; // 피드마다 최신 몇 건을 살펴볼지
const PER_RUN = 8; // 한 번 실행에 새로 요약할 최대 건수(AI 사용량·실행 시간 제한)
const KEEP = 120; // 보관 건수. 넘으면 오래된 것부터 지운다.

// 주제 분류: 앞에서부터 먼저 맞는 것. 사진 고르기에 쓴다.
const TOPICS = [
  ['policy', /정부|국토부|국토교통부|해수부|해양수산부|산업부|정책|법안|개정안|규제|국회|장관|지자체|공공/],
  ['air', /항공|공항|화물기|여객기/],
  ['port', /항만|해운|선사|컨테이너|부산항|인천항|해상|선박|해양|HMM|운임지수|SCFI/i],
  ['delivery', /택배|배송|라스트마일|퀵|배달|쿠팡|이커머스|당일|새벽/],
  ['warehouse', /물류센터|창고|풀필먼트|WMS|자동화|로봇|냉동|냉장|콜드체인/i],
  ['road', /화물차|트럭|화물운송|운송사|도로|화물연대|철도|육상|운전/],
];
export const topicOf = (text) => TOPICS.find(([, re]) => re.test(text))?.[0] ?? 'general';

const decode = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();

// "2026-11-16 15:35:02"(한국 시각, 시간대 없음) 또는 RFC 822 날짜 → ISO
export function parseDate(value) {
  const s = decode(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  const d = m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}+09:00`) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function parseRss(xml) {
  return String(xml).split(/<item[\s>]/).slice(1).map((chunk) => {
    const tag = (name) => (chunk.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)) || [])[1];
    return { title: decode(tag('title')), link: decode(tag('link')), description: decode(tag('description')), published_at: parseDate(tag('pubDate')) };
  }).filter((item) => item.title && /^https?:\/\//.test(item.link) && item.published_at);
}

// 요약 결과: 문자열(성공) / ''(만들었지만 버림: 너무 짧거나 원문을 옮김, 다시 시도하지 않음) / null(AI 오류, 다음 실행에서 다시).
// 원문과 n 글자 넘게 그대로 겹치면 '옮겨 쓴 것'으로 본다.
export function copiesSource(summary, source, n = 20) {
  const s = summary.replace(/\s+/g, ' ');
  const src = source.replace(/\s+/g, ' ');
  for (let i = 0; i + n <= s.length; i += 1) if (src.includes(s.slice(i, i + n))) return true;
  return false;
}

export async function summarize(env, item) {
  if (!env.AI) return null;
  const lead = item.description.slice(0, 600);
  try {
    const res = await env.AI.run(NEWS_MODEL, {
      messages: [
        { role: 'system', content: '너는 물류 회사 홈페이지의 뉴스 편집자다. 기사 제목과 앞부분을 읽고 핵심을 한국어 두 문장, 합쳐 110자 안팎으로 요약한다. 원문 문장이나 표현을 그대로 옮기지 말고 너의 말로 새로 쓴다. 기사에 없는 숫자나 사실은 절대 덧붙이지 않는다. 추측·의견·과장·인용부호는 쓰지 않는다. 모든 문장은 반드시 "~했습니다", "~입니다", "~할 계획입니다"처럼 습니다체로 끝낸다("~했다", "~이다" 금지). 요약 문장만 출력한다. 예: 한 택배사가 연말 물량에 대비해 분류 인력을 늘렸습니다. 성수기 배송 지연을 줄이려는 조치입니다.' },
        { role: 'user', content: `제목: ${item.title}\n앞부분: ${lead}` },
      ],
      max_tokens: 220,
      temperature: 0.4,
    });
    const text = String(res?.response ?? '').replace(/^["'“”\s]+|["'“”\s]+$/g, '').replace(/\s+/g, ' ').trim();
    if (!text || text.length < 20) return '';
    const clipped = [...text].slice(0, 180).join('');
    return copiesSource(clipped, `${item.title} ${item.description}`) ? '' : clipped;
  } catch (error) {
    console.error('logistics news summarize failed', error?.message || error);
    return null;
  }
}

// cron 에서 부른다. 피드마다 최신 글을 읽고 새 글만 요약해 넣는다.
export async function collectLogisticsNews(env, { feeds = FEEDS, fetcher = fetch } = {}) {
  const fresh = [];
  for (const feed of feeds) {
    try {
      const res = await fetcher(feed.url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; jeakyung-news/1.0; +https://jeakyung.com)' } });
      if (!res.ok) throw new Error(`http_${res.status}`);
      for (const item of parseRss(await res.text()).slice(0, PER_FEED)) fresh.push({ ...item, feed });
    } catch (error) {
      console.error('logistics news feed failed', feed.key, error?.message || error);
    }
  }
  if (!fresh.length) return { added: 0 };
  const links = fresh.map((i) => i.link);
  // link → 이미 있는 줄. 요약이 NULL(AI 오류)인 줄은 다시 요약한다.
  const known = new Map();
  for (let i = 0; i < links.length; i += 90) {
    const part = links.slice(i, i + 90);
    for (const r of await all(env, `SELECT link, summary FROM logistics_news WHERE link IN (${placeholders(part.length)})`, ...part)) known.set(r.link, r);
  }
  const todo = fresh.filter((i) => !known.has(i.link) || known.get(i.link).summary === null)
    .sort((a, b) => b.published_at.localeCompare(a.published_at))
    .slice(0, PER_RUN);
  let added = 0;
  for (const item of todo) {
    const summary = await summarize(env, item);
    if (known.has(item.link)) {
      if (summary !== null) await run(env, 'UPDATE logistics_news SET summary=? WHERE link=?', summary, item.link);
      continue;
    }
    await run(env,
      `INSERT OR IGNORE INTO logistics_news (id,source_key,source_name,link,title,summary,topic,published_at,fetched_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      uuid(), item.feed.key, item.feed.name, item.link, [...item.title].slice(0, 200).join(''), summary,
      topicOf(`${item.title} ${item.description}`), item.published_at, nowIso());
    added += 1;
  }
  const count = await first(env, 'SELECT COUNT(*) AS n FROM logistics_news');
  if (count.n > KEEP) {
    await run(env, `DELETE FROM logistics_news WHERE id IN (SELECT id FROM logistics_news ORDER BY published_at ASC LIMIT ?)`, count.n - KEEP);
  }
  return { added };
}

export async function listLogisticsNews(env, limit = 10) {
  const n = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 30);
  const rows = await all(env,
    'SELECT id, source_name, link, title, summary, topic, published_at FROM logistics_news WHERE hidden=0 ORDER BY published_at DESC LIMIT ?', n);
  return rows.map((r) => ({ ...r, summary: r.summary || null, image: `/images/news-topics/${r.topic}.webp` }));
}

// GET /api/public/logistics-news?limit=10
export async function handleLogisticsNews(request, env) {
  const url = new URL(request.url);
  try {
    const items = await listLogisticsNews(env, url.searchParams.get('limit') ?? 10);
    return new Response(JSON.stringify({ items }), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
    });
  } catch (error) {
    console.error('logistics news list failed', error?.message || error);
    return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
}
