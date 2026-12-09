import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

import { AppShell } from "@/components/layout/AppShell";
import { Spinner } from "@/components/ui/misc";
import { useAuthStore } from "@/store/auth";

const AdminApp = lazy(() => import("@/admin/AdminApp"));
const AuthPage = lazy(() => import("@/pages/Auth"));
const CalendarPage = lazy(() => import("@/pages/Calendar"));
const Home = lazy(() => import("@/pages/Home"));
const Lft = lazy(() => import("@/pages/Lft"));
const News = lazy(() => import("@/pages/News"));
const NewsDetail = lazy(() => import("@/pages/NewsDetail"));
const Points = lazy(() => import("@/pages/Points"));
const NotFound = lazy(() => import("@/pages/NotFound"));
const Profile = lazy(() => import("@/pages/Profile"));
const TeamDetail = lazy(() => import("@/pages/TeamDetail"));
const Teams = lazy(() => import("@/pages/Teams"));
const TournamentDetail = lazy(() => import("@/pages/TournamentDetail"));
const Tournaments = lazy(() => import("@/pages/Tournaments"));

function RouteFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <Spinner className="h-6 w-6" />
        <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-muted">
          LOADING SECTOR
        </span>
      </div>
    </div>
  );
}

function RequireAuth({ children, adminOnly = false }: { children: ReactNode; adminOnly?: boolean }) {
  const location = useLocation();
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);

  if (!token) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (adminOnly && user?.role !== "admin") {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Home />} />
          <Route path="tournaments" element={<Tournaments />} />
          <Route path="tournaments/:id" element={<TournamentDetail />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="news" element={<News />} />
          <Route path="news/:slug" element={<NewsDetail />} />
          <Route path="points" element={<Points />} />
          <Route path="teams" element={<Teams />} />
          <Route path="teams/:id" element={<TeamDetail />} />
          <Route path="lft" element={<Lft />} />
          <Route
            path="profile"
            element={
              <RequireAuth>
                <Profile />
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
      </Routes>
    </Suspense>
  );
}