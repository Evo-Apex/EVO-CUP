import { useState } from "react";
import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import { LogOut, Menu, Radio, ShieldHalf, UserRound, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { isAdmin, useAuthStore } from "@/store/auth";

const NAV = [
  { to: "/", label: "指挥中心", end: true },
  { to: "/tournaments", label: "赛事" },
  { to: "/teams", label: "战队" },
  { to: "/lft", label: "自由人" },
];

function NavItem({ to, label, end }: { to: string; label: string; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          "relative px-1 py-2 font-display text-sm font-semibold uppercase tracking-[0.18em] transition-colors",
          isActive ? "text-white" : "text-muted hover:text-ink",
        )
      }
    >
      {({ isActive }) => (
        <>
          {label}
          <span
            className={cn(
              "absolute -bottom-0.5 left-0 h-0.5 w-full origin-left bg-ember transition-transform",
              isActive ? "scale-x-100" : "scale-x-0",
            )}
          />
        </>
      )}
    </NavLink>
  );
}

export function AppShell() {
  const navigate = useNavigate();
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="relative min-h-screen">
      <div className="pointer-events-none fixed inset-0 hud-noise opacity-70" />
      <header className="sticky top-0 z-40 border-b border-line/70 bg-void/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-6 px-4 sm:px-6">
          <Link to="/" className="group flex items-center gap-3" onClick={() => setMenuOpen(false)}>
            <img src="/assets/brand/logo-mark.svg" alt="" className="h-9 w-9" />
            <div className="leading-none">
              <div className="font-display text-xl font-bold uppercase tracking-[0.16em] text-white">
                Apex<span className="text-ember">Nexus</span>
              </div>
              <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.3em] text-muted">
                community ops
              </div>
            </div>
          </Link>

          <nav className="hidden items-center gap-7 md:flex">
            {NAV.map((item) => (
              <NavItem key={item.to} {...item} />
            ))}
            {isAdmin(user) ? <NavItem to="/admin" label="裁判台" /> : null}
          </nav>

          <div className="flex items-center gap-2">
            {user ? (
              <div className="hidden items-center gap-3 sm:flex">
                <Link
                  to="/profile"
                  className="flex items-center gap-2 border border-line/80 bg-white/[0.03] px-2.5 py-1.5 transition-colors hover:border-ember/40"
                >
                  {user.avatarUrl ? (
                    <img src={user.avatarUrl} alt="" className="h-7 w-7 object-cover" />
                  ) : (
                    <span className="flex h-7 w-7 items-center justify-center bg-white/5 text-[10px] text-muted">
                      <UserRound className="h-3.5 w-3.5" />
                    </span>
                  )}
                  <span className="max-w-24 truncate font-mono text-[11px] text-ink">
                    {user.username}
                  </span>
                  {isAdmin(user) ? <ShieldHalf className="h-3.5 w-3.5 text-ember" /> : null}
                </Link>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="退出登录"
                  onClick={() => {
                    logout();
                    toast.success("已退出登录");
                    navigate("/");
                  }}
                >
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
              className="text-muted md:hidden"
              onClick={() => setMenuOpen((open) => !open)}
              aria-label="菜单"
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {menuOpen ? (
          <div className="border-t border-line/70 bg-void/95 px-4 py-3 md:hidden">
            <nav className="flex flex-col gap-1">
              {NAV.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMenuOpen(false)}
                  className="py-2 font-display text-sm uppercase tracking-[0.18em] text-muted"
                >
                  {item.label}
                </Link>
              ))}
              {isAdmin(user) ? (
                <Link
                  to="/admin"
                  onClick={() => setMenuOpen(false)}
                  className="py-2 font-display text-sm uppercase tracking-[0.18em] text-ember"
                >
                  裁判台
                </Link>
              ) : null}
              <div className="mt-2 flex gap-2 border-t border-line/70 pt-3">
                {user ? (
                  <>
                    <Link to="/profile" onClick={() => setMenuOpen(false)} className="flex-1">
                      <Button variant="secondary" className="w-full" size="sm">
                        个人资料
                      </Button>
                    </Link>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        logout();
                        setMenuOpen(false);
                        navigate("/");
                      }}
                    >
                      退出
                    </Button>
                  </>
                ) : (
                  <>
                    <Link to="/login" onClick={() => setMenuOpen(false)} className="flex-1">
                      <Button variant="secondary" size="sm" className="w-full">
                        登录
                      </Button>
                    </Link>
                    <Link to="/register" onClick={() => setMenuOpen(false)} className="flex-1">
                      <Button size="sm" className="w-full">
                        注册
                      </Button>
                    </Link>
                  </>
                )}
              </div>
            </nav>
          </div>
        ) : null}
      </header>

      <main className="relative mx-auto min-h-[calc(100vh-16rem)] max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
        <Outlet />
      </main>

      <footer className="relative border-t border-line/70 bg-black/30">
        <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <img src="/assets/brand/logo-mark.svg" alt="" className="h-7 w-7 opacity-80" />
            <div>
              <div className="font-display text-sm font-semibold uppercase tracking-[0.2em] text-ink">
                ApexNexus
              </div>
              <p className="mt-1 text-[11px] text-muted">
                社区驱动 · 非官方粉丝项目 · 与 EA / Respawn 无隶属关系
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-5 font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
            <span className="inline-flex items-center gap-2">
              <Radio className="h-3 w-3 text-ion" /> SSE 实时积分
            </span>
            <span>ALGS 计分引擎</span>
            <span>20 队原子名额</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
