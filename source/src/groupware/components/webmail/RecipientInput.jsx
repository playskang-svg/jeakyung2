import { useEffect, useRef, useState } from 'react';

import { webmailService } from '../../services/webmailService.js';

// 받는 사람 입력: 직원·최근 보낸 주소 자동완성 + 직접 입력(쉼표·세미콜론·Enter·Tab 으로 확정, 여러 주소 붙여넣기).
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
export const isEmail = (s) => EMAIL.test(String(s || '').trim());

export function parseAddresses(text) {
  return String(text || '').split(/[,;\n]+/).map((part) => {
    const p = part.trim();
    if (!p) return null;
    const m = /^(.*?)<([^>]+)>$/.exec(p);
    if (m) return { name: m[1].trim().replace(/^"|"$/g, ''), address: m[2].trim() };
    return { name: '', address: p.replace(/^"|"$/g, '') };
  }).filter(Boolean);
}

export default function RecipientInput({ id, label, value, onChange, autoFocus = false }) {
  const [text, setText] = useState('');
  const [items, setItems] = useState([]);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const inputRef = useRef(null);
  const boxRef = useRef(null);

  useEffect(() => {
    const q = text.trim();
    if (!open) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      webmailService.contacts(q).then((rows) => { if (alive) { setItems(rows.filter((r) => !value.some((v) => v.address.toLowerCase() === r.address.toLowerCase()))); setActive(0); } }).catch(() => {});
    }, 180);
    return () => { alive = false; clearTimeout(timer); };
  }, [text, open, value]);

  useEffect(() => {
    const close = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const add = (list) => {
    const next = [...value];
    for (const a of list) {
      if (!a?.address) continue;
      if (next.some((v) => v.address.toLowerCase() === a.address.toLowerCase())) continue;
      next.push({ name: a.name || '', address: a.address.trim() });
    }
    onChange(next);
  };
  const commitText = () => {
    if (!text.trim()) return false;
    add(parseAddresses(text));
    setText('');
    return true;
  };
  const pick = (item) => { add([item]); setText(''); setOpen(false); inputRef.current?.focus(); };

  const onKeyDown = (e) => {
    if (open && items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab' || e.key === ',' || e.key === ';') {
      if (open && items.length && text.trim() && e.key !== ',' && e.key !== ';') { e.preventDefault(); pick(items[active]); return; }
      if (text.trim()) { e.preventDefault(); commitText(); }
      return;
    }
    if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
    if (e.key === 'Escape') setOpen(false);
  };

  return (
    <div className="gw-wm-rcpt" ref={boxRef} onClick={() => inputRef.current?.focus()}>
      {value.map((a, i) => (
        <span key={a.address} className={`gw-wm-chip${isEmail(a.address) ? '' : ' is-invalid'}`} title={a.address}>
          {a.name ? <>{a.name}<small>{a.address}</small></> : a.address}
          <button type="button" aria-label={`${a.name || a.address} 빼기`} onClick={(e) => { e.stopPropagation(); onChange(value.filter((_, k) => k !== i)); }}>×</button>
        </span>
      ))}
      <input
        id={id} ref={inputRef} value={text} autoFocus={autoFocus} aria-label={label} autoComplete="off"
        placeholder={value.length ? '' : '이름·부서·메일 주소'}
        onChange={(e) => { setText(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        onBlur={() => setTimeout(() => { if (!boxRef.current?.contains(document.activeElement)) commitText(); }, 120)}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData('text');
          if (/[,;\n]/.test(pasted)) { e.preventDefault(); add(parseAddresses(pasted)); }
        }}
      />
      {open && items.length > 0 && (
        <ul className="gw-wm-suggest" role="listbox">
          {items.map((item, i) => (
            <li key={item.address} role="option" aria-selected={i === active}>
              <button type="button" className={i === active ? 'is-active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(item)}>
                <span className="gw-wm-avatar" aria-hidden="true">{(item.name || item.address).slice(0, 1)}</span>
                <span><strong>{item.name || item.address}</strong><small>{item.address}{item.department ? ` · ${item.department}` : ''}</small></span>
                <em>{item.kind === 'staff' ? '직원' : '최근'}</em>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
