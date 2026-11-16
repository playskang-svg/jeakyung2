import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { createEnv } from '../api/test/d1shim.mjs';
import { handleInquiry, handleInquiryStatus, purgeOldInquiries } from './handler.js';

const migration = fileURLToPath(new URL('../d1/migrations/0502_inquiries.sql', import.meta.url));
const CONFIG = { SOLAPI_API_KEY: 'key', SOLAPI_API_SECRET: 'secret', SMS_FROM: '02-930-2266', SMS_TO: '010-5516-0301' };
const good = { name: '홍길동', phone: '010-1234-5678', message: '3PL 견적을 문의드립니다.', consent: true, website: '' };

const post = (body, headers = {}) => new Request('https://jeakyung.com/api/inquiry', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4', ...headers },
  body: JSON.stringify(body),
});
const mkEnv = (extra = CONFIG) => ({ ...createEnv([migration]), ...extra });
const rows = (env) => env.sqlite.prepare('SELECT * FROM inquiries').all();

function stubFetch(status = 200, payload = {}) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(payload), { status }); };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('설정이 없으면 status 는 available:false, 접수는 503', async () => {
  const env = mkEnv({});
  assert.deepEqual(await handleInquiryStatus(new Request('https://x/api/inquiry/status'), env).json(), { available: false });
  assert.equal((await handleInquiry(post(good), env)).status, 503);
  assert.equal(rows(env).length, 0);
  const ready = mkEnv();
  assert.deepEqual(await handleInquiryStatus(new Request('https://x/api/inquiry/status'), ready).json(), { available: true });
});

test('정상 접수: 저장하고 솔라피로 담당자 번호에 문자를 보낸다', async () => {
  const env = mkEnv();
  const fake = stubFetch(200, { groupId: 'g' });
  try {
    const res = await handleInquiry(post(good), env);
    assert.equal(res.status, 200);
    assert.equal(fake.calls.length, 1);
    const { url, init } = fake.calls[0];
    assert.equal(url, 'https://api.solapi.com/messages/v4/send');
    assert.match(init.headers.Authorization, /^HMAC-SHA256 apiKey=key, date=.+, salt=\w{32}, signature=[0-9a-f]{64}$/);
    const sent = JSON.parse(init.body).message;
    assert.equal(sent.to, '01055160301');
    assert.equal(sent.from, '029302266');
    assert.match(sent.text, /홍길동/);
    assert.match(sent.text, /01012345678/);
    assert.match(sent.text, /3PL 견적/);
    const [row] = rows(env);
    assert.equal(row.sms_status, 'sent');
    assert.equal(row.phone, '01012345678');
    assert.equal(row.ip_hash.length, 64);
    assert.ok(!JSON.stringify(row).includes('1.2.3.4'), '원 IP 는 저장하지 않는다');
  } finally { fake.restore(); }
});

test('입력 검증: 동의 없음·이름·연락처·내용 길이', async () => {
  const env = mkEnv();
  const fake = stubFetch();
  try {
    const cases = [
      [{ ...good, consent: false }, 'consent_required'],
      [{ ...good, consent: 'true' }, 'consent_required'],
      [{ ...good, name: '  ' }, 'invalid_name'],
      [{ ...good, phone: '12345' }, 'invalid_phone'],
      [{ ...good, phone: '+82 10 1234 5678' }, 'invalid_phone'],
      [{ ...good, message: '짧음' }, 'invalid_message'],
      [{ ...good, message: 'ㅇ'.repeat(501) }, 'invalid_message'],
    ];
    for (const [body, error] of cases) {
      const res = await handleInquiry(post(body), env);
      assert.equal(res.status, 400, error);
      assert.equal((await res.json()).error, error);
    }
    assert.equal(fake.calls.length, 0);
    assert.equal(rows(env).length, 0);
  } finally { fake.restore(); }
});

test('함정 칸이 차 있으면 성공처럼 답하되 저장·발송하지 않는다', async () => {
  const env = mkEnv();
  const fake = stubFetch();
  try {
    const res = await handleInquiry(post({ ...good, website: 'http://spam' }), env);
    assert.equal(res.status, 200);
    assert.equal(fake.calls.length, 0);
    assert.equal(rows(env).length, 0);
  } finally { fake.restore(); }
});

test('다른 사이트에서 보낸 요청(Origin 불일치)은 403', async () => {
  const env = mkEnv();
  const fake = stubFetch();
  try {
    assert.equal((await handleInquiry(post(good, { Origin: 'https://evil.example' }), env)).status, 403);
    assert.equal((await handleInquiry(post(good, { Origin: 'https://jeakyung.com' }), env)).status, 200);
  } finally { fake.restore(); }
});

test('같은 IP 는 한 시간에 3건까지, 4번째는 429', async () => {
  const env = mkEnv();
  const fake = stubFetch();
  try {
    for (let i = 0; i < 3; i += 1) assert.equal((await handleInquiry(post(good), env)).status, 200);
    assert.equal((await handleInquiry(post(good), env)).status, 429);
    assert.equal((await handleInquiry(post(good, { 'CF-Connecting-IP': '9.9.9.9' }), env)).status, 200);
    assert.equal(rows(env).length, 4);
  } finally { fake.restore(); }
});

test('문자 발송이 실패하면 502, 접수 기록은 failed 로 남는다', async () => {
  const env = mkEnv();
  const fake = stubFetch(401, { errorCode: 'InvalidApiKey' });
  try {
    const res = await handleInquiry(post(good), env);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error, 'sms_failed');
    const [row] = rows(env);
    assert.equal(row.sms_status, 'failed');
    assert.equal(row.sms_error, 'solapi_401_InvalidApiKey');
  } finally { fake.restore(); }
});

test('보유 기간(6개월)이 지난 접수만 지운다', async () => {
  const env = mkEnv();
  const insert = env.sqlite.prepare("INSERT INTO inquiries (id,name,phone,message,created_at) VALUES (?,?,?,?,?)");
  insert.run('old', 'a', '01011112222', '오래된 문의입니다', new Date(Date.now() - 200 * 86_400_000).toISOString());
  insert.run('new', 'b', '01011112222', '최근 문의입니다', new Date(Date.now() - 10 * 86_400_000).toISOString());
  await purgeOldInquiries(env);
  assert.deepEqual(rows(env).map((r) => r.id), ['new']);
});
