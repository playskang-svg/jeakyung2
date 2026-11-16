// 채팅 첨부 보관: 10일이 지난 첨부를 구글 드라이브로 옮기고 서버(R2)에서 지운다. 실행: node --test api/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv } from './d1shim.mjs';
import { getRpc } from '../lib/rpc.js';
import { createRouter } from '../lib/router.js';
import { archiveChatFiles } from '../lib/chatArchive.js';
import { register } from '../routes/chat.js';

const root = new URL('../../d1/migrations/', import.meta.url);
const env = createEnv(['0001_core.sql', '0010_identity.sql', '0400_realtime.sql', '0503_chat_attachments.sql', '0504_chat_drive_archive.sql', '0505_chat_rooms.sql'].map((f) => new URL(f, root)));
env.sqlite.exec('CREATE TABLE internal_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')))');
env.PRESENCE_HUB = { idFromName: () => 'x', get: () => ({ fetch: async () => new Response('{}') }) };
const exec = (sql, ...a) => env.sqlite.prepare(sql).run(...a);
const ids = { me: 'a0000000-0000-4000-8000-000000000001', you: 'a0000000-0000-4000-8000-000000000002' };
exec('INSERT INTO users (id,email,password_hash) VALUES (?,?,?),(?,?,?)', ids.me, 'me@x.kr', 'x', ids.you, 'you@x.kr', 'x');
exec('INSERT INTO profiles (id,name,full_name,email,membership_status) VALUES (?,?,?,?,?),(?,?,?,?,?)', ids.me, '김', '김동현', 'me@x.kr', 'approved', ids.you, '강', '강석기', 'you@x.kr', 'approved');
exec('INSERT INTO user_role_assignments (user_id,role_code) VALUES (?,?),(?,?)', ids.me, 'employee', ids.you, 'employee');
env.GOOGLE_OAUTH = JSON.stringify({ id: 'cid', secret: 'sec', refresh: 'ref' });
const router = createRouter();
register(router); // chat_* rpc 와 /chat/file 경로를 등록한다
const ROOM = 'r1';
exec("INSERT INTO chat_rooms (id,kind,direct_key,created_at) VALUES (?, 'direct', ?, ?)", ROOM, `${ids.me}:${ids.you}`, new Date().toISOString());
exec('INSERT INTO chat_room_members (room_id,user_id,joined_at,last_read_at) VALUES (?,?,?,?),(?,?,?,?)', ROOM, ids.me, '2000', '2000', ROOM, ids.you, '2000', '2000');

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
let seq = 0;
async function addFile(daysOld, name = '견적서.pdf', type = 'application/pdf') {
  const id = `m${++seq}`;
  const key = `chat/${id}`;
  await env.FILES.put(key, new TextEncoder().encode('data-' + id));
  exec('INSERT INTO chat_messages (id,room_id,sender_id,content,created_at,attachment_key,attachment_name,attachment_type,attachment_size) VALUES (?,?,?,?,?,?,?,?,9)',
    id, ROOM, ids.me, name, daysAgo(daysOld), key, name, type);
  return { id, key };
}
const row = (id) => env.sqlite.prepare('SELECT * FROM chat_messages WHERE id=?').get(id);

function stubGoogle({ uploadStatus = [200] } = {}) {
  const calls = [];
  const original = globalThis.fetch;
  let folders = 0;
  const statuses = [...uploadStatus];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.includes('oauth2.googleapis.com/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
    if (u.includes('/upload/drive/v3/files')) {
      const status = statuses.length > 1 ? statuses.shift() : statuses[0];
      return status === 200 ? Response.json({ id: `file-${calls.length}`, webViewLink: `https://drive.google.com/file/d/file-${calls.length}/view` }) : new Response('{}', { status });
    }
    if (u.includes('/drive/v3/files')) { folders += 1; return Response.json({ id: `folder-${folders}` }); }
    throw new Error(`unexpected fetch ${u}`);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('구글 연결이 없으면 아무것도 하지 않는다', async () => {
  const a = await addFile(20);
  const result = await archiveChatFiles({ ...env, GOOGLE_OAUTH: undefined });
  assert.equal(result.skipped, 'google_not_configured');
  assert.equal(row(a.id).attachment_key, a.key);
  assert.ok(env.FILES.objects.has(a.key));
  exec('DELETE FROM chat_messages WHERE id=?', a.id); // 다음 시험에 섞이지 않게 치운다
  env.FILES.objects.delete(a.key);
});

test('10일이 지난 첨부만 드라이브로 옮기고 서버에서 지운다', async () => {
  const old = await addFile(11, '현장사진.png', 'image/png');
  const fresh = await addFile(3, '최근파일.pdf');
  const fake = stubGoogle();
  try {
    const result = await archiveChatFiles(env);
    assert.equal(result.archived, 1);
    const moved = row(old.id);
    assert.equal(moved.attachment_key, null, '서버 파일 연결이 끊긴다');
    assert.match(moved.drive_file_id, /^file-/);
    assert.match(moved.drive_url, /^https:\/\/drive\.google\.com\//);
    assert.equal(moved.attachment_name, '현장사진.png', '이름은 채팅에 계속 보인다');
    assert.ok(!env.FILES.objects.has(old.key), '서버(R2)에서 지워진다');
    assert.equal(row(fresh.id).attachment_key, fresh.key, '10일 안 된 파일은 그대로');
    assert.ok(env.FILES.objects.has(fresh.key));

    const upload = fake.calls.find((c) => c.url.includes('/upload/drive/v3/files'));
    assert.match(upload.init.headers.Authorization, /^Bearer tok$/);
    const text = await new Response(upload.init.body).text();
    assert.match(text, /"parents":\["folder-1"\]/);
    assert.match(text, new RegExp(`"name":"${daysAgo(11).slice(0, 10)} 김동현→강석기 현장사진.png"`));
    assert.equal(env.sqlite.prepare("SELECT value FROM internal_secrets WHERE key='chat_drive_folder_id'").get().value, 'folder-1');
  } finally { fake.restore(); }
});

test('두 번째 실행은 폴더를 다시 만들지 않는다', async () => {
  const a = await addFile(15);
  const fake = stubGoogle();
  try {
    await archiveChatFiles(env);
    assert.equal(fake.calls.filter((c) => /\/drive\/v3\/files\?fields=id$/.test(c.url)).length, 0, '폴더 만들기 호출 없음');
    assert.equal(row(a.id).attachment_key, null);
  } finally { fake.restore(); }
});

test('드라이브 업로드가 실패하면 서버 파일을 지우지 않는다(내일 다시)', async () => {
  const a = await addFile(12);
  const fake = stubGoogle({ uploadStatus: [500] });
  try {
    const result = await archiveChatFiles(env);
    assert.equal(result.archived, 0);
    assert.equal(row(a.id).attachment_key, a.key);
    assert.equal(row(a.id).drive_url, null);
    assert.ok(env.FILES.objects.has(a.key), '서버 파일이 남아 있다');
  } finally { fake.restore(); }
  const retry = stubGoogle();
  try {
    assert.equal((await archiveChatFiles(env)).archived, 1, '다음 실행에서 성공한다');
    assert.ok(!env.FILES.objects.has(a.key));
  } finally { retry.restore(); }
});

test('폴더가 지워졌으면(404) 새로 만들고 다시 올린다', async () => {
  const a = await addFile(13);
  const fake = stubGoogle({ uploadStatus: [404, 200] });
  try {
    assert.equal((await archiveChatFiles(env)).archived, 1);
    assert.equal(env.sqlite.prepare("SELECT value FROM internal_secrets WHERE key='chat_drive_folder_id'").get().value, 'folder-1');
    assert.match(row(a.id).drive_file_id, /^file-/);
  } finally { fake.restore(); }
});

test('옮겨진 첨부: 채팅에는 드라이브 주소로 보이고, 서버에서 받으려 하면 안내(410)', async () => {
  const moved = env.sqlite.prepare('SELECT id FROM chat_messages WHERE drive_url IS NOT NULL LIMIT 1').get();
  const ctx = (request, query = {}) => ({ env, params: {}, query, _user: { id: ids.you }, user: async () => ({ id: ids.you }), request, body: async () => ({}), execCtx: { waitUntil() {} } });
  const history = await getRpc('chat_get_history')(ctx(new Request('http://x/')), { p_room_id: ROOM });
  const msg = history.find((m) => m.id === moved.id);
  assert.equal(msg.attachment.archived, true);
  assert.match(msg.attachment.drive_url, /^https:\/\/drive\.google\.com\//);
  assert.ok(!('drive_file_id' in msg) && !('attachment_key' in msg));

  await assert.rejects(
    router.match('GET', '/api/gw/chat/file').handler(ctx(new Request('http://x/api/gw/chat/file'), { id: moved.id })),
    (e) => e.status === 410 && e.code === 'file_archived',
  );
});
