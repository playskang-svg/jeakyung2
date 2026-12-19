// 사용자 활동 로그: 페이지 이동 + 업무 행동을 activity_logs 에 쌓는다.
// 중앙 지점(api/index.js 의 handleApi)에서 성공한 쓰기 요청을 잡으므로 도메인별 누락이 적다.
// 비밀번호·본문·폼 값 전체는 기록하지 않는다. 행동 종류, 대상 식별자/제목, 경로만 남긴다.
import { all, first, run, nowIso, uuid } from './db.js';
import { currentUser } from './auth.js';

export const ACTIVITY_RETENTION_DAYS = 90;

let tableReady = null;
export function ensureActivityTable(env) {
  tableReady ??= (async () => {
    await run(env, `CREATE TABLE IF NOT EXISTS activity_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      action TEXT NOT NULL,
      label TEXT NOT NULL,
      path TEXT,
      target_type TEXT,
      target_id TEXT,
      target_label TEXT,
      created_at TEXT NOT NULL
    )`);
    await run(env, 'CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at DESC)');
    await run(env, 'CREATE INDEX IF NOT EXISTS idx_activity_logs_user_created ON activity_logs(user_id, created_at DESC)');
  })().catch((e) => { tableReady = null; throw e; });
  return tableReady;
}

export async function purgeOldActivity(env) {
  await ensureActivityTable(env);
  const since = new Date(Date.now() - ACTIVITY_RETENTION_DAYS * 864e5).toISOString();
  await run(env, 'DELETE FROM activity_logs WHERE created_at < ?', since);
}

const clip = (v, n = 200) => {
  const s = String(v ?? '').trim();
  return s ? [...s].slice(0, n).join('') : null;
};

export async function insertActivity(env, { userId, kind, action, label, path = null, targetType = null, targetId = null, targetLabel = null }) {
  if (!userId || !action || !label) return;
  await ensureActivityTable(env);
  await run(env,
    `INSERT INTO activity_logs (id,user_id,kind,action,label,path,target_type,target_id,target_label,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    uuid(), userId, kind, clip(action, 120), clip(label, 200), clip(path, 300),
    clip(targetType, 60), clip(targetId, 120), clip(targetLabel, 200), nowIso());
  // 무한히 쌓이지 않게 90일 지난 기록을 가끔 정리한다(매번 지우면 쓰기가 는다).
  if (Math.random() < 0.02) await purgeOldActivity(env).catch(() => {});
}

// ---- 페이지 이름: 경로 → 사람이 읽는 화면 이름 ----
const PAGE_NAMES = [
  [/^\/groupware\/dashboard\/?$/, '대시보드'],
  [/^\/groupware\/profile\/?$/, '내 프로필'],
  [/^\/groupware\/attendance\/?$/, '출퇴근'],
  [/^\/groupware\/organization\/?$/, '조직도'],
  [/^\/groupware\/boards\/?$/, '게시판 목록'],
  [/^\/groupware\/boards\/[^/]+\/posts\/[^/]+\/edit\/?$/, '게시글 수정'],
  [/^\/groupware\/boards\/[^/]+\/write\/?$/, '게시글 작성'],
  [/^\/groupware\/boards\/[^/]+\/posts\/[^/]+\/?$/, '게시글 보기'],
  [/^\/groupware\/boards\/[^/]+\/?$/, '게시판'],
  [/^\/groupware\/pages\/[^/]+\/?$/, '링크 페이지'],
  [/^\/groupware\/approval\/admin\/?$/, '전자결재 관리'],
  [/^\/groupware\/approval\/?$/, '전자결재'],
  [/^\/groupware\/approval\//, '전자결재 상세'],
  [/^\/groupware\/calendar\/?$/, '일정'],
  [/^\/groupware\/certificates\/?$/, '증명서 발급'],
  [/^\/groupware\/files\/?$/, '파일'],
  [/^\/groupware\/talk(\/[^/]+)?\/?$/, '재경톡'],
  [/^\/groupware\/mailbox(\/[^/]+)?\/?$/, '레터(사내쪽지)'],
  [/^\/groupware\/webmail(-window)?\/?$/, '회사 메일'],
  [/^\/groupware\/view\//, '바로가기 화면'],
  [/^\/groupware\/search\/?$/, '검색'],
  [/^\/groupware\/business-card\/?$/, '명함'],
  [/^\/groupware\/hotline\/?$/, '핫라인'],
  [/^\/groupware\/admin\/boards\/?$/, '관리자 · 게시판 구성'],
  [/^\/groupware\/admin\/popups\/?$/, '관리자 · 팝업 문서'],
  [/^\/groupware\/admin\/?$/, '관리자'],
  [/^\/groupware\/login\/?$/, '로그인'],
];
export function pageLabel(path) {
  for (const [re, name] of PAGE_NAMES) if (re.test(path)) return name;
  return '그룹웨어 화면';
}

// ---- 업무 행동 판정 ----
// 조회성 rpc 는 페이지 이동 기록으로 갈음한다. 나머지는 전부 행동으로 기록한다(보수적).
const READ_RPC = /^(get_|list_|search_|preview_|admin_get_|chat_get_|chat_list_|chat_unread|mail_list|mail_get|mail_unread)/;
const SKIP_RPC = new Set(['touch_presence', 'record_page_view', 'get_activity_logs', 'log_google_activity']);

const RPC_LABELS = {
  // 게시판
  save_board_post: '게시글 작성/수정', create_board_post_draft: '게시글 임시저장', delete_board_post: '게시글 삭제',
  save_board_comment: '댓글 작성/수정', delete_board_comment: '댓글 삭제', toggle_board_reaction: '게시글 반응',
  toggle_board_favorite: '게시판 즐겨찾기', delete_board_attachment: '게시글 첨부 삭제',
  manage_board: '게시판 구성 변경(관리자)', manage_board_group: '게시판 그룹 변경(관리자)',
  delete_or_archive_board: '게시판 삭제/보관(관리자)',
  // 전자결재
  save_approval_draft: '결재 문서 임시저장', submit_approval_document_v2: '결재 기안',
  process_approval_action_v2: '결재 처리(승인/반려 등)', process_signed_approval_action_v2: '결재 서명 처리',
  recall_approval_document_v2: '결재 회수', admin_cancel_approval_document: '결재 강제 취소(관리자)',
  archive_approval_document: '결재 문서 보관', add_approval_comment: '결재 의견 작성',
  delete_approval_comment: '결재 의견 삭제', set_approval_references: '결재 참조자 지정',
  mark_approval_reference_read: '결재 참조 확인', mark_groupware_notification_read: '알림 확인',
  create_approval_delegation: '결재 위임 등록', revoke_approval_delegation: '결재 위임 해제',
  archive_approval_credential: '결재 인증서 보관', delete_approval_attachment: '결재 첨부 삭제',
  manage_approval_category: '결재 분류 변경(관리자)', manage_approval_template: '결재 양식 변경(관리자)',
  // 메일·레터·톡
  mail_delete: '레터 삭제', chat_send_message: '재경톡 메시지 발송', chat_create_group: '재경톡 그룹방 생성',
  chat_open_direct: '재경톡 1:1 대화 시작', chat_add_members: '재경톡 멤버 추가', chat_leave_room: '재경톡 방 나가기',
  chat_rename_room: '재경톡 방 이름 변경', chat_mark_read: '재경톡 읽음 처리',
  // 출퇴근·증명서
  punch_in: '출근 등록', punch_out: '퇴근 등록', issue_certificate: '증명서 발급',
  save_certificate_company: '증명서 회사 정보 변경(관리자)',
  // 회원·조직·프로필(관리자 포함)
  approve_membership: '회원 승인(관리자)', reject_membership: '회원 반려(관리자)',
  admin_issue_password_reset: '비밀번호 재설정 링크 발급(관리자)',
  update_employee_profile: '직원 프로필 수정(관리자)', update_my_employee_profile: '내 프로필 수정',
  upsert_organization_item: '조직 기준 변경(관리자)', set_profile_photo: '프로필 사진 변경',
  save_my_business_card: '명함 정보 저장',
  // 대시보드·페이지 구성(관리자)
  manage_dashboard_widget: '대시보드 위젯 변경(관리자)', delete_or_archive_dashboard_widget: '대시보드 위젯 삭제/보관(관리자)',
  reorder_dashboard_widgets: '대시보드 위젯 순서 변경', set_my_dashboard_preference: '내 대시보드 설정 변경',
  manage_link_page: '링크 페이지 변경(관리자)', delete_link_page: '링크 페이지 삭제(관리자)',
  manage_quick_link: '바로가기 변경(관리자)', delete_quick_link: '바로가기 삭제(관리자)',
  manage_button_box: '버튼 박스 변경(관리자)', delete_button_box: '버튼 박스 삭제(관리자)',
  manage_site_article: '소식/정보 글 작성/수정(관리자)', delete_site_article: '소식/정보 글 삭제(관리자)',
  manage_popup_document: '팝업 문서 변경(관리자)', delete_popup_document: '팝업 문서 삭제(관리자)',
};

const FN_LABELS = {
  'board-attachment-upload': '게시글 첨부 업로드', 'board-image-upload': '게시글 이미지 업로드',
  'board-attachment-cleanup': '게시글 첨부 정리(관리자)', 'profile-photo-upload': '프로필 사진 업로드',
};

// 직접 엔드포인트(POST/PUT/DELETE 등 쓰기만). [메서드, 경로 정규식, 행동, 이름]
const ROUTE_ACTIONS = [
  ['POST', /^\/api\/gw\/auth\/signin$/, 'auth.signin', '로그인'],
  ['POST', /^\/api\/gw\/auth\/signup$/, 'auth.signup', '회원가입 신청'],
  ['POST', /^\/api\/gw\/auth\/signout$/, 'auth.signout', '로그아웃'],
  ['POST', /^\/api\/gw\/auth\/password$/, 'auth.password', '비밀번호 변경'],
  ['POST', /^\/api\/gw\/auth\/reset$/, 'auth.reset', '비밀번호 재설정'],
  ['POST', /^\/api\/gw\/mail\/send$/, 'mail.send', '레터 발송'],
  ['POST', /^\/api\/gw\/webmail\/send$/, 'webmail.send', '회사 메일 발송'],
  ['POST', /^\/api\/gw\/webmail\/flags$/, 'webmail.flags', '회사 메일 읽음/표시 변경'],
  ['POST', /^\/api\/gw\/webmail\/move$/, 'webmail.move', '회사 메일 이동/삭제'],
  ['POST', /^\/api\/gw\/webmail\/empty$/, 'webmail.empty', '회사 메일 폴더 비우기'],
  ['POST', /^\/api\/gw\/webmail\/folders$/, 'webmail.folders', '회사 메일 폴더 변경'],
  ['POST', /^\/api\/gw\/webmail\/settings$/, 'webmail.settings', '회사 메일 설정 변경'],
  ['POST', /^\/api\/gw\/webmail\/import$/, 'webmail.import', '회사 메일 가져오기'],
  ['POST', /^\/api\/gw\/webmail\/admin\/link$/, 'webmail.admin_link', '메일 계정 연결(관리자)'],
  ['POST', /^\/api\/gw\/webmail\/admin\/unlink$/, 'webmail.admin_unlink', '메일 계정 연결 해제(관리자)'],
  ['POST', /^\/api\/gw\/webmail\/addressbook\/save$/, 'webmail.addressbook_save', '주소록 저장'],
  ['POST', /^\/api\/gw\/webmail\/addressbook\/delete$/, 'webmail.addressbook_delete', '주소록 삭제'],
  ['POST', /^\/api\/gw\/webmail\/addressbook\/move$/, 'webmail.addressbook_move', '주소록 이동'],
  ['POST', /^\/api\/gw\/webmail\/addressbook\/groups$/, 'webmail.addressbook_groups', '주소록 그룹 변경'],
  ['POST', /^\/api\/gw\/webmail\/addressbook\/import$/, 'webmail.addressbook_import', '주소록 가져오기'],
  ['POST', /^\/api\/gw\/chat\/upload$/, 'chat.upload', '재경톡 첨부 업로드'],
  ['PUT', /^\/api\/gw\/approval\/documents\/[^/]+\/attachments$/, 'approval.attachment_upload', '결재 첨부 업로드'],
  ['PUT', /^\/api\/gw\/approval\/credentials$/, 'approval.credential', '결재 인증서 등록/변경'],
  ['POST', /^\/api\/gw\/portal\/media$/, 'portal.media', '소식/정보 미디어 업로드(관리자)'],
  ['POST', /^\/api\/gw\/hotline$/, 'hotline.save', '핫라인 연락처 저장'],
  ['POST', /^\/api\/gw\/hotline\/delete$/, 'hotline.delete', '핫라인 연락처 삭제'],
  ['POST', /^\/api\/gw\/push\/subscribe$/, 'push.subscribe', '푸시 알림 구독'],
  ['POST', /^\/api\/gw\/push\/unsubscribe$/, 'push.unsubscribe', '푸시 알림 구독 해제'],
  ['POST', /^\/api\/gw\/push\/test$/, 'push.test', '푸시 알림 테스트'],
  ['POST', /^\/api\/gw\/kakao\/start$/, 'kakao.start', '카카오 연동 시작'],
  ['POST', /^\/api\/gw\/kakao\/unlink$/, 'kakao.unlink', '카카오 연동 해제'],
  ['POST', /^\/api\/gw\/kakao\/test$/, 'kakao.test', '카카오 알림 테스트'],
  ['POST', /^\/api\/gw\/kakao\/config$/, 'kakao.config', '카카오 설정 변경(관리자)'],
];

// 대상 식별: id 계열 키 하나와 제목 계열 키 하나만 뽑는다. 메일/톡 본문·제목은 뽑지 않는다.
const TITLE_KEYS = ['p_title', 'title', 'p_name', 'name'];
const NO_TITLE_ACTIONS = /^(mail|webmail|chat)\./;
function targetOf(action, params) {
  if (!params || typeof params !== 'object') return {};
  let targetId = null; let targetType = null;
  for (const [k, v] of Object.entries(params)) {
    if ((k === 'id' || k.endsWith('_id')) && (typeof v === 'string' || typeof v === 'number') && String(v).trim()) {
      targetId = String(v); targetType = k.replace(/^p_/, '').replace(/_id$/, ''); break;
    }
  }
  let targetLabel = null;
  if (!NO_TITLE_ACTIONS.test(action)) {
    for (const k of TITLE_KEYS) {
      if (typeof params[k] === 'string' && params[k].trim()) { targetLabel = params[k]; break; }
    }
  }
  return { targetId, targetType, targetLabel };
}

// handleApi 가 성공 응답을 낸 뒤 호출한다. 실패해도 본 요청에는 영향이 없어야 한다.
export async function logApiActivity(ctx, response) {
  try {
    if (!response || response.status >= 400) return;
    const { pathname } = ctx.url;
    const method = ctx.request.method;
    let action = null; let label = null; let params = null;

    const rpcMatch = /^\/api\/gw\/rpc\/([a-z_0-9]+)$/.exec(pathname);
    const fnMatch = /^\/api\/gw\/fn\/([a-z0-9-]+)$/.exec(pathname);
    if (rpcMatch) {
      const name = rpcMatch[1];
      if (SKIP_RPC.has(name) || READ_RPC.test(name)) return;
      action = name; label = RPC_LABELS[name] || `업무 행동 (${name})`;
      params = await ctx.body().catch(() => null);
    } else if (fnMatch) {
      action = `fn.${fnMatch[1]}`; label = FN_LABELS[fnMatch[1]] || `파일 작업 (${fnMatch[1]})`;
    } else {
      const hit = ROUTE_ACTIONS.find(([m, re]) => m === method && re.test(pathname));
      if (!hit) return;
      [, , action, label] = hit;
      if (action === 'approval.attachment_upload') {
        const m = /^\/api\/gw\/approval\/documents\/([^/]+)\//.exec(pathname);
        params = m ? { p_document_id: decodeURIComponent(m[1]) } : null;
      }
    }

    let user = await ctx.user().catch(() => null);
    if (!user && (action === 'auth.signin' || action === 'auth.signup')) {
      // 로그인/가입 직후에는 요청 토큰이 없어 응답 본문의 사용자 id 로 기록한다.
      const payload = await response.clone().json().catch(() => null);
      const u = payload?.data?.user || payload?.user;
      if (u?.id) user = { id: u.id };
    }
    if (!user?.id) return;
    await insertActivity(ctx.env, {
      userId: user.id, kind: 'action', action, label,
      path: pathname, ...targetOf(action, params),
    });
  } catch { /* 로그 실패가 업무를 막으면 안 된다 */ }
}

// /api/gw 밖 일정·문서 쓰기(worker.js 에서 호출).
export async function logExternalActivity(env, request, action, label, targetId = null) {
  try {
    const user = await currentUser({ request, env });
    if (!user?.id) return;
    await insertActivity(env, { userId: user.id, kind: 'action', action, label, targetId });
  } catch { /* 무시 */ }
}

export { all, first };
