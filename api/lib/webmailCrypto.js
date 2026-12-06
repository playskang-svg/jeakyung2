// 웹메일 비밀번호 암호화(AES-GCM 256). 키는 Worker 비밀값에서 HKDF 로 따로 뽑아 쓴다.
//  - WEBMAIL_SECRET 이 있으면 그것, 없으면 APPROVAL_FILE_SECRET(이미 운영 중인 비밀값)에서 용도 이름을 달리해 파생한다.
//  - 비밀번호 원문은 DB·로그·브라우저 어디에도 남기지 않는다. DB 에는 iv+암호문만, 사용자 id 를 추가 인증 데이터로 묶는다.
import { bytesToBase64, base64ToBytes } from './mime.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const keyCache = new Map();

async function key(env) {
  const secret = env.WEBMAIL_SECRET || env.APPROVAL_FILE_SECRET || env.BOARD_FILE_SECRET;
  if (!secret) throw Object.assign(new Error('웹메일 암호화 설정이 없습니다.'), { status: 500, code: 'webmail_key_missing' });
  if (keyCache.has(secret)) return keyCache.get(secret);
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey']);
  const k = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('jeakyung-webmail'), info: enc.encode('webmail-credential-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  keyCache.set(secret, k);
  return k;
}

export async function sealPassword(env, userId, password) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(userId) }, await key(env), enc.encode(password)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return `v1.${bytesToBase64(out)}`;
}

export async function openPassword(env, userId, sealed) {
  const bytes = base64ToBytes(String(sealed || '').replace(/^v1\./, ''));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(userId) }, await key(env), bytes.slice(12));
  return dec.decode(pt);
}
