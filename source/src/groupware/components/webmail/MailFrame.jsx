import { useEffect, useRef, useState } from 'react';

import { ALL_FONTS_CSS } from './mailFonts.js';

// 받은 메일 본문을 스크립트가 돌지 않는 sandbox iframe 에 그린다. 외부 그림(추적 픽셀)은 기본으로 막는다.
const BASE_CSS = `body{margin:0;padding:4px 2px 16px;font-family:'Malgun Gothic','맑은 고딕',-apple-system,sans-serif;font-size:11pt;line-height:1.65;color:#111827;word-break:keep-all;overflow-wrap:anywhere}
img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}a{color:#1f4fd1}
blockquote{margin:8px 0;padding:2px 0 2px 12px;border-left:3px solid #c9ced8;color:#374151}`;

export function buildFrameDoc(html, allowRemote) {
  const csp = `default-src 'none'; img-src data: blob:${allowRemote ? ' https: http:' : ''}; style-src 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net${allowRemote ? ' https:' : ''}; font-src data: https://fonts.gstatic.com https://cdn.jsdelivr.net${allowRemote ? ' https:' : ''}; media-src 'none'; frame-src 'none'`;
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">${ALL_FONTS_CSS.map((h) => `<link rel="stylesheet" href="${h}">`).join('')}<style>${BASE_CSS}</style>`;
  const src = String(html || '');
  if (/<head[^>]*>/i.test(src)) return src.replace(/<head[^>]*>/i, (m) => `${m}${head}`);
  if (/<html[^>]*>/i.test(src)) return src.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return `<!doctype html><html><head>${head}</head><body>${src}</body></html>`;
}

export default function MailFrame({ html, allowRemote = false, title = '메일 본문', minHeight = 120 }) {
  const ref = useRef(null);
  const [height, setHeight] = useState(minHeight);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return undefined;
    let observer; let timer;
    const measure = () => {
      try {
        const doc = frame.contentDocument;
        if (!doc?.body) return;
        setHeight(Math.max(minHeight, doc.documentElement.scrollHeight, doc.body.scrollHeight) + 4);
      } catch { /* 다른 출처면 재지 못한다 */ }
    };
    const onLoad = () => {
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
