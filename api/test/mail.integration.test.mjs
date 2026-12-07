// 쪽지함(쪽지): 보내기·받은함·보낸함·읽음·알림·답장·지우기·첨부 권한·정리. 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv } from './d1shim.mjs';
import { getRpc } from '../lib/rpc.js';
import { createRouter } from '../lib/router.js';
import { purgeOldMail } from '../lib/mailFiles.js';
import { register } from '../routes/mail.js';

const root = new URL('../../d1/migrations/', import.meta.url);
const env = createEnv(['0001_core.sql', '0010_identity.sql', '0506_mailbox.sql'].map((f) => new URL(f, root)));
// 상단 알림 테이블(0200 전자결재 마이그레이션에 있다)만 같은 모양으로 만든다.
env.sqlite.exec(`CREATE TABLE groupware_notifications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, notification_type TEXT NOT NULL, title TEXT NOT NULL,
  message TEXT NOT NULL, route TEXT, related_entity_type TEXT, related_entity_id TEXT, read_at TEXT, created_at TEXT)`);
const pushes = [];
env.PRESENCE_HUB = { idFromName: () => 'x', get: () => ({ fetch: async (_u, init) => { pushes.push(JSON.parse(init.body)); return Response.json({ delivered: 1 }); } }) };
const exec = (sql, ...a) => env.sqlite.prepare(sql).run(...a);
const one = (sql, ...a) => env.sqlite.prepare(sql).get(...a);
const ids = { me: 'b0000000-0000-4000-8000-000000000001', you: 'b0000000-0000-4000-8000-000000000002', third: 'b0000000-0000-4000-8000-000000000003', outsider: 'b0000000-0000-4000-8000-000000000005', pending: 'b0000000-0000-4000-8000-000000000004' };
for (const [name, id] of Object.entries(ids)) {
  exec('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)', id, `${name}@x.kr`, 'x');
  exec('INSERT INTO profiles (id,name,email,membership_status) VALUES (?,?,?,?)', id, `이름-${name}`, `${name}@x.kr`, name === 'pending' ? 'pending' : 'approved');
  if (name !== 'pending') exec('INSERT INTO user_role_assignments (user_id,role_code) VALUES (?,?)', id, 'employee');
}
const router = createRouter();
register(router);

const waited = [];
const ctxOf = (who, request, query = {}) => ({
  env, params: {}, query, _user: { id: ids[who] }, user: async () => ({ id: ids[who] }),
  request, body: async () => ({}), execCtx: { waitUntil: (p) => waited.push(p) },
});
const rpc = (who, name, params = {}) => getRpc(name)(ctxOf(who, new Request('http://x/')), params);
const doc = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
function send(who, { subject = '제목', body = doc('본문입니다'), to = [], parent = null, files = [] } = {}) {
  const form = new FormData();
  form.set('subject', subject);
  form.set('body', JSON.stringify(body));
  form.set('recipients', JSON.stringify(to.map((n) => ids[n] ?? n)));
  if (parent) form.set('parent_id', parent);
  for (const f of files) form.append('files', f);
  return router.match('POST', '/api/gw/mail/send').handler(ctxOf(who, new Request('http://x/api/gw/mail/send', { method: 'POST', body: form })));
}
const download = (who, id) => router.match('GET', '/api/gw/mail/file').handler(ctxOf(who, new Request('http://x/api/gw/mail/file'), { id }));
const fails = (promise, message) => assert.rejects(promise, (e) => e.message === message, `expected ${message}`);

let first;

test('쪽지를 보내면 받는 사람마다 받은함·상단 알림에 생기고 바로 알린다', async () => {
  pushes.length = 0;
  first = await send('me', { subject: '11월 배차 일정 공유', to: ['you', 'third', 'you', 'me'], files: [new File(['xlsx'], '배차표.xlsx'), new File([Uint8Array.from([1, 2])], '현장.png')] });
  assert.ok(first.id);
  assert.equal(one('SELECT count(*) AS n FROM mail_recipients WHERE message_id=?', first.id).n, 2, '중복·나 자신은 빠진다');
  const inbox = await rpc('you', 'mail_list', { p_box: 'inbox' });
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].subject, '11월 배차 일정 공유');
  assert.equal(inbox[0].sender_name, '이름-me');
  assert.equal(inbox[0].read_at, null);
  assert.equal(inbox[0].attachment_count, 2);
  assert.equal(inbox[0].preview, '본문입니다');
  assert.equal(await rpc('you', 'mail_unread_count'), 1);
  const notice = one("SELECT * FROM groupware_notifications WHERE user_id=? AND related_entity_type='mail_message'", ids.you);
  assert.equal(notice.route, `/mailbox/${first.id}`);
  assert.equal(notice.title, '새 사내레터 · 이름-me');
  await Promise.all(waited);
  assert.deepEqual(pushes.map((p) => [p.userId, p.table]).sort(), [[ids.third, 'groupware_notifications'], [ids.you, 'groupware_notifications']].sort());
});

test('보낼 수 없는 쪽지: 제목·받는 사람·미승인·본문 사진·첨부 규칙', async () => {
  await fails(send('me', { subject: ' ', to: ['you'] }), '제목을 입력하세요.');
  await fails(send('me', { to: [] }), '받는 사람을 고르세요.');
  await fails(send('me', { to: ['me'] }), '받는 사람을 고르세요.');
  await fails(send('me', { to: ['pending'] }), '받는 사람을 찾을 수 없습니다.');
  await fails(send('pending', { to: ['you'] }), '승인된 직원만 사용할 수 있습니다.');
  const withImage = { type: 'doc', content: [{ type: 'paragraph' }, { type: 'inlineImage', attrs: { attachmentId: 'b0000000-0000-4000-8000-0000000000aa' } }] };
  await fails(send('me', { to: ['you'], body: withImage }), '사진은 본문에 넣지 말고 첨부로 보내 주세요.');
  await fails(send('me', { to: ['you'], files: [new File(['x'], 'run.exe')] }), '이 종류의 파일은 보낼 수 없습니다: run.exe');
  await fails(send('me', { to: ['you'], files: Array.from({ length: 6 }, (_, i) => new File(['x'], `${i}.pdf`)) }), '첨부는 5개까지 보낼 수 있습니다.');
  await fails(send('me', { to: ['you'], files: [new File([], 'a.pdf')] }), '빈 파일은 보낼 수 없습니다.');
});

test('받는 사람이 열면 읽음이 되고 그 쪽지 알림도 읽음, 읽음 여부는 보낸 사람만 본다', async () => {
  const opened = await rpc('you', 'mail_get', { p_id: first.id });
  assert.equal(opened.subject, '11월 배차 일정 공유');
  assert.deepEqual(opened.body, doc('본문입니다'));
  assert.equal(opened.sender.display_name, '이름-me');
  assert.equal(opened.recipients.length, 2, '함께 받은 사람이 보인다');
  assert.ok(opened.recipients.every((r) => r.read_at === undefined), '받는 사람에게는 읽음 여부를 감춘다');
  assert.equal(opened.attachments.length, 2);
  assert.ok(!JSON.stringify(opened).includes('mail/'), '저장 키는 밖으로 나가지 않는다');
  assert.equal(await rpc('you', 'mail_unread_count'), 0);
  assert.ok(one("SELECT read_at FROM groupware_notifications WHERE user_id=? AND related_entity_id=?", ids.you, first.id).read_at);
  assert.equal(one("SELECT read_at FROM groupware_notifications WHERE user_id=? AND related_entity_id=?", ids.third, first.id).read_at, null, '다른 사람 알림은 그대로');

  const mine = await rpc('me', 'mail_get', { p_id: first.id });
  assert.ok(mine.recipients.find((r) => r.user_id === ids.you).read_at);
  assert.equal(mine.recipients.find((r) => r.user_id === ids.third).read_at, null);
  const sent = await rpc('me', 'mail_list', { p_box: 'sent' });
  assert.equal(sent[0].recipient_count, 2);
  assert.equal(sent[0].read_count, 1);
});

test('보낸 사람·받는 사람이 아니면 쪽지와 첨부를 볼 수 없다', async () => {
  await fails(rpc('outsider', 'mail_get', { p_id: first.id }), '레터를 찾을 수 없습니다.');
  const opened = await rpc('third', 'mail_get', { p_id: first.id });
  const xlsx = opened.attachments.find((a) => a.name === '배차표.xlsx');
  await fails(download('outsider', xlsx.id), '파일을 찾을 수 없습니다.');
  const res = await download('third', xlsx.id);
  assert.match(res.headers.get('Content-Disposition'), /^attachment;/);
  const png = opened.attachments.find((a) => a.is_image);
  assert.match((await download('me', png.id)).headers.get('Content-Disposition'), /^inline;/);
});

test('답장(보낸 사람에게만)과 전체 답장, 볼 수 없는 쪽지에는 답장 불가', async () => {
  const reply = await send('you', { subject: 'RE: 11월 배차 일정 공유', to: ['me'], parent: first.id });
  const all = await send('third', { subject: 'RE: 11월 배차 일정 공유', to: ['me', 'you'], parent: first.id });
  assert.equal((await rpc('me', 'mail_get', { p_id: reply.id })).parent_id, first.id);
  assert.equal((await rpc('you', 'mail_list', { p_box: 'inbox' }))[0].id, all.id, '최신 쪽지가 위에');
  await fails(send('outsider', { to: ['me'], parent: first.id }), '레터를 찾을 수 없습니다.');
  const everything = await rpc('you', 'mail_list', { p_box: 'all' });
  assert.deepEqual(everything.slice(0, 3).map((m) => [m.id, m.direction]), [[all.id, 'in'], [reply.id, 'out'], [first.id, 'in']], '전체: 받은·보낸 쪽지를 시간순으로, 방향 표시');
});

test('지우기는 내 사서함에서만, 모두 지우면 정리 작업이 첨부째 지운다', async () => {
  await rpc('you', 'mail_delete', { p_ids: [first.id] });
  assert.ok(!(await rpc('you', 'mail_list', { p_box: 'inbox' })).some((m) => m.id === first.id));
  assert.ok((await rpc('third', 'mail_list', { p_box: 'inbox' })).some((m) => m.id === first.id), '다른 사람 사서함에는 남는다');
  await purgeOldMail(env);
  assert.equal(one('SELECT count(*) AS n FROM mail_messages WHERE id=?', first.id).n, 1);

  const before = env.FILES.objects.size;
  await rpc('third', 'mail_delete', { p_ids: [first.id] });
  await rpc('me', 'mail_delete', { p_ids: [first.id] });
  assert.ok(!(await rpc('me', 'mail_list', { p_box: 'sent' })).some((m) => m.id === first.id));
  await purgeOldMail(env);
  assert.equal(one('SELECT count(*) AS n FROM mail_messages WHERE id=?', first.id).n, 0);
  assert.equal(one('SELECT count(*) AS n FROM mail_attachments WHERE message_id=?', first.id).n, 0);
  assert.equal(env.FILES.objects.size, before - 2, '첨부 2개가 서버에서 지워진다');
});

test('보관 기간(365일)이 지난 쪽지는 지운다', async () => {
  const old = await send('me', { to: ['you'] });
  exec('UPDATE mail_messages SET created_at=? WHERE id=?', new Date(Date.now() - 366 * 86_400_000).toISOString(), old.id);
  await purgeOldMail(env);
  assert.equal(one('SELECT count(*) AS n FROM mail_messages WHERE id=?', old.id).n, 0);
  assert.ok(one('SELECT count(*) AS n FROM mail_messages').n >= 2, '최근 쪽지는 남는다');
});
