// 주소록 가져오기·내보내기 형식: vCard(.vcf, 기존 웹메일·아웃룩·휴대폰) / CSV(엑셀·아웃룩·구글).
const unescapeV = (s) => String(s || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
const escapeV = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');

function qpDecode(s) {
  const bytes = [];
  const src = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === '=' && /^[0-9A-F]{2}$/i.test(src.slice(i + 1, i + 3))) { bytes.push(parseInt(src.slice(i + 1, i + 3), 16)); i += 2; }
    else bytes.push(src.charCodeAt(i) & 255);
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)); } catch { return new TextDecoder('euc-kr').decode(new Uint8Array(bytes)); }
}

// → [{name,email,company,department,title,phone,mobile,memo,group}]
export function parseVcards(text) {
  const out = [];
  const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VCARD/i.test(line)) { cur = { emails: [], phones: [], mobile: '' }; continue; }
    if (/^END:VCARD/i.test(line)) {
      if (cur) {
        const name = cur.fn || [cur.n?.[1], cur.n?.[0]].filter(Boolean).join(' ').trim() || cur.n?.join('').trim() || '';
        for (const email of cur.emails.length ? cur.emails : []) {
          out.push({ name, email, company: cur.org?.[0] || '', department: cur.org?.[1] || '', title: cur.title || '', phone: cur.phones[0] || '', mobile: cur.mobile, memo: cur.note || '', group: cur.group || '' });
        }
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const head = line.slice(0, i); let value = line.slice(i + 1);
    const [rawKey, ...params] = head.split(';');
    const key = rawKey.replace(/^item\d+\./i, '').toUpperCase();
    const p = params.join(';').toUpperCase();
    if (/QUOTED-PRINTABLE/.test(p)) value = qpDecode(value);
    if (key === 'FN') cur.fn = unescapeV(value).trim();
    else if (key === 'N') cur.n = value.split(';').map((v) => unescapeV(v).trim());
    else if (key === 'EMAIL') { const e = value.trim(); if (e && /PREF/.test(p)) cur.emails.unshift(e); else if (e) cur.emails.push(e); }
    else if (key === 'ORG') cur.org = value.split(';').map((v) => unescapeV(v).trim());
    else if (key === 'TITLE') cur.title = unescapeV(value).trim();
    else if (key === 'TEL') { if (/CELL|MOBILE/.test(p)) cur.mobile = value.trim(); else cur.phones.push(value.trim()); }
    else if (key === 'NOTE') cur.note = unescapeV(value).trim();
    else if (key === 'CATEGORIES') cur.group = unescapeV(value.split(',')[0]).trim();
  }
  return out;
}

export function buildVcards(rows) {
  return rows.map((r) => [
    'BEGIN:VCARD', 'VERSION:3.0',
    `N:;${escapeV(r.name)};;;`, `FN:${escapeV(r.name || r.email)}`,
    `EMAIL;TYPE=INTERNET;TYPE=PREF:${r.email}`,
    r.company || r.department ? `ORG:${escapeV(r.company)};${escapeV(r.department)}` : null,
    r.title ? `TITLE:${escapeV(r.title)}` : null,
    r.phone ? `TEL;TYPE=WORK:${r.phone}` : null,
    r.mobile ? `TEL;TYPE=CELL:${r.mobile}` : null,
    r.memo ? `NOTE:${escapeV(r.memo)}` : null,
    r.group_name ? `CATEGORIES:${escapeV(r.group_name)}` : null,
    'END:VCARD',
  ].filter(Boolean).join('\r\n')).join('\r\n') + '\r\n';
}

function csvRows(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i += 1; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i += 1; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => String(v).trim()));
}

const COLS = {
  name: [/^(이름|성명|name|display ?name|full ?name)$/i],
  first: [/^(first ?name|given ?name|이름\(성 제외\))$/i],
  last: [/^(last ?name|family ?name|성)$/i],
  email: [/^(이메일|메일|전자 ?메일|e-?mail|e-?mail ?(address|1|1 - value)?|email address|e-mail 주소|전자 메일 주소)$/i],
  company: [/^(회사|회사명|company|organization|organization 1 - name)$/i],
  department: [/^(부서|department|organization 1 - department)$/i],
  title: [/^(직책|직급|직함|title|job ?title|organization 1 - title)$/i],
  phone: [/^(전화|전화번호|회사 전화|business ?phone|phone|phone 1 - value)$/i],
  mobile: [/^(휴대폰|휴대전화|핸드폰|mobile ?phone|mobile|휴대폰 번호)$/i],
  memo: [/^(메모|notes?|비고)$/i],
  group: [/^(그룹|group|categories|범주|group membership)$/i],
};

export function parseCsvContacts(text) {
  const rows = csvRows(text);
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => String(h).trim());
  const idx = Object.fromEntries(Object.entries(COLS).map(([k, res]) => [k, head.findIndex((h) => res.some((re) => re.test(h)))]));
  if (idx.email < 0) idx.email = head.findIndex((h) => /mail/i.test(h));
  const get = (r, k) => (idx[k] >= 0 ? String(r[idx[k]] ?? '').trim() : '');
  return rows.slice(1).map((r) => {
    let email = get(r, 'email');
    if (!email.includes('@')) email = r.find((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v).trim())) || '';
    const name = get(r, 'name') || [get(r, 'last'), get(r, 'first')].filter(Boolean).join('');
    return { name, email: String(email).trim(), company: get(r, 'company'), department: get(r, 'department'), title: get(r, 'title'), phone: get(r, 'phone'), mobile: get(r, 'mobile'), memo: get(r, 'memo'), group: get(r, 'group').replace(/^\*\s*/, '').split(/\s*:::\s*|;/)[0] };
  }).filter((c) => c.email.includes('@'));
}

export function buildCsv(rows) {
  const head = ['이름', '이메일', '회사', '부서', '직책', '전화', '휴대폰', '그룹', '메모'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return '\uFEFF' + [head, ...rows.map((r) => [r.name, r.email, r.company, r.department, r.title, r.phone, r.mobile, r.group_name || '', r.memo])]
    .map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}
