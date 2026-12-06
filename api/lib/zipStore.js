// 압축 없는(store) ZIP 만들기 — 메일 내보내기(.eml 여러 개)용. 파일 이름은 UTF-8.
const enc = new TextEncoder();
let table;
function crc32(bytes) {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i += 1) c = table[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function dosTime(d = new Date()) {
  const k = new Date(d.getTime() + 9 * 3600_000);
  return {
    time: (k.getUTCHours() << 11) | (k.getUTCMinutes() << 5) | Math.floor(k.getUTCSeconds() / 2),
    date: ((k.getUTCFullYear() - 1980) << 9) | ((k.getUTCMonth() + 1) << 5) | k.getUTCDate(),
  };
}

// files: [{ name, bytes, date? }] → Uint8Array
export function makeZip(files) {
  const parts = []; const central = []; let offset = 0;
  const used = new Set();
  for (const f of files) {
    let name = String(f.name || 'file').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 150);
    let n = 2; const base = name.replace(/(\.[^.]*)?$/, ''); const ext = (name.match(/\.[^.]*$/) || [''])[0];
    while (used.has(name.toLowerCase())) name = `${base} (${n++})${ext}`;
    used.add(name.toLowerCase());
    const nameBytes = enc.encode(name);
    const data = f.bytes;
    const crc = crc32(data);
    const { time, date } = dosTime(f.date);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
    local.setUint16(10, time, true); local.setUint16(12, date, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, nameBytes.length, true); local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true); cen.setUint16(10, 0, true);
    cen.setUint16(12, time, true); cen.setUint16(14, date, true); cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, nameBytes.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}
