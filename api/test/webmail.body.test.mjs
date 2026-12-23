import test from 'node:test';
import assert from 'node:assert/strict';
import { LineSocket } from '../lib/mailSocket.js';
import { tokenize } from '../lib/imap.js';
import { parseBodystructure, decodeTransfer, decodeBytes } from '../lib/mime.js';

function makeStream(chunks) {
  let i = 0;
  return {
    readable: new ReadableStream({
      pull(controller) {
        if (i < chunks.length) controller.enqueue(chunks[i++]);
        else controller.close();
      },
    }),
    writable: new WritableStream(),
    close: async () => {},
  };
}

test('LineSocket reads CRLF split across chunks and large literals in O(N)', async () => {
  const enc = new TextEncoder();
  const payload = new Uint8Array(256 * 1024);
  for (let i = 0; i < payload.length; i += 1) payload[i] = i & 255;

  // Split CRLF across chunk boundary: chunk 0 ends with \r, chunk 1 starts with \n
  const chunks = [
    enc.encode('* 1 FETCH (BODY[1.1] {262144}\r'),
    enc.encode('\n'),
  ];
  for (let o = 0; o < payload.length; o += 4096) {
    chunks.push(payload.subarray(o, o + 4096));
  }
  chunks.push(enc.encode(')\r\nW1 OK Fetch completed\r\n'));

  const sock = new LineSocket(makeStream(chunks));
  const l1 = new TextDecoder().decode(await sock.line());
  assert.equal(l1, '* 1 FETCH (BODY[1.1] {262144}');
  const body = await sock.bytes(payload.length);
  assert.equal(body.length, payload.length);
  assert.equal(body[0], 0);
  assert.equal(body[payload.length - 1], 255);
  assert.equal(new TextDecoder().decode(await sock.line()), ')');
  assert.equal(new TextDecoder().decode(await sock.line()), 'W1 OK Fetch completed');
});

test('parseBodystructure extracts nested HTML/plain, inline cid image, and large attachment metadata', () => {
  const rawBs = '(((("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" 120 3 NIL NIL NIL NIL)("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "BASE64" 800 12 NIL NIL NIL NIL) "ALTERNATIVE" ("BOUNDARY" "b1") NIL NIL NIL)("IMAGE" "PNG" ("NAME" "logo.png") "<img1@jk>" NIL "BASE64" 4096 NIL ("INLINE" ("FILENAME" "logo.png")) NIL NIL) "RELATED" ("BOUNDARY" "b2") NIL NIL NIL)("APPLICATION" "PDF" ("NAME*0*" "UTF-8\'\'%EC%A0%95%EC%82%B0" "NAME*1*" "%EC%84%9C.pdf") NIL NIL "BASE64" 12000000 NIL ("ATTACHMENT" ("FILENAME*0*" "UTF-8\'\'%EC%A0%95%EC%82%B0" "FILENAME*1*" "%EC%84%9C.pdf")) NIL NIL) "MIXED" ("BOUNDARY" "b3") NIL NIL NIL)';
  const [bs] = tokenize(rawBs, []);
  const { textParts, attachments } = parseBodystructure(bs);

  assert.equal(textParts.length, 2);
  assert.deepEqual(textParts[0], { id: '1.1.1', type: 'text/plain', charset: 'UTF-8', encoding: 'base64', size: 120 });
  assert.deepEqual(textParts[1], { id: '1.1.2', type: 'text/html', charset: 'UTF-8', encoding: 'base64', size: 800 });

  assert.equal(attachments.length, 2);
  assert.equal(attachments[0].id, '1.2');
  assert.equal(attachments[0].inline, true);
  assert.equal(attachments[0].cid, 'img1@jk');
  assert.equal(attachments[1].id, '2');
  assert.equal(attachments[1].name, '정산서.pdf');
  assert.equal(attachments[1].type, 'application/pdf');
  assert.equal(attachments[1].inline, false);
  assert.equal(attachments[1].size, 9000000);
});

test('parseBodystructure handles single-part text/html message', () => {
  const rawBs = '("TEXT" "HTML" ("CHARSET" "euc-kr") NIL NIL "QUOTED-PRINTABLE" 512 10 NIL NIL NIL NIL)';
  const [bs] = tokenize(rawBs, []);
  const { textParts, attachments } = parseBodystructure(bs);
  assert.equal(textParts.length, 1);
  assert.equal(textParts[0].id, '1');
  assert.equal(textParts[0].type, 'text/html');
  assert.equal(textParts[0].charset, 'euc-kr');
  assert.equal(attachments.length, 0);
});

test('decodeTransfer + decodeBytes decodes base64 Korean HTML part', () => {
  const b64 = Buffer.from('<p>안녕하세요 재경솔루션</p>', 'utf-8').toString('base64');
  const bytes = decodeTransfer(new TextEncoder().encode(b64), 'base64');
  assert.equal(decodeBytes(bytes, 'utf-8'), '<p>안녕하세요 재경솔루션</p>');
});
