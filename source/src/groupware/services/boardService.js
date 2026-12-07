import { requireSupabase } from '../lib/supabase.js';

const BLOCKED_EXTENSIONS = /\.(exe|dll|bat|cmd|com|scr|msi|js|jar|sh|ps1)$/i;

export const BOARD_CATALOG_CHANGED_EVENT = 'groupware:boards-changed';
export const notifyBoardCatalogChanged = () => window.dispatchEvent(new CustomEvent(BOARD_CATALOG_CHANGED_EVENT));

async function rpc(name, params = {}) {
  const { data, error } = await requireSupabase().rpc(name, params);
  if (error) throw error;
  return data;
}

export const getVisibleBoards = () => rpc('get_my_visible_boards').then((data) => data ?? []);
// 대시보드의 "최신 게시글": 볼 수 있는 모든 게시판에서 최근 글을 한 번에 모은다.
export const getRecentBoardPosts = (limit = 5) => rpc('get_my_recent_board_posts', { p_limit: limit }).then((data) => data ?? []);
// 볼 수 있는 게시판 전체에서 제목·말머리·본문을 훑는다.
export const searchBoardPosts = (query, limit = 30) => rpc('search_board_posts', { p_query: query, p_limit: limit }).then((data) => data ?? []);
export const getBoardOverview = (slug) => rpc('get_board_overview', { p_slug: slug });
export const getBoardPosts = (slug, { search = '', category = null, page = 1, scope = 'all' } = {}) => rpc('get_board_posts', { p_slug: slug, p_search: search || null, p_category: category, p_page: page, p_scope: scope });

// 홈 화면 앨범 띠 전용. 목록에 필요한 것만 받는다 — 대표 이미지와, 본문에
// 붙은 첫 유튜브 영상 번호. 권한이 없으면 예외 대신 빈 배열이 온다.
export const getAlbumHighlights = (slug, limit = 12) => rpc('get_album_highlights', { p_slug: slug, p_limit: limit });

// 목록에 걸 그림 한 장을 고른다. 앞의 것이 없으면 다음 것을 쓴다.
//   1) 글쓴이가 고른 대표 이미지
//   2) 본문에 처음 나오는 올린 그림
//   3) 본문에 처음 나오는 주소로 넣은 그림 — 그 주소가 곧 썸네일이다
// 앞의 둘은 우리 저장소에 있어 서명된 주소를 따로 받아야 하고, 셋째는 이미
// 주소이므로 그대로 쓴다. 아무것도 없으면 빈 문자열을 준다.
export async function resolvePostThumbnail(post, loadUrl = getAttachmentViewUrl) {
  const attachmentId = post?.cover_attachment_id || post?.inline_attachment_id;
  if (attachmentId) {
    try { return await loadUrl(attachmentId); } catch { /* 지워졌거나 볼 권한이 없다 — 다음 것으로 */ }
  }
  const external = post?.external_image_src ?? '';
  return /^https:\/\//i.test(external) ? external : '';
}
export const getBoardPost = (postId) => rpc('get_board_post', { p_post_id: postId });
export const createBoardPostDraft = (boardId) => rpc('create_board_post_draft', { p_board_id: boardId });
export const saveBoardPost = (post) => rpc('save_board_post', {
  p_post_id: post.id ?? null,
  p_board_id: post.boardId,
  p_title: post.title,
  p_content_document: post.contentDocument,
  p_category_id: post.categoryId || null,
  p_post_prefix: post.postPrefix || null,
  p_is_anonymous: Boolean(post.isAnonymous),
  p_is_notice: Boolean(post.isNotice),
  p_is_important: Boolean(post.isImportant),
  p_is_pinned: Boolean(post.isPinned),
  p_exclude_from_recent: Boolean(post.excludeFromRecent),
  p_status: post.status ?? 'published',
  p_cover_attachment_id: post.coverAttachmentId ?? null,
});
export const deleteBoardPost = (postId) => rpc('delete_board_post', { p_post_id: postId });
export const saveBoardComment = (comment) => rpc('save_board_comment', {
  p_comment_id: comment.id ?? null,
  p_post_id: comment.postId,
  p_parent_comment_id: comment.parentCommentId ?? null,
  p_content: comment.content,
  p_is_anonymous: Boolean(comment.isAnonymous),
});
export const deleteBoardComment = (commentId) => rpc('delete_board_comment', { p_comment_id: commentId });
export const getBoardAdminCatalog = () => rpc('get_board_admin_catalog').then((data) => data ?? { groups: [], boards: [] });
export const saveBoardDefinition = (board, rules, categories, managers = []) => rpc('manage_board', { p_board: board, p_rules: rules, p_categories: categories, p_managers: managers });
export const saveBoardGroup = (group) => rpc('manage_board_group', { p_group: group });
export const previewBoardPermissions = (boardId, userId) => rpc('preview_board_permissions', { p_board_id: boardId, p_user_id: userId });
export const deleteOrArchiveBoard = (boardId) => rpc('delete_or_archive_board', { p_board_id: boardId });
export const getBoardReactions = (postId) => rpc('get_board_reactions', { p_post_id: postId });
export const toggleBoardReaction = (postId, reactionType = 'like') => rpc('toggle_board_reaction', { p_post_id: postId, p_reaction_type: reactionType });
export const deleteBoardAttachment = (attachmentId) => rpc('delete_board_attachment', { p_attachment_id: attachmentId });

// DB·저장소가 돌려주는 코드는 그대로 보여 주면 무슨 뜻인지 알 수 없다.
// ("new row violates row-level security policy" 같은 것) 사람이 읽고 다음에
// 무엇을 해야 할지 알 수 있는 말로 바꾼다.
const UPLOAD_ERROR_MESSAGES = {
  attachment_upload_denied: '이 글에 파일을 올릴 권한이 없습니다.',
  attachments_disabled: '이 게시판은 첨부파일을 받지 않습니다.',
  attachment_size_exceeded: '파일 하나의 크기 제한을 넘었습니다.',
  attachment_total_size_exceeded: '이 글의 첨부파일 용량 합계 제한을 넘었습니다. 다른 첨부를 지운 뒤 다시 올려 주세요.',
  attachment_type_blocked: '보안상 허용되지 않는 파일 형식입니다.',
  storage_object_not_owned: '업로드가 끝나기 전에 등록을 시도했습니다. 잠시 뒤 다시 시도해 주세요.',
  storage_metadata_mismatch: '업로드된 파일 정보가 맞지 않습니다. 다시 올려 주세요.',
  invalid_storage_path: '파일 경로가 올바르지 않습니다. 새로고침 후 다시 시도해 주세요.',
  attachment_delete_denied: '이 첨부파일을 삭제할 권한이 없습니다.',
};

function describeUploadError(error) {
  const raw = error?.message ?? '';
  for (const [code, message] of Object.entries(UPLOAD_ERROR_MESSAGES)) {
    if (raw.includes(code)) return new Error(message);
  }
  // 저장소 정책에 막히면 위 코드가 아니라 RLS 문구가 온다. 이 경우 대부분
  // 용량 합계나 게시판 설정에 걸린 것이므로 그쪽을 짚어 준다.
  if (/row-level security|violates|403/i.test(raw)) {
    return new Error('파일을 올릴 수 없습니다. 첨부 용량 합계 제한에 걸렸거나 게시판 설정이 막고 있습니다.');
  }
  return error;
}

// 서버(board-attachment-upload)가 권한·용량·형식을 확인하고 R2 에 저장한 뒤 첨부 행까지 만든다.
// 사용자는 세션으로 정해지므로 호출부가 넘기던 userId 는 쓰지 않는다.
export async function uploadBoardAttachment({ boardId, postId, file, maxSizeMb = 20 }) {
  const safeLimitMb = Math.min(Math.max(Number(maxSizeMb) || 20, 1), 20);
  if (file.size > safeLimitMb * 1024 * 1024) throw new Error(`첨부파일은 ${safeLimitMb}MB 이하여야 합니다.`);
  if (BLOCKED_EXTENSIONS.test(file.name)) throw new Error('보안상 허용되지 않는 파일 형식입니다.');
  const form = new FormData();
  form.set('board_id', boardId);
  form.set('post_id', postId);
  form.set('file', file, file.name);
  const { data, error } = await requireSupabase().functions.invoke('board-attachment-upload', { body: form });
  if (error) {
    const detail = await error.context?.json?.().catch(() => null);
    throw describeUploadError(new Error(detail?.error || error.message));
  }
  if (!data?.attachment?.id) throw new Error('업로드 결과에서 첨부 ID를 확인하지 못했습니다.');
  return data.attachment;
}

export async function uploadInlineBoardImage({ boardId, postId, file, originalName = file.name, replacesAttachmentId = null }) {
  const form = new FormData();
  form.set('board_id', boardId);
  form.set('post_id', postId);
  form.set('original_name', originalName);
  if (replacesAttachmentId) form.set('replaces_attachment_id', replacesAttachmentId);
  form.set('file', file, file.name);
  const { data, error } = await requireSupabase().functions.invoke('board-image-upload', { body: form });
  if (error) {
    // supabase-js's FunctionsHttpError carries only a generic message
    // ("Edge Function returned a non-2xx status code") - the actual
    // { error: "reason" } body we return is on error.context (the raw
    // Response). Without reading it, every failure looks identical
    // regardless of cause.
    const detail = await error.context?.json?.().catch(() => null);
    throw new Error(detail?.error || error.message);
  }
  if (data?.error) throw new Error(data.error);
  if (!data?.attachment?.id) throw new Error('업로드 결과에서 첨부 ID를 확인하지 못했습니다.');
  return data.attachment;
}

// 본문 이미지처럼 화면에 그대로 띄우는 용도. 서버가 권한을 확인한 뒤 잠깐(2분)만 유효한
// 서명 주소를 준다. <img src> 에 바로 쓸 수 있고, 내려받기는 downloadAttachment 가 따로 맡는다.
export async function getAttachmentViewUrl(attachmentId) {
  const metadata = await rpc('get_board_attachment_path', { p_attachment_id: attachmentId });
  return metadata.url;
}

// 첨부파일 내려받기.
//
// 파일을 먼저 받아 온 뒤 이름은 브라우저에 직접 준다. 헤더로 이름을 실으면 한글이
// 깨지는 환경이 있어서다. 이름을 문자열로 넘기므로 한글이든 무엇이든 그대로 저장된다.
export async function downloadAttachment(attachmentId) {
  const metadata = await rpc('get_board_attachment_path', { p_attachment_id: attachmentId });
  const response = await fetch(`${metadata.url}&download=1`);
  if (!response.ok) throw new Error('파일을 내려받지 못했습니다.');
  const data = await response.blob();

  const href = URL.createObjectURL(data);
  try {
    const link = document.createElement('a');
    link.href = href;
    link.download = metadata.original_name || 'attachment';
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    // 곧바로 지우면 내려받기가 시작되기 전에 주소가 사라지는 브라우저가 있다.
    setTimeout(() => URL.revokeObjectURL(href), 60000);
  }
}

export async function getInlineAttachmentUrls(attachments = []) {
  const inlineAttachments = attachments.filter((item) => item.purpose === 'inline_image');
  const results = await Promise.allSettled(inlineAttachments.map(async (item) => [item.id, await getAttachmentViewUrl(item.id)]));
  return Object.fromEntries(results.filter((result) => result.status === 'fulfilled').map((result) => result.value));
}
