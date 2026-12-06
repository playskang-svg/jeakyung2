import { useEffect, useRef, useState } from 'react';
import { Extension } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { BackgroundColor, Color, FontFamily, FontSize, LineHeight, TextStyle } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import Image from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import { Plugin } from '@tiptap/pm/state';

import { FONT_GROUPS, FONTS, ensureWebFonts, fontImportsFor } from './mailFonts.js';

const firstFamily = (v) => String(v || '').split(',')[0].replace(/["']/g, '').trim().toLowerCase();
const fontValue = (current) => (current ? (FONTS.find((f) => f[1] && firstFamily(f[1]) === firstFamily(current))?.[1] ?? current) : '');

// 메일 편집기: 글꼴·크기·색·배경색·줄간격·정렬·목록·들여쓰기·표·그림·링크·인용·구분선·서식 지우기·HTML 보기.
// 붙여넣거나 끌어 놓은 그림은 본문에 바로 들어가고(data:), 보낼 때 서버가 cid 첨부로 바꾼다.
export { FONTS } from './mailFonts.js';
// 크기는 아웃룩·한글 메일과 같은 pt 단위. 기본은 맑은 고딕 11pt.
const SIZES = ['8pt', '9pt', '10pt', '10.5pt', '12pt', '14pt', '16pt', '18pt', '20pt', '24pt', '28pt', '36pt', '48pt'];
const LINE_HEIGHTS = ['1.0', '1.2', '1.5', '1.8', '2.0', '2.5'];
const COLORS = ['#000000', '#434343', '#666666', '#999999', '#cccccc', '#ffffff', '#c0392b', '#e74c3c', '#e67e22', '#f1c40f', '#27ae60', '#16a085', '#2980b9', '#1f4fd1', '#8e44ad', '#d35400', '#7f8c8d', '#2c3e50'];
const BG_COLORS = ['#fff59d', '#ffe0b2', '#ffcdd2', '#f8bbd0', '#e1bee7', '#c5cae9', '#bbdefb', '#b2ebf2', '#c8e6c9', '#dcedc8', '#f5f5f5', '#ffffff'];
const MAX_IMAGE = 5 * 1024 * 1024;

const readAsDataUrl = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(file);
});

const ImageDrop = Extension.create({
  name: 'mailImageDrop',
  addOptions() { return { onFiles: () => {} }; },
  addProseMirrorPlugins() {
    const pick = (list) => [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
    return [new Plugin({
      props: {
        handlePaste: (_view, event) => {
          const files = pick(event.clipboardData?.files);
          if (!files.length) return false;
          event.preventDefault(); this.options.onFiles(files); return true;
        },
        handleDrop: (_view, event, _slice, moved) => {
          if (moved) return false;
          const files = pick(event.dataTransfer?.files);
          if (!files.length) return false;
          event.preventDefault(); this.options.onFiles(files); return true;
        },
      },
    })];
  },
});

// Tab 으로 목록 들여쓰기 / Shift+Tab 내어쓰기
const ListTab = Extension.create({
  name: 'mailListTab',
  addKeyboardShortcuts() {
    return {
      Tab: () => this.editor.commands.sinkListItem('listItem'),
      'Shift-Tab': () => this.editor.commands.liftListItem('listItem'),
    };
  },
});

function Btn({ label, active, onClick, children, disabled }) {
  return (
    <button type="button" className={`gw-wm-tb-btn${active ? ' is-active' : ''}`} title={label} aria-label={label} aria-pressed={!!active}
      onMouseDown={(e) => e.preventDefault()} onClick={onClick} disabled={disabled}>{children}</button>
  );
}

function Palette({ label, icon, colors, onPick, onClear, current }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <span className="gw-wm-palette" ref={ref}>
      <button type="button" className="gw-wm-tb-btn" title={label} aria-label={label} aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        {icon}<span className="gw-wm-swatch-bar" style={{ background: current || 'transparent' }} />
      </button>
      {open && (
        <div className="gw-wm-palette-pop" role="dialog" aria-label={label}>
          <div className="gw-wm-swatches">
            {colors.map((c) => <button key={c} type="button" style={{ background: c }} title={c} aria-label={c} onMouseDown={(e) => e.preventDefault()} onClick={() => { onPick(c); setOpen(false); }} />)}
          </div>
          <div className="gw-wm-palette-foot">
            <label>직접 <input type="color" onChange={(e) => onPick(e.target.value)} /></label>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onClear(); setOpen(false); }}>없음</button>
          </div>
        </div>
      )}
    </span>
  );
}

export default function MailEditor({ initialHtml = '', onChange, minHeight = 320, compact = false, onError }) {
  const [source, setSource] = useState(null); // HTML 보기 중이면 문자열
  const [, force] = useState(0);
  const fileRef = useRef(null);
  const insertImages = useRef(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true, HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' } } }),
      TextStyle, Color, BackgroundColor, FontFamily, FontSize, LineHeight,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Image.configure({ inline: true, allowBase64: true }),
      TableKit.configure({ table: { resizable: true } }),
      ImageDrop.configure({ onFiles: (files) => insertImages.current?.(files) }),
      ListTab,
    ],
    content: initialHtml || '<p></p>',
    onUpdate: ({ editor: e }) => onChange?.(e.getHTML()),
    onSelectionUpdate: () => force((n) => n + 1),
    immediatelyRender: true,
  });

  insertImages.current = async (files) => {
    for (const file of files) {
      if (file.size > MAX_IMAGE) { onError?.(`그림은 한 장에 5MB까지 넣을 수 있습니다: ${file.name}`); continue; }
      const src = await readAsDataUrl(file);
      editor?.chain().focus().setImage({ src, alt: file.name }).run();
    }
  };

  useEffect(() => { ensureWebFonts(); }, []);
  useEffect(() => { if (editor) onChange?.(editor.getHTML()); }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!editor) return null;
  const c = () => editor.chain().focus();
  const attrs = editor.getAttributes('textStyle');
  const inTable = editor.isActive('table');

  const setLink = () => {
    const prev = editor.getAttributes('link').href || 'https://';
    const url = window.prompt('링크 주소', prev);
    if (url === null) return;
    if (!url.trim() || url.trim() === 'https://') { c().extendMarkRange('link').unsetLink().run(); return; }
    const href = /^(https?:|mailto:|tel:)/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    if (editor.state.selection.empty) c().insertContent(`<a href="${href.replace(/"/g, '&quot;')}">${href.replace(/</g, '&lt;')}</a>`).run();
    else c().extendMarkRange('link').setLink({ href }).run();
  };

  const toggleSource = () => {
    if (source === null) { setSource(editor.getHTML()); return; }
    editor.commands.setContent(source || '<p></p>', { emitUpdate: true });
    onChange?.(editor.getHTML());
    setSource(null);
  };

  return (
    <div className={`gw-wm-editor${compact ? ' is-compact' : ''}`}>
      <div className="gw-wm-toolbar" role="toolbar" aria-label="편집 도구">
        <select className="gw-wm-tb-select" aria-label="글꼴" value={fontValue(attrs.fontFamily)} onChange={(e) => (e.target.value ? c().setFontFamily(e.target.value).run() : c().unsetFontFamily().run())} disabled={source !== null}>
          {FONT_GROUPS.map(([group, list]) => (
            <optgroup key={group} label={group}>
              {list.map(([label, value]) => <option key={label} value={value} style={{ fontFamily: value || undefined }}>{label}</option>)}
            </optgroup>
          ))}
        </select>
        <select className="gw-wm-tb-select gw-wm-tb-select--sm" aria-label="글자 크기" value={attrs.fontSize || ''} onChange={(e) => (e.target.value ? c().setFontSize(e.target.value).run() : c().unsetFontSize().run())} disabled={source !== null}>
          <option value="">11 (기본)</option>
          {SIZES.map((s) => <option key={s} value={s}>{s.replace('pt', '')}</option>)}
        </select>
        <span className="gw-wm-tb-sep" />
        <Btn label="굵게 (Ctrl+B)" active={editor.isActive('bold')} onClick={() => c().toggleBold().run()}><b>B</b></Btn>
        <Btn label="기울임 (Ctrl+I)" active={editor.isActive('italic')} onClick={() => c().toggleItalic().run()}><i>I</i></Btn>
        <Btn label="밑줄 (Ctrl+U)" active={editor.isActive('underline')} onClick={() => c().toggleUnderline().run()}><u>U</u></Btn>
        <Btn label="취소선" active={editor.isActive('strike')} onClick={() => c().toggleStrike().run()}><s>S</s></Btn>
        <Palette label="글자 색" icon={<span className="gw-wm-ico-a">A</span>} colors={COLORS} current={attrs.color} onPick={(v) => c().setColor(v).run()} onClear={() => c().unsetColor().run()} />
        <Palette label="배경 색" icon={<span className="gw-wm-ico-bg">가</span>} colors={BG_COLORS} current={attrs.backgroundColor} onPick={(v) => c().setBackgroundColor(v).run()} onClear={() => c().unsetBackgroundColor().run()} />
        <span className="gw-wm-tb-sep" />
        <Btn label="왼쪽 정렬" active={editor.isActive({ textAlign: 'left' })} onClick={() => c().setTextAlign('left').run()}>⯇</Btn>
        <Btn label="가운데 정렬" active={editor.isActive({ textAlign: 'center' })} onClick={() => c().setTextAlign('center').run()}>≡</Btn>
        <Btn label="오른쪽 정렬" active={editor.isActive({ textAlign: 'right' })} onClick={() => c().setTextAlign('right').run()}>⯈</Btn>
        <Btn label="양쪽 정렬" active={editor.isActive({ textAlign: 'justify' })} onClick={() => c().setTextAlign('justify').run()}>☰</Btn>
        <select className="gw-wm-tb-select gw-wm-tb-select--sm" aria-label="줄 간격" value={attrs.lineHeight || ''} onChange={(e) => (e.target.value ? c().setLineHeight(e.target.value).run() : c().unsetLineHeight().run())} disabled={source !== null}>
          <option value="">줄간격</option>
          {LINE_HEIGHTS.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <span className="gw-wm-tb-sep" />
        <Btn label="글머리 목록" active={editor.isActive('bulletList')} onClick={() => c().toggleBulletList().run()}>•≡</Btn>
        <Btn label="번호 목록" active={editor.isActive('orderedList')} onClick={() => c().toggleOrderedList().run()}>1.</Btn>
        <Btn label="들여쓰기 (Tab)" onClick={() => c().sinkListItem('listItem').run()} disabled={!editor.can().sinkListItem('listItem')}>⇥</Btn>
        <Btn label="내어쓰기 (Shift+Tab)" onClick={() => c().liftListItem('listItem').run()} disabled={!editor.can().liftListItem('listItem')}>⇤</Btn>
        <Btn label="인용" active={editor.isActive('blockquote')} onClick={() => c().toggleBlockquote().run()}>❝</Btn>
        <span className="gw-wm-tb-sep" />
        <Btn label="링크" active={editor.isActive('link')} onClick={setLink}>🔗</Btn>
        <Btn label="그림 넣기" onClick={() => fileRef.current?.click()}>🖼</Btn>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(e) => { insertImages.current([...e.target.files]); e.target.value = ''; }} />
        <Btn label="표 넣기 (3×3)" onClick={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>▦</Btn>
        <Btn label="구분선" onClick={() => c().setHorizontalRule().run()}>―</Btn>
        <span className="gw-wm-tb-sep" />
        <Btn label="서식 지우기" onClick={() => c().unsetAllMarks().clearNodes().run()}>⌫</Btn>
        <Btn label="되돌리기 (Ctrl+Z)" onClick={() => c().undo().run()} disabled={!editor.can().undo()}>↶</Btn>
        <Btn label="다시하기 (Ctrl+Y)" onClick={() => c().redo().run()} disabled={!editor.can().redo()}>↷</Btn>
        {!compact && <Btn label="HTML 보기" active={source !== null} onClick={toggleSource}>{'</>'}</Btn>}
      </div>
      {inTable && source === null && (
        <div className="gw-wm-table-tools" role="toolbar" aria-label="표 편집">
          <span>표</span>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => c().addRowAfter().run()}>행 추가</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => c().addColumnAfter().run()}>열 추가</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteRow().run()}>행 삭제</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteColumn().run()}>열 삭제</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => c().mergeOrSplit().run()}>셀 합치기/나누기</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => c().toggleHeaderRow().run()}>머리행</button>
          <button type="button" className="is-danger" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteTable().run()}>표 삭제</button>
        </div>
      )}
      {source !== null
        ? <textarea className="gw-wm-source" style={{ minHeight }} value={source} onChange={(e) => setSource(e.target.value)} aria-label="HTML 원본" />
        : <EditorContent editor={editor} className="gw-wm-editor-body" style={{ minHeight }} />}
    </div>
  );
}

// 보내기 전: 표·인용·문단에 받는 쪽 메일 프로그램에서도 보이도록 인라인 스타일을 붙인다.
export function toEmailHtml(html) {
  const doc = new DOMParser().parseFromString(`<div id="root">${html}</div>`, 'text/html');
  const root = doc.getElementById('root');
  const add = (el, css) => { el.setAttribute('style', `${css};${el.getAttribute('style') || ''}`); };
  root.querySelectorAll('table').forEach((el) => add(el, 'border-collapse:collapse;border:1px solid #c9ced8;margin:8px 0'));
  root.querySelectorAll('td,th').forEach((el) => add(el, `border:1px solid #c9ced8;padding:6px 8px;vertical-align:top${el.tagName === 'TH' ? ';background:#f2f4f8;font-weight:bold' : ''}`));
  root.querySelectorAll('td > p, th > p').forEach((el) => add(el, 'margin:0'));
  root.querySelectorAll('p').forEach((el) => { if (!/margin/.test(el.getAttribute('style') || '')) add(el, 'margin:0 0 4px'); });
  root.querySelectorAll('blockquote').forEach((el) => add(el, 'margin:8px 0;padding:4px 0 4px 12px;border-left:3px solid #c9ced8;color:#444'));
  root.querySelectorAll('img').forEach((el) => add(el, 'max-width:100%;height:auto'));
  root.querySelectorAll('colgroup').forEach((el) => el.remove());
  return `${fontImportsFor(root.innerHTML)}<div style="font-family:'Malgun Gothic','맑은 고딕',sans-serif;font-size:11pt;line-height:1.6;color:#111">${root.innerHTML}</div>`;
}
