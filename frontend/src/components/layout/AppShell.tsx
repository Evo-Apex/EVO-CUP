import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  BarChart3,
  CalendarDays,
  LayoutDashboard,
  LogOut,
  Menu,
  Newspaper,
  Radio,
  ShieldHalf,
  Swords,
  Trophy,
  UserRound,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { LiveDot } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { isAdmin, useAuthStore } from "@/store/auth";
import { PreferencesMenu } from "@/components/preferences/PreferencesMenu";

interface NavEntry {
  to: string;
  labelKey: string;
  icon: LucideIcon;
  end?: boolean;
}

const NAV: NavEntry[] = [
  { to: "/", labelKey: "nav.home", icon: LayoutDashboard, end: true },
  { to: "/tournaments", labelKey: "nav.tournaments", icon: Trophy },
  { to: "/calendar", labelKey: "nav.calendar", icon: CalendarDays },
  { to: "/news", labelKey: "nav.news", icon: Newspaper },
  { to: "/points", labelKey: "nav.points", icon: BarChart3 },
  { to: "/teams", labelKey: "nav.teams", icon: Users },
  { to: "/lft", labelKey: "nav.lft", icon: Swords },
];

const ADMIN_HREF = "/admin.html";

const FOOTER_LINKS: { title: string; links: { to: string; label: string }[] }[] = [
  {
    title: "竞技",
    links: [
      { to: "/tournaments", label: "赛事矩阵" },
      { to: "/calendar", label: "作战日历" },
      { to: "/lft", label: "自由人大厅" },
    ],
  },
  {
    title: "队伍",
    links: [
      { to: "/teams", label: "战队名录" },
      { to: "/teams", label: "三人小队" },
      { to: "/register", label: "注册账号" },
    ],
  },
];

function NavItem({ to, label, end }: { to: string; label: string; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          "relative flex h-16 items-center px-3 font-display text-[13px] font-semibold uppercase tracking-[0.18em] transition-colors",
          isActive ? "text-white" : "text-muted hover:text-ink",
        )
      }
    >
      {({ isActive }) => (
        <>
          <span>{label}</span>
          {isActive ? (
            <motion.span
              layoutId="apex-nav-underline"
              className="absolute inset-x-2 bottom-0 h-[2px] bg-gradient-to-r from-ember via-ember-soft to-flare shadow-[0_0_16px_rgba(255,46,67,0.7)]"
              transition={{ type: "spring", stiffness: 420, damping: 34 }}
            />
          ) : null}
        </>
      )}
    </NavLink>
  );
}

export function AppShell() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  const handleLogout = () => {
    logout();
    setMenuOpen(false);
    toast.success("已退出登录");
    navigate("/");
  };

  const admin = isAdmin(user);

  return (
    <div className="relative min-h-screen">
      <div className="pointer-events-none fixed inset-0 hud-noise opacity-70" />
      <div className="pointer-events-none fixed inset-0 hud-grid opacity-[0.1] [mask-image:radial-gradient(ellipse_at_top,black,transparent_62%)]" />

      <header className="sticky top-0 z-40">
        <div className="fx-tel-line h-px w-full opacity-80" />
        <div className="border-b border-line/70 bg-void/80 backdrop-blur-xl supports-[backdrop-filter]:bg-void/70">
          <div className="mx-auto flex h-16 w-full max-w-[1680px] items-center gap-3 px-4 sm:px-6 lg:px-10">
            <Link to="/" className="group flex shrink-0 items-center gap-3" aria-label="ApexNexus 首页">
              <span className="relative flex h-10 w-10 items-center justify-center">
                <span className="absolute inset-0 bg-ember/25 blur-lg opacity-60 transition-opacity duration-300 group-hover:opacity-100" />
                <img src="/assets/brand/logo-mark.svg" alt="" className="relative h-9 w-9" />
              </span>
              <span className="leading-none">
                <span className="block font-display text-lg font-bold uppercase tracking-[0.18em] text-white">
                  Apex<span className="text-ember">Nexus</span>
                </span>
                <span className="mt-1 hidden font-mono text-[9px] uppercase tracking-[0.32em] text-muted sm:block">
                  指挥中枢 · community ops
                </span>
              </span>
            </Link>

            <nav className="hidden h-16 flex-1 items-center justify-center lg:flex">
              {NAV.map((item) => (
                <NavItem key={item.to} to={item.to} label={t(item.labelKey)} end={item.end} />
              ))}
              {admin ? (
                <a href={ADMIN_HREF} className="relative flex h-16 items-center px-3 font-display text-[13px] font-semibold uppercase tracking-[0.18em] text-ember transition-colors hover:text-ember-soft">
                  {t("nav.admin")}
                </a>
              ) : null}
            </nav>

            <div className="ml-auto flex shrink-0 items-center gap-2 lg:ml-0">
              <div className="mr-2 hidden items-center gap-3 border-l border-line/70 pl-4 font-mono text-[10px] uppercase tracking-[0.2em] text-muted 2xl:flex">
                <LiveDot label="SSE LIVE" />
                <span className="text-line">/</span>
                <span>20 队</span>
                <span className="text-line">/</span>
                <span>ALGS</span>
              </div>

              <PreferencesMenu />

              {user ? (
                <div className="hidden items-center gap-2 sm:flex">
                  <Link
                    to="/profile"
                    className="clip-notch-sm flex items-center gap-2 border border-line/80 bg-white/[0.03] py-1.5 pl-1.5 pr-3 transition-colors hover:border-ember/40"
                  >
                    {user.avatarUrl ? (
                      <img src={user.avatarUrl} alt="" className="h-7 w-7 object-cover" />
                    ) : (
                      <span className="flex h-7 w-7 items-center justify-center bg-white/5 text-muted">
                        <UserRound className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <span className="max-w-28 truncate font-mono text-[11px] text-ink">
                      {user.username}
                    </span>
                    {admin ? <ShieldHalf className="h-3.5 w-3.5 text-ember" /> : null}
                  </Link>
                  <Button variant="ghost" size="icon" aria-label="退出登录" onClick={handleLogout}>
                    <LogOut className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div className="hidden items-center gap-2 sm:flex">
                  <Link to="/login">
                    <Button variant="ghost" size="sm">
                      登录
                    </Button>
                  </Link>
                  <Link to="/register">
                    <Button size="sm">注册</Button>
                  </Link>
                </div>
              )}

              <button
                type="button"
                className="flex h-9 w-9 items-center justify-center border border-line/70 text-muted transition-colors hover:text-ink lg:hidden"
                onClick={() => setMenuOpen((open) => !open)}
                aria-label={menuOpen ? "关闭菜单" : "打开菜单"}
                aria-expanded={menuOpen}
              >
                {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
              </button>
            </div>
          </div>

          <AnimatePresence initial={false}>
            {menuOpen ? (
              <motion.div
                key="mobile-drawer"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.22, ease: [0.2, 0.7, 0.2, 1] }}
                className="overflow-hidden border-t border-line/70 bg-void/95 lg:hidden"
              >
                <nav className="space-y-1 px-4 py-4">
                  {NAV.map((item) => {
                    const Icon = item.icon;
                    return (
                      <NavLink
                        key={item.to}
                        to={item.to}
                        end={item.end}
                        onClick={() => setMenuOpen(false)}
                        className={({ isActive }) =>
                          cn(
                            "flex items-center gap-3 border-l-2 px-3 py-2.5 font-display text-sm uppercase tracking-[0.16em] transition-colors",
                            isActive
                              ? "border-ember bg-ember/10 text-white"
                              : "border-transparent text-muted hover:bg-white/5 hover:text-ink",
                          )
                        }
                      >
                        <Icon className="h-4 w-4" />
                        {t(item.labelKey)}
                      </NavLink>
                    );
                  })}

                  {admin ? (
                    <a href={ADMIN_HREF} className="flex items-center gap-3 border-l-2 border-ember bg-ember/10 px-3 py-2.5 font-display text-sm uppercase tracking-[0.16em] text-ember">
                      <ShieldHalf className="h-4 w-4" /> {t("nav.admin")}
                    </a>
                  ) : null}
                  <div className="mt-3 flex gap-2 border-t border-line/70 pt-3">
                    <PreferencesMenu />

              {user ? (
                      <>
                        <Link to="/profile" className="flex-1">
                          <Button variant="secondary" className="w-full" size="sm">
                            个人资料
                          </Button>
                        </Link>
                        <Button variant="ghost" size="sm" onClick={handleLogout}>
                          退出
                        </Button>
                      </>
                    ) : (
                      <>
                        <Link to="/login" className="flex-1">
                          <Button variant="secondary" size="sm" className="w-full">
                            登录
                          </Button>
                        </Link>
                        <Link to="/register" className="flex-1">
                          <Button size="sm" className="w-full">
                            注册
                          </Button>
                        </Link>
                      </>
                    )}
                  </div>
                </nav>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </header>

      <main className="relative mx-auto min-h-[calc(100vh-18rem)] w-full max-w-[1680px] px-4 py-8 sm:px-6 sm:py-10 lg:px-10">
        <Outlet />
      </main>

      <footer className="relative border-t border-line/70 bg-black/30">
        <div className="fx-tel-line h-px w-full opacity-50" />
        <div className="mx-auto w-full max-w-[1680px] px-4 py-10 sm:px-6 lg:px-10">
          <div className="grid gap-8 md:grid-cols-12">
            <div className="md:col-span-6 lg:col-span-5">
              <div className="flex items-center gap-3">
                <img src="/assets/brand/logo-mark.svg" alt="" className="h-8 w-8 opacity-80" />
                <div>
                  <div className="font-display text-base font-bold uppercase tracking-[0.2em] text-ink">
                    Apex<span className="text-ember">Nexus</span>
                  </div>
                  <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
                    20 队 · 60 席 · 一个指挥中枢
                  </p>
                </div>
              </div>
              <p className="mt-4 max-w-sm text-xs leading-relaxed text-muted">
                为 Apex 英雄社区赛而生的报名、集结与赛事实时指挥平台。原子名额、自动签到、房间码保险箱与 ALGS
                计分引擎，一套流程跑完整个赛季。
              </p>
              <p className="mt-3 text-[11px] text-muted/80">
                社区驱动 · 非官方粉丝项目 · 与 EA / Respawn 无隶属关系
              </p>
            </div>

            {FOOTER_LINKS.map((group) => (
              <div key={group.title} className="md:col-span-3 lg:col-span-2">
                <div className="font-mono text-[10px] uppercase tracking-[0.28em] text-ember/80">
                  {group.title}
                </div>
                <ul className="mt-3 space-y-2">
                  {group.links.map((link) => (
                    <li key={`${group.title}-${link.label}`}>
                      <Link
                        to={link.to}
                        className="font-display text-[13px] tracking-[0.08em] text-muted transition-colors hover:text-ink"
                      >
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}

            <div className="md:col-span-12 lg:col-span-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.28em] text-ion/80">系统状态</div>
              <ul className="mt-3 space-y-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                <li className="flex items-center gap-2">
                  <Radio className="h-3 w-3 text-ion" /> SSE 实时积分 · 免刷新跳分
                </li>
                <li className="flex items-center gap-2">
                  <ShieldHalf className="h-3 w-3 text-flare" /> 房间码仅对已签到队伍可见
                </li>
                <li className="flex items-center gap-2">
                  <Trophy className="h-3 w-3 text-ember" /> ALGS 名次分 + 击杀分 + 赛点制
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-8 flex flex-col gap-2 border-t border-line/60 pt-5 font-mono text-[10px] uppercase tracking-[0.2em] text-muted sm:flex-row sm:items-center sm:justify-between">
            <span>© {new Date().getFullYear()} ApexNexus · Community Ops System</span>
            <span>Build for the drop · 20 teams / 60 seats</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
