// 게시글 본문(TipTap/ProseMirror JSON) 검증·분석. 원본 SQL(validate_board_document 최종본 = 202609020001 +
// flow 202609020003 + youtubeEmbed 202609030017 + full 202609030019, extract_board_document_text,
// reconcile_board_inline_images 의 노드 순회)을 순수 JS 로 옮겼다. 오류 코드는 원본 예외 메시지와 같다.
import { fail } from './http.js';

const NODE_TYPES = new Set(['doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote',
  'codeBlock', 'horizontalRule', 'hardBreak', 'inlineImage', 'externalImage', 'youtubeEmbed']);
const ATTR_TYPES = new Set(['paragraph', 'heading', 'orderedList', 'codeBlock', 'inlineImage', 'externalImage', 'youtubeEmbed']);
const MARK_TYPES = new Set(['bold', 'italic', 'strike', 'code', 'underline', 'link', 'highlight', 'textStyle']);
const PLAIN_MARKS = new Set(['bold', 'italic', 'strike', 'code', 'underline']);
const NODE_KEYS = new Set(['type', 'content', 'attrs', 'marks', 'text']);
const IMG_SIZES = new Set(['original', 'small', 'medium', 'large', 'custom', 'full']);
const IMG_ALIGN = new Set(['left', 'center', 'right']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX_RE = /^#[0-9a-f]{3,8}$/i;
const MAX_BYTES = 2097152;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const keysOf = (o) => (isObj(o) ? Object.keys(o) : []);
const len = (v) => [...String(v ?? '')].length;

export function walkNodes(doc, visit, sequence = []) {
  visit(doc, sequence);
  if (isObj(doc) && Array.isArray(doc.content)) doc.content.forEach((child, index) => walkNodes(child, visit, [...sequence, index]));
}

function imageAttrsBad(a, allowedKeys) {
  const attrs = isObj(a) ? a : {};
  for (const k of ['alt', 'caption', 'alignment', 'size', 'flow']) if (has(attrs, k) && typeof attrs[k] !== 'string') return true;
  if (has(attrs, 'width') && attrs.width !== null && typeof attrs.width !== 'number') return true;
  if (!IMG_ALIGN.has(attrs.alignment ?? 'center')) return true;
  if (!IMG_SIZES.has(attrs.size ?? 'medium')) return true;
  if (has(attrs, 'width') && attrs.width !== null) {
    const text = String(attrs.width);
    if (!/^[0-9]{2,4}$/.test(text) || Number(text) < 80 || Number(text) > 2560) return true;
  }
  if (len(attrs.alt) > 500 || len(attrs.caption) > 1000) return true;
  if (!['block', 'wrap'].includes(attrs.flow ?? 'block')) return true;
  return keysOf(attrs).some((k) => !allowedKeys.includes(k));
}

function nodeBad(node, doc) {
  if (!isObj(node)) return true;
  const type = node.type ?? '';
  if (!NODE_TYPES.has(type)) return true;
  if (has(node, 'content') && !Array.isArray(node.content)) return true;
  if (has(node, 'attrs') && !isObj(node.attrs)) return true;
  if (has(node, 'marks') && !Array.isArray(node.marks)) return true;
  if (keysOf(node).some((k) => !NODE_KEYS.has(k))) return true;
  if (type === 'text' && (!has(node, 'text') || typeof node.text !== 'string')) return true;
  if (type !== 'text' && (has(node, 'text') || has(node, 'marks'))) return true;
  if (type === 'doc' && node !== doc) return true;
  const attrs = isObj(node.attrs) ? node.attrs : {};
  if (type === 'paragraph' && keysOf(attrs).some((k) => k !== 'textAlign')) return true;
  if ((type === 'paragraph' || type === 'heading') && has(attrs, 'textAlign') && attrs.textAlign !== null
    && !['left', 'center', 'right', 'justify'].includes(attrs.textAlign)) return true;
  if (type === 'heading') {
    if (typeof attrs.level !== 'number' || !/^[1-3]$/.test(String(attrs.level))) return true;
    if (keysOf(attrs).some((k) => !['level', 'textAlign'].includes(k))) return true;
  }
  if (type === 'orderedList') {
    if (typeof attrs.start !== 'number' || !/^[1-9][0-9]{0,5}$/.test(String(attrs.start))) return true;
    if (has(attrs, 'type') && attrs.type !== null && (typeof attrs.type !== 'string' || !['1', 'a', 'A', 'i', 'I'].includes(attrs.type))) return true;
    if (keysOf(attrs).some((k) => !['start', 'type'].includes(k))) return true;
  }
  if (type === 'codeBlock') {
    if (has(attrs, 'language') && attrs.language !== null
      && (typeof attrs.language !== 'string' || !/^[a-zA-Z0-9_+#.-]{1,40}$/.test(attrs.language))) return true;
    if (keysOf(attrs).some((k) => k !== 'language')) return true;
  }
  if (!ATTR_TYPES.has(type) && has(node, 'attrs') && keysOf(node.attrs).length > 0) return true;
  if (type === 'inlineImage') {
    if (typeof attrs.attachmentId !== 'string' || !UUID_RE.test(attrs.attachmentId)) return true;
    if (imageAttrsBad(attrs, ['attachmentId', 'alt', 'caption', 'alignment', 'size', 'width', 'flow'])) return true;
  }
  if (type === 'externalImage') {
    // https 만 받는다. http 는 혼합 콘텐츠로 막히고 data:/javascript: 는 본문에 스크립트를 심는 통로다.
    if (typeof attrs.src !== 'string' || !/^https:\/\//i.test(attrs.src) || len(attrs.src) > 2000) return true;
    if (imageAttrsBad(attrs, ['src', 'alt', 'caption', 'alignment', 'size', 'width', 'flow'])) return true;
  }
  if (type === 'youtubeEmbed') {
    if (typeof attrs.videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(attrs.videoId)) return true;
    if (has(attrs, 'caption') && typeof attrs.caption !== 'string') return true;
    if (len(attrs.caption) > 1000) return true;
    if (keysOf(attrs).some((k) => !['videoId', 'caption'].includes(k))) return true;
  }
  return false;
}

function markBad(mark) {
  if (!isObj(mark)) return true;
  const type = mark.type ?? '';
  if (!MARK_TYPES.has(type)) return true;
  if (keysOf(mark).some((k) => k !== 'type' && k !== 'attrs')) return true;
  if (has(mark, 'attrs') && !isObj(mark.attrs)) return true;
  const attrs = isObj(mark.attrs) ? mark.attrs : {};
  if (PLAIN_MARKS.has(type) && has(mark, 'attrs') && keysOf(attrs).length > 0) return true;
  if (type === 'link') {
    // 원본은 http(s) 만 받았지만 이관된 글에 mailto: 링크가 실제로 있다. 스크립트를 실행하지 않는 mailto:/tel: 은 함께 허용한다.
    if (typeof attrs.href !== 'string' || !/^(https?:\/\/|mailto:|tel:)/i.test(attrs.href) || len(attrs.href) > 2000) return true;
    if (keysOf(attrs).some((k) => !['href', 'target', 'rel', 'class'].includes(k))) return true;
  }
  if (type === 'highlight') {
    if (has(attrs, 'color') && attrs.color !== null && (typeof attrs.color !== 'string' || !HEX_RE.test(attrs.color))) return true;
    if (keysOf(attrs).some((k) => k !== 'color')) return true;
  }
  if (type === 'textStyle') {
    if (keysOf(attrs).some((k) => !['color', 'backgroundColor', 'fontSize', 'fontFamily', 'lineHeight'].includes(k))) return true;
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null) continue;
      if (typeof value !== 'string') return true;
      if ((key === 'color' || key === 'backgroundColor') && !HEX_RE.test(value)) return true;
      if (len(value) > 60) return true;
    }
  }
  return false;
}

const bad = (message) => fail(400, message, '22023');

// 이관된 글(114건)과 편집기가 다시 내보내는 링크 서식에는 `title: null`, `class: null` 처럼 값이 null 인 속성이
// 붙어 있다. 위 검증은 허용 목록 밖의 키를 거부하므로, 저장 전에 서식 속성의 null 값과 link 의 title 을 걷어내
// 검증을 통과하는 같은 내용으로 맞춘다(문서를 제자리에서 고친다).
export function normalizeBoardDocument(doc) {
  walkNodes(doc, (node) => {
    if (!isObj(node) || !Array.isArray(node.marks)) return;
    for (const mark of node.marks) {
      if (!isObj(mark) || !isObj(mark.attrs)) continue;
      for (const key of Object.keys(mark.attrs)) {
        if (mark.attrs[key] === null || (mark.type === 'link' && key === 'title')) delete mark.attrs[key];
      }
      if (Object.keys(mark.attrs).length === 0) delete mark.attrs;
    }
  });
}

// validate_board_document. 위반하면 원본과 같은 코드로 400 을 던진다.
export function validateBoardDocument(doc) {
  if (!isObj(doc) || doc.type !== 'doc') bad('invalid_board_document');
  if (new TextEncoder().encode(JSON.stringify(doc)).length > MAX_BYTES) bad('board_document_too_large');

  let images = 0;
  const ids = [];
  const nodes = [];
  walkNodes(doc, (node) => {
    nodes.push(node);
    if (isObj(node) && node.type === 'inlineImage') {
      images += 1;
      const id = node.attrs?.attachmentId;
      if (id != null) ids.push(id);
    }
  });
  if (images > 20) bad('inline_image_limit_exceeded');
  if (images !== new Set(ids).size) bad('duplicate_inline_attachment');
  if (nodes.some((node) => nodeBad(node, doc))) bad('unsupported_board_document_node');
  for (const node of nodes) {
    if (isObj(node) && Array.isArray(node.marks) && node.marks.some(markBad)) bad('unsupported_board_document_mark');
  }
}

// extract_board_document_text: 문서 순서대로 text 노드를 공백으로 이어 20만 자까지.
export function extractBoardDocumentText(doc) {
  const parts = [];
  walkNodes(doc, (node) => { if (isObj(node) && node.type === 'text' && typeof node.text === 'string') parts.push(node.text); });
  return parts.join(' ').slice(0, 200000);
}

// reconcile 이 쓰는 inlineImage 목록(문서 순서, sort_order 는 1부터).
export function collectInlineImages(doc) {
  const out = [];
  walkNodes(doc, (node) => {
    if (!isObj(node) || node.type !== 'inlineImage') return;
    const a = node.attrs ?? {};
    const caption = String(a.caption ?? '').trim();
    out.push({
      attachment_id: a.attachmentId,
      alt_text: a.alt ?? '',
      caption: caption === '' ? null : caption,
      alignment: a.alignment ?? 'center',
      display_size: a.size ?? 'medium',
      display_width: a.width == null || a.width === '' ? null : Math.trunc(Number(a.width)),
      sort_order: out.length + 1,
    });
  });
  return out;
}

// 목록 썸네일용으로 저장할 값: 문서에서 처음 나오는 올린 그림 / 주소 그림 / 유튜브 영상 번호.
export function documentThumbnails(doc) {
  let inline = null; let external = null; let youtube = null;
  walkNodes(doc, (node) => {
    if (!isObj(node)) return;
    if (inline === null && node.type === 'inlineImage' && node.attrs?.attachmentId) inline = node.attrs.attachmentId;
    if (external === null && node.type === 'externalImage' && node.attrs?.src) external = node.attrs.src;
    if (youtube === null && node.type === 'youtubeEmbed' && node.attrs?.videoId) youtube = node.attrs.videoId;
  });
  return { thumb_inline_attachment_id: inline, thumb_external_image_src: external, thumb_youtube_id: youtube };
}

// 게시 시 "본문이 비었는가" 검사: 글자가 없어도 그림·주소 그림·유튜브가 있으면 비지 않은 것이다.
export function hasMediaNode(doc) {
  let found = false;
  walkNodes(doc, (node) => { if (isObj(node) && ['inlineImage', 'externalImage', 'youtubeEmbed'].includes(node.type)) found = true; });
  return found;
}
