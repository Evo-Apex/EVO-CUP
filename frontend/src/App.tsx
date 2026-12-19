import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";

import { AppShell } from "@/components/layout/AppShell";
import { AnalyticsTracker } from "@/components/analytics/AnalyticsTracker";
import { AuthBootstrap } from "@/components/auth/AuthBootstrap";
import { CommandPalette } from "@/components/ux/CommandPalette";
import { PageSkeleton } from "@/components/ux/PageSkeleton";
import { WelcomeCurtain } from "@/components/ux/WelcomeCurtain";
import { useAuthStore } from "@/store/auth";
import { ThemeEntry } from "@/components/theme/ThemeEntry";
import { BrandContext, brandForSkin } from "@/lib/brand";
import { usePreferencesStore } from "@/store/preferences";

const AdminApp = lazy(() => import("@/admin/AdminApp"));
const AuthPage = lazy(() => import("@/pages/Auth"));
const CalendarPage = lazy(() => import("@/pages/Calendar"));
const CasualVotes = lazy(() => import("@/pages/CasualVotes"));
const ChatPage = lazy(() => import("@/pages/Chat"));
const Feedback = lazy(() => import("@/pages/Feedback"));
const Hall = lazy(() => import("@/pages/Hall"));
const Home = lazy(() => import("@/pages/Home"));
const News = lazy(() => import("@/pages/News"));
const NewsDetail = lazy(() => import("@/pages/NewsDetail"));
const Organizer = lazy(() => import("@/pages/Organizer"));
const Points = lazy(() => import("@/pages/Points"));
const NotFound = lazy(() => import("@/pages/NotFound"));
const Profile = lazy(() => import("@/pages/Profile"));
const TeamDetail = lazy(() => import("@/pages/TeamDetail"));
const Teams = lazy(() => import("@/pages/Teams"));
const Transfers = lazy(() => import("@/pages/Transfers"));
const TournamentDetail = lazy(() => import("@/pages/TournamentDetail"));
const Tournaments = lazy(() => import("@/pages/Tournaments"));
const Tools = lazy(() => import("@/pages/Tools"));

function RequireAuth({ children, adminOnly = false }: { children: ReactNode; adminOnly?: boolean }) {
  const location = useLocation();
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);

  if (!token) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (adminOnly && user?.role !== "admin" && user?.role !== "maintainer") {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

/** 原来单独的跳点板页面并进了赛事页，旧链接跳过去。 */
function LandingRedirect() {
  const { id } = useParams();
  return <Navigate to={`/tournaments/${id}#landing`} replace />;
}

export default function App() {
  const skin = usePreferencesStore((state) => state.skin);
  const brand = brandForSkin(skin);
  return (
    <BrandContext.Provider value={brand}>
      <>
      {/* 开场幕布：只在本次会话第一次访问、且未关闭动效时播放 */}
      <WelcomeCurtain />
      <AuthBootstrap />

      <Suspense
        fallback={
          <PageSkeleton className="mx-auto w-full max-w-[1680px] px-4 py-8 sm:px-6 sm:py-10 lg:px-10" />
        }
      >
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<Home />} />
            <Route path="tournaments" element={<Tournaments />} />
            <Route path="tournaments/:id/drop" element={<LandingRedirect />} />
            <Route path="tournaments/:id" element={<TournamentDetail />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route path="casual-votes" element={<CasualVotes />} />
            <Route path="news" element={<News />} />
            <Route path="news/:slug" element={<NewsDetail />} />
            <Route path="points" element={<Points />} />
            <Route path="teams" element={<Teams />} />
            <Route path="teams/:id" element={<TeamDetail />} />
            <Route path="transfers" element={<Transfers />} />
            <Route path="lft" element={<Navigate to="/hall?type=lfg" replace />} />
            <Route path="hall" element={<Hall />} />
            <Route path="feedback" element={<Feedback />} />
            <Route path="chat" element={<ChatPage />} />
            <Route path="tools" element={<Tools />} />
            <Route
              path="profile"
              element={
                <RequireAuth>
                  <Profile />
                </RequireAuth>
              }
            />
            <Route
              path="organizer"
              element={
                <RequireAuth>
                  <Organizer />
                </RequireAuth>
              }
            />

            <Route path="*" element={<NotFound />} />
          </Route>
          <Route
            path="/admin/*"
            element={
              <RequireAuth adminOnly>
                <AdminApp />
              </RequireAuth>
            }
          />
        <Route path="/login" element={<AuthPage mode="login" />} />
          <Route path="/register" element={<AuthPage mode="register" />} />
          <Route path="/evo/*" element={<ThemeEntry skin="evo" />} />
          <Route path="/ember/*" element={<ThemeEntry skin="ember" />} />
          <Route path="/apex/*" element={<ThemeEntry skin="apex" />} />
        </Routes>
      </Suspense>

      {/* ⌘K 命令面板：用到 useNavigate，必须挂在 Router 内部 */}
      <AnalyticsTracker />
      <CommandPalette />
      </>
    </BrandContext.Provider>
  );
}
