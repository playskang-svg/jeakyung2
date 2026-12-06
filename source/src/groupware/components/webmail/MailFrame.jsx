import { useEffect, useRef, useState } from 'react';

import { ALL_FONTS_CSS } from './mailFonts.js';

// 받은 메일 본문을 스크립트가 돌지 않는 sandbox iframe 에 그린다. 외부 그림(추적 픽셀)은 기본으로 막는다.
const BASE_CSS = `html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;padding:4px 2px 16px;font-family:'Malgun Gothic','맑은 고딕',-apple-system,sans-serif;font-size:15px;line-height:1.7;color:#111827;word-break:keep-all;overflow-wrap:anywhere}
img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}a{color:#1f4fd1}
blockquote{margin:8px 0;padding:2px 0 2px 12px;border-left:3px solid #c9ced8;color:#374151}
@media (max-width:600px){
 body{font-size:16px!important}
 table{width:100%!important;max-width:100%!important;height:auto!important}
 td,th{width:auto!important;min-width:0!important;white-space:normal!important;word-break:break-word!important}
 div,p,span,section,article,center{max-width:100%!important}
 img{max-width:100%!important;height:auto!important}
 pre,code{white-space:pre-wrap!important;word-break:break-word!important}
}`;

// 따라오는 메일의 아주 작은 글자·빽빽한 자간·좁은 줄간격을 읽기 좋게 편다(더 큰 글자는 그대로).
// PC 14px, 휴대폰(폭 600px 미만) 15px 보다 작은 글자만 키운다.
function makeReadable(doc, narrow) {
  const win = doc.defaultView;
  if (!win || !doc.body) return;
  const min = narrow ? 15 : 14;
  const skip = new Set(['SCRIPT', 'STYLE', 'IMG', 'BR', 'HR', 'svg', 'SVG', 'HEAD', 'TITLE', 'META', 'LINK']);
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
  for (const el of [doc.body, ...doc.body.querySelectorAll('*')]) {
    if (skip.has(el.tagName) || !ownText(el)) continue;
    const cs = win.getComputedStyle(el);
    const size = parseFloat(cs.fontSize) || min;
    const target = Math.max(size, min);
    if (size < min) el.style.setProperty('font-size', `${min}px`, 'important');
    if (parseFloat(cs.letterSpacing) < 0) el.style.setProperty('letter-spacing', 'normal', 'important');
    const lh = parseFloat(cs.lineHeight);
    if (lh && lh < target * 1.4) el.style.setProperty('line-height', '1.6', 'important');
    if (/condensed|narrow/i.test(cs.fontStretch) || /narrow|condensed/i.test(cs.fontFamily)) el.style.setProperty('font-stretch', 'normal', 'important');
  }
}

export function buildFrameDoc(html, allowRemote) {
  const csp = `default-src 'none'; img-src data: blob:${allowRemote ? ' https: http:' : ''}; style-src 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net${allowRemote ? ' https:' : ''}; font-src data: https://fonts.gstatic.com https://cdn.jsdelivr.net${allowRemote ? ' https:' : ''}; media-src 'none'; frame-src 'none'`;
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">${ALL_FONTS_CSS.map((h) => `<link rel="stylesheet" href="${h}">`).join('')}<style>${BASE_CSS}</style>`;
  const src = String(html || '');
  if (/<head[^>]*>/i.test(src)) return src.replace(/<head[^>]*>/i, (m) => `${m}${head}`);
  if (/<html[^>]*>/i.test(src)) return src.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return `<!doctype html><html><head>${head}</head><body>${src}</body></html>`;
}

// zoom: 본문 글자 크기 배율(%). 읽기 화면 위 A− / A+ 로 바꾼다.
const applyZoom = (frame, zoom) => {
  try { const body = frame?.contentDocument?.body; if (body) body.style.zoom = String((zoom || 100) / 100); } catch { /* 무시 */ }
};

export default function MailFrame({ html, allowRemote = false, title = '메일 본문', minHeight = 120, zoom = 100 }) {
  const ref = useRef(null);
  const [height, setHeight] = useState(minHeight);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const measureRef = useRef(() => {});
  useEffect(() => { applyZoom(ref.current, zoom); measureRef.current(); setTimeout(() => measureRef.current(), 60); }, [zoom]);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return undefined;
    let observer; let timer;
    const measure = () => {
      try {
        const doc = frame.contentDocument;
        if (!doc?.body) return;
        setHeight(Math.max(minHeight, doc.documentElement.scrollHeight, doc.body.scrollHeight * (zoomRef.current || 100) / 100) + 4);
      } catch { /* 다른 출처면 재지 못한다 */ }
    };
    measureRef.current = measure;
    const onLoad = () => {
      try { makeReadable(frame.contentDocument, frame.clientWidth < 600); } catch { /* 무시 */ }
      applyZoom(frame, zoomRef.current);
      measure();
      try {
        const doc = frame.contentDocument;
        observer = new ResizeObserver(measure);
        observer.observe(doc.body);
        doc.querySelectorAll('img').forEach((img) => img.addEventListener('load', measure));
        doc.querySelectorAll('a[href]').forEach((a) => { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer'); });
      } catch { /* 무시 */ }
      let n = 0;
      timer = setInterval(() => { measure(); n += 1; if (n > 10) clearInterval(timer); }, 300);
    };
    frame.addEventListener('load', onLoad);
    return () => { frame.removeEventListener('load', onLoad); observer?.disconnect(); clearInterval(timer); };
  }, [html, allowRemote, minHeight]);

  return (
    <iframe
      ref={ref}
      className="gw-wm-frame"
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={buildFrameDoc(html, allowRemote)}
      style={{ height }}
    />
  );
}
