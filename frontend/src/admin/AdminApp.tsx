import { NavLink, Navigate, Route, Routes } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  BarChart3,
  FileText,
  LayoutDashboard,
  ScrollText,
  Settings,
  ShieldHalf,
  Swords,
  Trophy,
  Users,
  UsersRound,
} from "lucide-react";

import { PreferencesMenu } from "@/components/preferences/PreferencesMenu";
import { cn } from "@/lib/utils";
import { isAdmin, useAuthStore } from "@/store/auth";

import Dashboard from "./pages/Dashboard";
import News from "./pages/News";
import Analytics from "./pages/Analytics";
import Audit from "./pages/Audit";
import SettingsPage from "./pages/Settings";
import Teams from "./pages/Teams";
import Tournaments from "./pages/Tournaments";
import UsersPage from "./pages/Users";

const NAV = [
  { to: "/admin", label: "总览", icon: LayoutDashboard, end: true },
  { to: "/admin/news", label: "资讯", icon: FileText },
  { to: "/admin/tournaments", label: "赛事", icon: Trophy },
  { to: "/admin/teams", label: "战队", icon: UsersRound },
  { to: "/admin/users", label: "用户", icon: Users },
  { to: "/admin/analytics", label: "站点分析", icon: BarChart3 },
  { to: "/admin/audit", label: "审计日志", icon: ScrollText },
  { to: "/admin/settings", label: "设置", icon: Settings },
];

export function AdminApp() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);

  if (!token || !user || user.role !== "admin") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-void px-6">
        <div className="hud-frame clip-notch-sm w-full max-w-md border border-line bg-panel p-8 text-center">
          <ShieldHalf className="mx-auto h-10 w-10 text-ember" />
          <h1 className="mt-4 font-display text-2xl font-bold text-ink">{t("admin.noPermission")}</h1>
          <p className="mt-2 text-xs text-muted">请先用管理员账号登录前台，再回到此页面。</p>
          <a
            href="/login"
            className="mt-5 inline-flex h-10 items-center bg-ember px-5 font-display text-sm font-semibold uppercase tracking-[0.16em] text-void"
          >
            {t("nav.login")}
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-void text-ink">
      <div className="flex">
        <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-line/70 bg-panel/70 backdrop-blur lg:flex">
          <a href="/" className="flex h-16 items-center gap-3 border-b border-line/70 px-5">
            <img src="/assets/brand/app-icon-512.png" alt="" className="h-8 w-8" />
            <div>
              <div className="font-display text-base font-bold uppercase tracking-[0.16em] text-ink">
                Apex<span className="text-ember">Nexus</span>
              </div>
              <div className="font-mono text-[9px] uppercase tracking-[0.28em] text-muted">admin console</div>
            </div>
          </a>
          <nav className="flex-1 space-y-1 p-3">
            {NAV.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-3 px-3 py-2.5 font-display text-sm tracking-wide transition-colors",
                      isActive
                        ? "bg-ember/10 text-ember border-l-2 border-ember"
                        : "text-muted hover:bg-white/5 hover:text-ink",
                    )
                  }
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </NavLink>
              );
            })}
          </nav>
          <div className="border-t border-line/70 p-3">
            <a
              href="/"
              className="flex items-center gap-2 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted hover:text-ember"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> {t("admin.backToSite")}
            </a>
          </div>
        </aside>

        <div className="min-w-0 flex-1 lg:ml-60">
          <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-line/70 bg-void/85 px-4 backdrop-blur-xl sm:px-6">
            <div className="flex items-center gap-3">
              <Swords className="h-4 w-4 text-ember lg:hidden" />
              <div className="font-display text-lg font-semibold tracking-[0.08em]">
                {t("admin.title")}
              </div>
              <span className="hidden border border-line px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.18em] text-muted sm:inline">
                {user.role}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <PreferencesMenu />
              <div className="flex items-center gap-2 border border-line/80 px-2 py-1.5">
                <span className="font-mono text-[11px] text-ink">{user.username}</span>
              </div>
            </div>
          </header>

          <main className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8">
            <Routes>
              <Route index element={<Dashboard />} />
              <Route path="news" element={<News />} />
              <Route path="tournaments" element={<Tournaments />} />
              <Route path="teams" element={<Teams />} />
              <Route path="users" element={<UsersPage />} />
              <Route path="analytics" element={<Analytics />} />
              <Route path="audit" element={<Audit />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/admin" replace />} />
            </Routes>
          </main>
        </div>
      </div>
    </div>
  );
}

 export default AdminApp;

