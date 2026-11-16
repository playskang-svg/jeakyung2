// 본문 이미지 판별·크기 읽기. edge function board-image-upload 의 순수 바이트 파서를 그대로 옮겼다.
// 이미지 라이브러리(WASM/네이티브) 없이 헤더만 읽으므로 무료 플랜 CPU 한도에 부담이 없다.
export const MIME_BY_FORMAT = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
export const EXTENSION_BY_FORMAT = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' };
export const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_PIXELS = 40_000_000;

const ascii = (bytes, from, to) => String.fromCharCode(...bytes.slice(from, to));
const u16be = (b, o) => (b[o] << 8) | b[o + 1];
const u32be = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const u16le = (b, o) => b[o] | (b[o + 1] << 8);

export function detectFormat(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (bytes.length >= 6) {
    const sig = ascii(bytes, 0, 6);
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'gif';
  }
  return null;
}

function jpegDims(b) {
  let o = 2;
  while (o < b.length - 8) {
    if (b[o] !== 0xff) { o += 1; continue; }
    const m = b[o + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
    if (m === 0xd9) break;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: u16be(b, o + 5), width: u16be(b, o + 7) };
    const segment = u16be(b, o + 2);
    if (segment < 2) break;
    o += 2 + segment;
  }
  return null;
}

function webpDims(b) {
  if (b.length < 30) return null;
  const cc = ascii(b, 12, 16);
  if (cc === 'VP8X') return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
  if (cc === 'VP8L' && b[20] === 0x2f) {
    const [b0, b1, b2, b3] = [b[21], b[22], b[23], b[24]];
    return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
  }
  if (cc === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
  }
  return null;
}

// 읽지 못하면 null.
export function readDimensions(format, bytes) {
  const d = format === 'png' ? (bytes.length >= 24 ? { width: u32be(bytes, 16), height: u32be(bytes, 20) } : null)
    : format === 'gif' ? (bytes.length >= 10 ? { width: u16le(bytes, 6), height: u16le(bytes, 8) } : null)
      : format === 'jpeg' ? jpegDims(bytes) : webpDims(bytes);
  return d && d.width && d.height ? d : null;
}
