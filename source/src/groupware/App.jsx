import { useEffect, useRef } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';

import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { recordPageView } from './services/activityLogService.js';
import { LazyBoundary, lazyRoute } from './lib/lazyRoute.jsx';
import AppShell from './layouts/AppShell.jsx';
import AuthLayout from './layouts/AuthLayout.jsx';
import LoginPage from './pages/auth/LoginPage.jsx';
import PendingPage from './pages/auth/PendingPage.jsx';
import ResetPasswordPage from './pages/auth/ResetPasswordPage.jsx';
import SignupPage from './pages/auth/SignupPage.jsx';
import UpdatePasswordPage from './pages/auth/UpdatePasswordPage.jsx';
import AttendancePage from './pages/internal/AttendancePage.jsx';
import BoardPage from './pages/internal/BoardPage.jsx';
import LinkTreePage from './pages/internal/LinkTreePage.jsx';
import BoardsPage from './pages/internal/BoardsPage.jsx';
import CalendarPage from './pages/internal/CalendarPage.jsx';
import DashboardPage from './pages/internal/DashboardPage.jsx';
import ExternalViewPage, { QuickLinkViewPage } from './pages/internal/ExternalViewPage.jsx';
import SearchPage from './pages/internal/SearchPage.jsx';
import BusinessCardPage from './pages/internal/BusinessCardPage.jsx';
import HotlinePage from './pages/internal/HotlinePage.jsx';
import FilesPage from './pages/internal/FilesPage.jsx';
import OrganizationPage from './pages/internal/OrganizationPage.jsx';
import MyProfilePage from './pages/internal/MyProfilePage.jsx';
import PostDetailPage from './pages/internal/PostDetailPage.jsx';
import MembershipStatusPage from './pages/status/MembershipStatusPage.jsx';
import AdminRoute from './routes/AdminRoute.jsx';
import ProtectedRoute from './routes/ProtectedRoute.jsx';

// 초기 대시보드 진입과 무관한 대형 라우트는 지연 로딩해 초기 번들 크기를 줄인다.
// (vercel-react-best-practices: 2.4 Dynamic Imports for Heavy Components)
const PostWritePage = lazyRoute(() => import('./pages/internal/PostWritePage.jsx'));
const PopupAdminPage = lazyRoute(() => import('./pages/internal/PopupAdminPage.jsx'));
const ApprovalRoutes = lazyRoute(() => import('./pages/internal/ApprovalRoutes.jsx'));
const AdminPage = lazyRoute(() => import('./pages/internal/AdminPage.jsx'));
const BoardAdminPage = lazyRoute(() => import('./pages/internal/BoardAdminPage.jsx'));
const TalkPage = lazyRoute(() => import('./pages/internal/TalkPage.jsx'));
const MailboxPage = lazyRoute(() => import('./pages/internal/MailboxPage.jsx'));
const WebmailPage = lazyRoute(() => import('./pages/internal/WebmailPage.jsx'));
const WebmailWindowPage = lazyRoute(() => import('./pages/internal/WebmailWindowPage.jsx'));
const CertificatesPage = lazyRoute(() => import('./pages/internal/CertificatesPage.jsx'));

function TalkRoute() {
  return <LazyBoundary message="재경톡을 불러오고 있습니다."><TalkPage /></LazyBoundary>;
}

function MailboxRoute() {
  return <LazyBoundary message="레터를 불러오고 있습니다."><MailboxPage /></LazyBoundary>;
}

function WebmailRoute() {
  return <LazyBoundary message="이메일을 불러오고 있습니다."><WebmailPage /></LazyBoundary>;
}

function WebmailWindowRoute() {
  return <LazyBoundary message="메일을 불러오고 있습니다."><WebmailWindowPage /></LazyBoundary>;
}

function CertificatesRoute() {
  return <LazyBoundary message="증명서 발급 화면을 불러오고 있습니다."><CertificatesPage /></LazyBoundary>;
}

function EditorRoute() {
  return <LazyBoundary message="게시글 편집기를 불러오고 있습니다."><PostWritePage /></LazyBoundary>;
}

function PopupAdminRoute() {
  return <LazyBoundary message="팝업 문서 관리 화면을 불러오고 있습니다."><PopupAdminPage /></LazyBoundary>;
}

function ApprovalRoute() {
  return <LazyBoundary message="전자결재 화면을 불러오고 있습니다."><ApprovalRoutes /></LazyBoundary>;
}

function AdminRoutePage() {
  return <LazyBoundary message="관리자 화면을 불러오고 있습니다."><AdminPage /></LazyBoundary>;
}

function BoardAdminRoutePage() {
  return <LazyBoundary message="게시판 관리 화면을 불러오고 있습니다."><BoardAdminPage /></LazyBoundary>;
}

// 로그인한 사용자의 페이지 이동을 전부 활동 로그에 남긴다(관리자 화면에서 사용자별로 본다).
// 같은 경로 연속 기록(리렌더·StrictMode)은 한 번으로 줄인다.
function PageViewTracker() {
  const location = useLocation();
  const { status } = useAuth();
  const lastRef = useRef('');
  useEffect(() => {
    if (status !== 'approved') return;
    const path = `/groupware${location.pathname}`;
    if (lastRef.current === path) return;
    lastRef.current = path;
    recordPageView(path);
  }, [location.pathname, status]);
  return null;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter basename="/groupware">
        <PageViewTracker />
        <Routes>
          <Route path="/" element={<Navigate to="/login" replace />} />
          <Route element={<AuthLayout />}>
            <Route path="login" element={<LoginPage />} />
            <Route path="signup" element={<SignupPage />} />
            <Route path="pending" element={<PendingPage />} />
            <Route path="rejected" element={<MembershipStatusPage status="rejected" />} />
            <Route path="locked" element={<MembershipStatusPage status="locked" />} />
            <Route path="resigned" element={<MembershipStatusPage status="resigned" />} />
            <Route path="reset-password" element={<ResetPasswordPage />} />
            <Route path="reset-password/update" element={<UpdatePasswordPage />} />
          </Route>

          <Route element={<ProtectedRoute />}>
            {/* 메일 새 창: 그룹웨어 상단·메뉴 없이 메일만 */}
            <Route path="webmail-window" element={<WebmailWindowRoute />} />
            <Route element={<AppShell />}>
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="profile" element={<MyProfilePage />} />
              <Route path="attendance" element={<AttendancePage />} />
              <Route path="mypage" element={<Navigate to="/profile" replace />} />
              <Route path="organization" element={<OrganizationPage />} />
              <Route path="boards" element={<BoardsPage />} />
              <Route path="boards/:boardSlug" element={<BoardPage />} />
              <Route path="pages/:pageSlug" element={<LinkTreePage />} />
              <Route path="boards/:boardSlug/posts/:postId" element={<PostDetailPage />} />
              <Route path="boards/:boardSlug/posts/:postId/edit" element={<EditorRoute />} />
              <Route path="boards/:boardSlug/write" element={<EditorRoute />} />
              <Route path="approval/*" element={<ApprovalRoute />} />
              <Route path="calendar" element={<CalendarPage />} />
              <Route path="certificates" element={<CertificatesRoute />} />
              <Route path="files" element={<FilesPage />} />
              <Route path="talk" element={<TalkRoute />} />
              <Route path="talk/:roomId" element={<TalkRoute />} />
              <Route path="mailbox" element={<MailboxRoute />} />
              <Route path="mailbox/:messageId" element={<MailboxRoute />} />
              <Route path="webmail" element={<WebmailRoute />} />
              <Route path="view/link/:linkId" element={<QuickLinkViewPage />} />
              <Route path="view/:viewKey" element={<ExternalViewPage />} />
              <Route path="search" element={<SearchPage />} />
              <Route path="business-card" element={<BusinessCardPage />} />
              <Route path="hotline" element={<HotlinePage />} />
              <Route element={<AdminRoute />}>
                <Route path="admin" element={<AdminRoutePage />} />
                <Route path="admin/boards" element={<BoardAdminRoutePage />} />
                <Route path="admin/popups" element={<PopupAdminRoute />} />
              </Route>
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
