import { useEffect, useState } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  BarChart3,
  CalendarDays,
  ChevronDown,
  ArrowLeftRight,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Newspaper,
  Radio,
  ShieldHalf,
  Trophy,
  UserRound,
  Users,
  UsersRound,
  MessagesSquare,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { LiveDot } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { formatUnreadBadge, useUnread } from "@/features/chat/useUnread";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { isAdmin, useAuthStore } from "@/store/auth";
import { usePreferencesStore, type Skin } from "@/store/preferences";
import { PreferencesMenu } from "@/components/preferences/PreferencesMenu";
import { NotificationBell } from "@/components/notifications/NotificationBell";

/* --------------------------------------------------------------------------
 * 品牌资源：EVO 分站用自己的三平面图标，apex / ember 仍用品牌 app 图标
 * -------------------------------------------------------------------------- */

const BRAND_ICON = "/assets/brand/app-icon-512.png";
const EVO_LOGO = "/assets/evo/evo.svg";
const EVO_ICON_PNG = "/assets/evo/evo.png";
/** 复用 index.css 里 EVO 的 --accent（#2f7bff），不新造色值。 */
const EVO_MASK_COLOR = "#2f7bff";

/**
 * EVO 分站不做的模块：组队大厅（办赛申请）、聊天、工具箱。
 *
 * 导航里直接不渲染，路由层再兜一层（见 AppShell 的 EVO 重定向）：
 * 老收藏夹、分享出去的链接点进来也只会落到首页，不会停在一个没有入口的空壳页面上。
 */
const EVO_HIDDEN_ROUTES = new Set(["/hall", "/chat", "/tools"]);

/** 只比路径，忽略 query：页脚里 /hall?type=lfg 这种带筛选的链接也要一起藏。 */
function isEvoHidden(to: string): boolean {
  return EVO_HIDDEN_ROUTES.has(to.split("?")[0].replace(/\/+$/, "") || "/");
}

/**
 * 页签图标跟着皮肤走。
 *
 * index.html 里的 <link rel="icon"> 是静态标签，浏览器只认 DOM 不认 React state，
 * 所以只能在这里按皮肤改 href；原始 href / color 记在 dataset 上，
 * 切回 apex / ember 时原样还原，免得页签停在上一套皮肤。
 */
function useSkinIcon(skin: Skin) {
  useEffect(() => {
    const icons = Array.from(
      document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="shortcut icon"]'),
    );
    for (const link of icons) {
      const original = link.dataset.skinHref ?? link.getAttribute("href") ?? "";
      link.dataset.skinHref = original;
      // PNG 兜底那条要跟着换成 evo.png：href 换成 SVG、type 还写 image/png，浏览器会直接忽略
      const evoHref = link.type === "image/png" ? EVO_ICON_PNG : EVO_LOGO;
      link.setAttribute("href", skin === "evo" ? evoHref : original);
    }

    // Safari 固定标签页读 mask-icon，颜色写死在 index.html 里是品牌红，EVO 下要一起换
    const mask = document.head.querySelector<HTMLLinkElement>('link[rel="mask-icon"]');
    if (mask) {
      const originalHref = mask.dataset.skinHref ?? mask.getAttribute("href") ?? "";
      const originalColor = mask.dataset.skinColor ?? mask.getAttribute("color") ?? "";
      mask.dataset.skinHref = originalHref;
      mask.dataset.skinColor = originalColor;
      mask.setAttribute("href", skin === "evo" ? EVO_LOGO : originalHref);
      mask.setAttribute("color", skin === "evo" ? EVO_MASK_COLOR : originalColor);
    }
  }, [skin]);
}

interface NavEntry {
  to: string;
  labelKey: string;
  icon: LucideIcon;
  end?: boolean;
}

/**
 * 聊天入口的未读红点。
 *
 * 只在 count > 0 时渲染：0 留一个空点在那儿只会让人以为「有东西」。
 * 99+ 的截断交给 formatUnreadBadge，这里只管排版与配色。
 */
function ChatUnreadBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      aria-label={`${count} 条聊天未读`}
      className={cn(
        "inline-flex h-4 min-w-4 shrink-0 items-center justify-center bg-ember px-1 font-mono text-[11px] leading-none tabular-nums text-[color:var(--on-accent)]",
        className,
      )}
    >
      {formatUnreadBadge(count)}
    </span>
  );
}

/** 非 ALGS 皮肤仍在顶部横向平铺这组导航。 */
const NAV: NavEntry[] = [
  { to: "/", labelKey: "nav.home", icon: LayoutDashboard, end: true },
  { to: "/tournaments", labelKey: "nav.tournaments", icon: Trophy },
  { to: "/calendar", labelKey: "nav.calendar", icon: CalendarDays },
  { to: "/news", labelKey: "nav.news", icon: Newspaper },
  { to: "/points", labelKey: "nav.points", icon: BarChart3 },
  { to: "/teams", labelKey: "nav.teams", icon: Users },
  { to: "/transfers", labelKey: "nav.transfers", icon: ArrowLeftRight },
  { to: "/hall", labelKey: "nav.hall", icon: UsersRound },
  { to: "/chat", labelKey: "nav.chat", icon: MessagesSquare },
  { to: "/tools", labelKey: "nav.tools", icon: Wrench },
  { to: "/feedback", labelKey: "nav.feedback", icon: MessageSquare },
];

/** ALGS 侧栏：分组 + 赛事状态快捷筛选（不是装饰链接）。 */
interface SidebarEntry {
  to: string;
  labelKey: string;
  end?: boolean;
  children?: { to: string; label: string }[];
}

const TOURNAMENT_SERIES = [
  { to: "/tournaments?status=ongoing", label: "进行中" },
  { to: "/tournaments?status=registering", label: "报名中" },
  { to: "/tournaments?status=finished", label: "已结束" },
];

const SIDEBAR_GROUPS: { key: string; title: string; items: SidebarEntry[] }[] = [
  {
    key: "main",
    title: "主菜单",
    items: [
      { to: "/", labelKey: "nav.home", end: true },
      { to: "/tournaments", labelKey: "nav.tournaments", children: TOURNAMENT_SERIES },
      { to: "/calendar", labelKey: "nav.calendar" },
    ],
  },
  {
    key: "community",
    title: "社区",
    items: [
      { to: "/news", labelKey: "nav.news" },
      { to: "/teams", labelKey: "nav.teams" },
      { to: "/transfers", labelKey: "nav.transfers" },
      { to: "/hall", labelKey: "nav.hall" },
      { to: "/chat", labelKey: "nav.chat" },
      { to: "/points", labelKey: "nav.points" },
    ],
  },
  {
    key: "ops",
    title: "运营",
    items: [
      { to: "/tools", labelKey: "nav.tools" },
      { to: "/feedback", labelKey: "nav.feedback" },
    ],
  },
];

const ADMIN_HREF = "/admin";

const FOOTER_LINKS: { title: string; links: { to: string; label: string }[] }[] = [
  {
    title: "竞技",
    links: [
      { to: "/tournaments", label: "赛事矩阵" },
      { to: "/calendar", label: "作战日历" },
      { to: "/hall?type=lfg", label: "组队大厅" },
      { to: "/tools", label: "工具箱" },
      { to: "/feedback", label: "反馈建议" },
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

/**
 * EVO 页脚链接：同一份清单去掉已隐藏的模块。
 * 不滤掉的话，页脚里的「组队大厅 / 工具箱」点下去只会被重定向回首页，链接等于摆设。
 */
const EVO_FOOTER_LINKS = FOOTER_LINKS.map((group) => ({
  ...group,
  links: group.links.filter((link) => !isEvoHidden(link.to)),
})).filter((group) => group.links.length > 0);

/* --------------------------------------------------------------------------
 * 顶部 ticker · 36px 红黑分段（窄屏横向滚动，不做循环滚动动画）
 * -------------------------------------------------------------------------- */

function AlgsTicker() {
  return (
    <div className="algs-ticker" aria-label="赛事状态条">
      <span className="algs-ticker-cell is-lead">SPLIT 1</span>
      <span className="algs-ticker-cell">20 SQUADS</span>
      <span className="algs-ticker-cell">MATCH POINT</span>
      <span className="algs-ticker-cell is-live">
        <span className="algs-ticker-dot" aria-hidden="true" />
        LIVE
      </span>
      <span className="algs-ticker-spacer" aria-hidden="true" />
      <span className="algs-ticker-cell is-tail">
        APEXNEXUS · COMMUNITY SERIES · YEAR 6
      </span>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 页脚 · 三皮肤三套版式（亮色一律用 bg-panel / bg-panel-2 / 纯色平面）
 * -------------------------------------------------------------------------- */

function FooterStatusList({ className }: { className?: string }) {
  return (
    <ul className={cn("space-y-2 font-mono text-[12px] uppercase tracking-[0.16em] text-muted", className)}>
      <li className="flex items-center gap-2">
        <Radio className="h-3 w-3 shrink-0 text-ion" /> SSE 实时积分 · 免刷新跳分
      </li>
      <li className="flex items-center gap-2">
        <ShieldHalf className="h-3 w-3 shrink-0 text-flare" /> 房间码仅对已签到队伍可见
      </li>
      <li className="flex items-center gap-2">
        <Trophy className="h-3 w-3 shrink-0 text-ember" /> ALGS 名次分 + 击杀分 + 赛点制
      </li>
    </ul>
  );
}

/** APEX：4 列遥测风格 */
function ApexFooter() {
  return (
    <footer className="relative border-t border-line/70 bg-panel">
      <div className="fx-tel-line h-px w-full opacity-50" />
      <div className="mx-auto w-full max-w-[1680px] px-4 py-10 sm:px-6 lg:px-10">
        <div className="grid gap-8 md:grid-cols-12">
          <div className="md:col-span-6 lg:col-span-5">
            <div className="flex items-center gap-3">
              <img src="/assets/brand/app-icon-512.png" alt="" className="h-8 w-8 opacity-80" loading="lazy" decoding="async" />
              <div>
                <div className="font-display text-base font-bold uppercase tracking-[0.2em] text-ink">
                  Apex<span className="text-ember">Nexus</span>
                </div>
                <p className="mt-1 font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
                  20 队 · 60 席 · 一个指挥中枢
                </p>
              </div>
            </div>
            <p className="mt-4 max-w-sm text-xs leading-relaxed text-muted">
              为 Apex 英雄社区赛而生的报名、集结与赛事实时指挥平台。名额锁定、自动签到、房间码保险箱与 ALGS
              计分引擎，一套流程跑完整个赛季。
            </p>
            <p className="mt-3 text-[12px] text-muted/80">
              社区驱动 · 非官方粉丝项目 · 与 EA / Respawn 无隶属关系
            </p>
          </div>

          {FOOTER_LINKS.map((group) => (
            <div key={group.title} className="md:col-span-3 lg:col-span-2">
              <div className="font-mono text-[12px] uppercase tracking-[0.28em] text-ember/80">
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
            <div className="font-mono text-[12px] uppercase tracking-[0.28em] text-ion/80">系统状态</div>
            <FooterStatusList className="mt-3" />
          </div>
        </div>

        <div className="mt-8 flex flex-col gap-2 border-t border-line/60 pt-5 font-mono text-[12px] uppercase tracking-[0.2em] text-muted sm:flex-row sm:items-center sm:justify-between">
          <span>© {new Date().getFullYear()} ApexNexus · Community Ops System</span>
          <span>Build for the drop · 20 teams / 60 seats</span>
        </div>
      </div>
    </footer>
  );
}

/** EMBER：居中品牌 + 缎带分隔 + 两列链接 + 暖色大圆角 */
function EmberFooter() {
  return (
    <footer className="relative mt-6 overflow-hidden border-t border-line/70 bg-panel [border-top-left-radius:var(--radius-lg)] [border-top-right-radius:var(--radius-lg)]">
      <div className="ember-divider h-[3px] w-full opacity-80" />
      <div className="mx-auto w-full max-w-[1100px] px-4 py-14 text-center sm:px-6 lg:px-10">
        <div className="flex flex-col items-center gap-3">
          <img src="/assets/brand/app-icon-512.png" alt="" className="h-11 w-11 opacity-90" loading="lazy" decoding="async" />
          <div className="font-display text-xl font-bold uppercase tracking-[0.3em] text-ink">
            Apex<span className="text-ember">Nexus</span>
          </div>
          <p className="font-mono text-[12px] uppercase tracking-[0.3em] text-muted">
            20 队 · 60 席 · 一个指挥中枢
          </p>
        </div>

        <div className="ember-divider mx-auto my-8 h-px w-full max-w-lg opacity-60" />

        <p className="mx-auto max-w-xl text-[13px] leading-relaxed text-muted">
          为 Apex 英雄社区赛而生的报名、集结与赛事实时指挥平台。名额锁定、自动签到、房间码保险箱与 ALGS
          计分引擎，一套流程跑完整个赛季。
        </p>

        <div className="mx-auto mt-8 grid max-w-xl gap-8 text-left sm:grid-cols-2 sm:gap-6">
          {FOOTER_LINKS.map((group) => (
            <div key={group.title} className="[border-radius:var(--radius-lg)] bg-panel-2 px-5 py-5">
              <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ember">
                {group.title}
              </div>
              <ul className="mt-3.5 space-y-2.5">
                {group.links.map((link) => (
                  <li key={`${group.title}-${link.label}`}>
                    <Link
                      to={link.to}
                      className="font-display text-sm tracking-[0.06em] text-muted transition-colors hover:text-ink"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-2">
          {[
            { icon: Radio, text: "SSE 实时积分", tone: "text-ion" },
            { icon: ShieldHalf, text: "房间码保险箱", tone: "text-flare" },
            { icon: Trophy, text: "ALGS 计分引擎", tone: "text-ember" },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <span
                key={item.text}
                className="inline-flex items-center gap-2 bg-panel-2 px-4 py-2 font-mono text-[12px] uppercase tracking-[0.18em] text-muted [border-radius:999px]"
              >
                <Icon className={cn("h-3 w-3", item.tone)} /> {item.text}
              </span>
            );
          })}
        </div>

        <p className="mt-8 text-[13px] leading-relaxed text-muted/80">
          社区驱动 · 非官方粉丝项目 · 与 EA / Respawn 无隶属关系
        </p>
        <div className="mt-3 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
          © {new Date().getFullYear()} ApexNexus · Community Ops System
        </div>
      </div>
    </footer>
  );
}

/** EVO：黑 / 白 / 蓝 三平面横条，0 圆角、左对齐大字号 */
function EvoFooter() {
  return (
    <footer className="relative border-t border-line/70">
      <div className="mx-auto w-full max-w-[1680px] border-x border-line/60">
        <div className="grid grid-cols-12">
          {/* 平面一 · 黑（亮色模式下自动反转为白底黑字） */}
          <div className="evo-plane-ink col-span-12 border-b border-line/60 px-4 py-10 sm:px-6 lg:col-span-5 lg:border-b-0 lg:border-r lg:px-10">
            <div className="flex items-center gap-3">
              <img src={EVO_LOGO} alt="" className="h-9 w-9" loading="lazy" decoding="async" />
              <div className="font-display text-3xl font-bold uppercase leading-none tracking-[0.08em] sm:text-4xl">
                EVO CUP
              </div>
            </div>
            <p className="mt-5 max-w-md text-[13px] leading-relaxed opacity-75">
              为 Apex 英雄社区赛而生的报名、集结与赛事实时指挥平台。名额锁定、自动签到、房间码保险箱与 ALGS
              计分引擎，一套流程跑完整个赛季。
            </p>
            <div className="evo-hairline mt-6 inline-flex items-center gap-2 border px-3 py-1.5 font-mono text-[12px] uppercase tracking-[0.24em] opacity-80">
              20 TEAMS / 60 SEATS
            </div>
          </div>

          {/* 平面二 · 白（0 圆角纸面，链接与状态左对齐） */}
          <div className="evo-plane-paper col-span-12 px-4 py-10 sm:px-6 lg:col-span-4 lg:px-8">
            <div className="grid grid-cols-2 gap-6">
              {EVO_FOOTER_LINKS.map((group) => (
                <div key={group.title}>
                  <div className="font-mono text-[12px] uppercase tracking-[0.28em] opacity-70">
                    {group.title}
                  </div>
                  <ul className="mt-3.5 space-y-2.5">
                    {group.links.map((link) => (
                      <li key={`${group.title}-${link.label}`}>
                        <Link
                          to={link.to}
                          className="font-display text-sm tracking-[0.04em] opacity-80 transition-opacity hover:opacity-100"
                        >
                          {link.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <p className="evo-hairline mt-6 border-t pt-4 font-mono text-[12px] uppercase leading-relaxed tracking-[0.16em] opacity-70">
              社区驱动 · 非官方粉丝项目 · 与 EA / Respawn 无隶属关系
            </p>
          </div>

          {/* 平面三 · EVO 蓝 */}
          <div className="evo-plane-blue col-span-12 px-4 py-10 sm:px-6 lg:col-span-3 lg:px-8">
            <div className="font-mono text-[12px] uppercase tracking-[0.3em] opacity-80">SYS / STATUS</div>
            <div className="mt-4 font-display text-2xl font-bold uppercase leading-[0.95]">
              Community
              <br />
              Ops System
            </div>
            <ul className="mt-6 space-y-2 font-mono text-[12px] uppercase tracking-[0.14em] opacity-90">
              <li>SSE · 实时跳分</li>
              <li>ALGS · 名次分 + 击杀分</li>
              <li>20 队 · 名额锁定</li>
            </ul>
            <div className="mt-6 font-mono text-[12px] uppercase tracking-[0.2em] opacity-90">
              © {new Date().getFullYear()} ApexNexus
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}

function NavItem({
  to,
  label,
  end,
  badge,
}: {
  to: string;
  label: string;
  end?: boolean;
  badge?: number;
}) {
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
          <ChatUnreadBadge count={badge ?? 0} className="ml-1.5" />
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

/** 侧栏 / 抽屉共用的一组分组导航（ALGS 皮肤）。 */
function SidebarNav({
  seriesOpen,
  onToggleSeries,
  onNavigate,
  chatUnread,
}: {
  seriesOpen: boolean;
  onToggleSeries: () => void;
  onNavigate?: () => void;
  /** 「聊天」入口的未读红点；其它入口不显示，避免整条侧栏都是数字。 */
  chatUnread?: number;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  // 自建角色（base=admin/maintainer）在 isAdmin 里不算后台；
  // 这里用 /me/permissions 兜底，否则给了权限主页也没有「后台」入口。
  const [staffAccess, setStaffAccess] = useState(false);
  useEffect(() => {
    if (!token || !user) {
      setStaffAccess(false);
      return;
    }
    let alive = true;
    void fetch("/api/me/permissions", {
      headers: { Authorization: "Bearer " + token },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!alive || !body) return;
        const list = body?.data?.permissions ?? [];
        setStaffAccess(Array.isArray(list) && list.length > 0);
      })
      .catch(() => {
        if (alive) setStaffAccess(false);
      });
    return () => {
      alive = false;
    };
  }, [token, user]);
  const admin = isAdmin(user) || staffAccess;
  // 「我的赛事」只对能办赛的人显示：organizer（主播/爱好者）与后台人员。
  const organizer = admin || user?.role === "organizer";

  return (
    <>
      {SIDEBAR_GROUPS.map((group) => (
        <div key={group.key} className="algs-side-group">
          <div className="algs-side-group-title">{group.title}</div>
          {group.items.map((item) => (
            <div key={`${group.key}-${item.to}`}>
              <div className="flex items-stretch">
                <NavLink
                  to={item.to}
                  end={item.end}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn("algs-side-link flex-1", isActive && "is-active")
                  }
                >
                  {t(item.labelKey)}
                  {item.to === "/chat" ? (
                    <ChatUnreadBadge count={chatUnread ?? 0} className="ml-auto" />
                  ) : null}
                </NavLink>
                {item.children ? (
                  <button
                    type="button"
                    onClick={onToggleSeries}
                    aria-expanded={seriesOpen}
                    aria-label={seriesOpen ? "收起赛事系列" : "展开赛事系列"}
                    className={cn("algs-side-toggle", seriesOpen && "is-open")}
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              {item.children && seriesOpen ? (
                <div className="algs-side-sub">
                  {item.children.map((child) => (
                    <Link
                      key={child.label}
                      to={child.to}
                      onClick={onNavigate}
                      className="algs-side-sub-link"
                    >
                      <span className="h-px w-2.5 shrink-0 bg-line" aria-hidden="true" />
                      {child.label}
                    </Link>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ))}

      {organizer ? (
        <div className="algs-side-group">
          <div className="algs-side-group-title">办赛</div>
          <NavLink
            to="/organizer"
            onClick={onNavigate}
            className={({ isActive }) => cn("algs-side-link", isActive && "is-active")}
          >
            {t("nav.organizer", "我的赛事")}
          </NavLink>
        </div>
      ) : null}

      {admin ? (
        <div className="algs-side-group">
          <div className="algs-side-group-title">后台</div>
          <a href={ADMIN_HREF} className="algs-side-link">
            {t("nav.admin")}
          </a>
        </div>
      ) : null}
    </>
  );
}

export function AppShell() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const skin = usePreferencesStore((state) => state.skin);
  // 页签图标跟皮肤走（apex / ember 还原品牌图标，EVO 换三平面图标）
  useSkinIcon(skin);
  // AppShell 是常驻外壳：未读轮询只在它这里挂一次（useUnread 内部是进程级单例，不按组件数翻倍）。
  const chatUnreadState = useUnread();
  const [menuOpen, setMenuOpen] = useState(false);
  const [seriesOpen, setSeriesOpen] = useState(true);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (location.pathname.startsWith("/tournaments")) setSeriesOpen(true);
  }, [location.pathname]);

  const handleLogout = () => {
    logout();
    setMenuOpen(false);
    toast.success("已退出登录");
    navigate("/");
  };

  const admin = isAdmin(user);
  // 顶部导航与侧栏共用同一个口径：能办赛的人才看到「我的赛事」。
  const organizer = admin || user?.role === "organizer";
  const isApex = skin === "apex";
  const isEvo = skin === "evo";

  // EVO 分站不做的模块没有导航入口，直接手输地址 / 点旧链接进来就回首页，
  // 别让人停在一个「导航里根本没有这一项」的页面上。
  if (isEvo && EVO_HIDDEN_ROUTES.has(location.pathname.replace(/\/+$/, "") || "/")) {
    return <Navigate to="/" replace />;
  }

  // 进入 /chat 就清零：用户已经在频道页了，红点还亮着只会让人以为「还有没看的」。
  const chatUnread = location.pathname.startsWith("/chat") ? 0 : chatUnreadState.total;

  // EVO 下先滤掉隐藏模块，顶部导航与移动端抽屉共用这一份（后面 /organizer 另外追加）。
  const nav = isEvo ? NAV.filter((item) => !isEvoHidden(item.to)) : NAV;

  return (
    <div className={cn("relative min-h-screen", isApex && "algs-shell")}>
      <div className="pointer-events-none fixed inset-0 hud-noise opacity-70" />
      <div className="pointer-events-none fixed inset-0 hud-grid opacity-[0.1] [mask-image:radial-gradient(ellipse_at_top,black,transparent_62%)]" />

      {isApex ? (
        <aside className="algs-side fixed inset-y-0 left-0 z-40 hidden w-[200px] flex-col lg:flex">
          {/* 与顶部 ticker 对齐的 36px 窄条 */}
          <div className="h-9 shrink-0 border-b border-line" aria-hidden="true" />

          <Link to="/" className="algs-side-logo shrink-0" aria-label="ApexNexus 首页">
            <img
              src="/assets/brand/app-icon-512.png"
              alt=""
              className="h-7 w-7 shrink-0"
              loading="lazy"
              decoding="async"
            />
            <span className="min-w-0 leading-none">
              <span className="block font-display text-[17px] font-bold uppercase leading-none tracking-[0.1em] text-ink">
                APEX<span className="text-ember">NEXUS</span>
              </span>
              <span className="mt-1 block font-mono text-[11px] uppercase tracking-[0.24em] text-muted">
                community series
              </span>
            </span>
          </Link>

          <nav className="flex-1 overflow-y-auto pb-2">
            <SidebarNav
              seriesOpen={seriesOpen}
              onToggleSeries={() => setSeriesOpen((open) => !open)}
              chatUnread={chatUnread}
            />
          </nav>

          <div className="algs-side-foot shrink-0">
            <div className="font-mono text-[11px] uppercase tracking-[0.3em] text-muted">账号</div>
            {user ? (
              <>
                <Link
                  to="/profile"
                  className="mt-2 flex items-center gap-2 border border-line/70 px-2 py-1.5 transition-colors hover:border-ember/50"
                >
                  {user.avatarUrl ? (
                    <img src={user.avatarUrl} alt="" className="h-6 w-6 shrink-0 object-cover" loading="lazy" decoding="async" />
                  ) : (
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center bg-white/5 text-muted">
                      <UserRound className="h-3 w-3" />
                    </span>
                  )}
                  <span className="min-w-0">
                    <span className="block truncate font-display text-[13px] font-semibold uppercase tracking-[0.08em] text-ink">
                      {user.username}
                    </span>
                    <span className="block font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                      {admin ? "leader · admin" : "player"}
                    </span>
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="mt-2 inline-flex items-center gap-1.5 font-mono text-[13px] uppercase tracking-[0.22em] text-muted transition-colors hover:text-ember"
                >
                  <LogOut className="h-3 w-3" /> 退出登录
                </button>
              </>
            ) : (
              <div className="mt-2 flex gap-2">
                <Link
                  to="/login"
                  className="flex-1 border border-line/80 px-2 py-2 text-center font-display text-[13px] font-semibold uppercase tracking-[0.12em] text-ink transition-colors hover:border-ember/60 hover:text-ember"
                >
                  {t("nav.login")}
                </Link>
                <Link
                  to="/register"
                  className="flex-1 bg-ember px-2 py-2 text-center font-display text-[13px] font-semibold uppercase tracking-[0.12em] text-[color:var(--on-accent)] transition-colors hover:bg-ember-soft"
                >
                  {t("nav.register")}
                </Link>
              </div>
            )}

            <div className="mt-4 flex items-center justify-between border-t border-line/70 pt-3">
              <span className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">外观 / 语言</span>
              <PreferencesMenu align="left" />
            </div>
          </div>
        </aside>
      ) : null}

      <div className={isApex ? "lg:pl-[200px]" : undefined}>
        <header className="sticky top-0 z-40">
          {isApex ? <AlgsTicker /> : <div className="fx-tel-line h-px w-full opacity-80" />}
          <div
            className={cn(
              "border-b border-line/70 bg-void/80 backdrop-blur-xl supports-[backdrop-filter]:bg-void/70",
              isApex && "algs-header",
            )}
          >
            <div className="mx-auto flex h-16 w-full max-w-[1680px] items-center gap-3 px-4 sm:px-6 lg:px-10">
              <Link
                to="/"
                className={cn("group flex shrink-0 items-center gap-3", isApex && "lg:hidden")}
                aria-label={isEvo ? "EVO CUP 玩家社区首页" : "ApexNexus 首页"}
              >
                <span className="relative flex h-10 w-10 items-center justify-center">
                  <span className="absolute inset-0 bg-ember/25 blur-lg opacity-60 transition-opacity duration-300 group-hover:opacity-100" />
                  <img
                    // EVO 分站换三平面图标；这里不给 alt，旁边的字标已经把品牌念出来了
                    src={isEvo ? EVO_LOGO : BRAND_ICON}
                    alt=""
                    className="relative h-9 w-9"
                    loading="lazy"
                    decoding="async"
                  />
                </span>
                <span className="leading-none">
                  <span className="block font-display text-lg font-bold uppercase tracking-[0.18em] text-white">
                    {isEvo ? (
                      "EVO CUP"
                    ) : (
                      <>
                        Apex<span className="text-ember">Nexus</span>
                      </>
                    )}
                  </span>
                  <span className="mt-1 hidden font-mono text-[11px] uppercase tracking-[0.32em] text-muted sm:block">
                    {isEvo ? "玩家社区 · player community" : "指挥中枢 · community ops"}
                  </span>
                </span>
              </Link>

              <nav className={cn("hidden h-16 flex-1 items-center justify-center", !isApex && "lg:flex")}>
                {nav.map((item) => (
                  <NavItem
                    key={item.to}
                    to={item.to}
                    label={t(item.labelKey)}
                    end={item.end}
                    badge={item.to === "/chat" ? chatUnread : undefined}
                  />
                ))}
                {organizer ? (
                  <NavItem to="/organizer" label={t("nav.organizer", "我的赛事")} />
                ) : null}
                {admin && !isApex ? (
                  <a
                    href={ADMIN_HREF}
                    className="relative flex h-16 items-center px-3 font-display text-[13px] font-semibold uppercase tracking-[0.18em] text-ember transition-colors hover:text-ember-soft"
                  >
                    {t("nav.admin")}
                  </a>
                ) : null}
              </nav>

              {isApex ? (
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  <span className="mr-2 hidden items-center gap-2 border-r border-line/70 pr-3 font-mono text-[11px] uppercase tracking-[0.26em] text-muted xl:flex">
                    SPLIT 1 · 20 SQUADS · 60 SEATS
                  </span>
                  <NotificationBell />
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
              ) : (
                <div className="ml-auto flex shrink-0 items-center gap-2 lg:ml-0">
                  {/* 「20 队 / ALGS」是主皮肤的口径；EVO 分站只留实时通道状态，别把 ALGS 挂到 EVO 头上 */}
                  <div className="mr-2 hidden items-center gap-3 border-l border-line/70 pl-4 font-mono text-[12px] uppercase tracking-[0.2em] text-muted 2xl:flex">
                    <LiveDot label="SSE LIVE" />
                    {isEvo ? null : (
                      <>
                        <span className="text-line">/</span>
                        <span>20 队</span>
                        <span className="text-line">/</span>
                        <span>ALGS</span>
                      </>
                    )}
                  </div>

                  <NotificationBell />
                  <PreferencesMenu />

                  {user ? (
                    <div className="hidden items-center gap-2 sm:flex">
                      <Link
                        to="/profile"
                        className="clip-notch-sm flex items-center gap-2 border border-line/80 bg-white/[0.03] py-1.5 pl-1.5 pr-3 transition-colors hover:border-ember/40"
                      >
                        {user.avatarUrl ? (
                          <img src={user.avatarUrl} alt="" className="h-7 w-7 object-cover" loading="lazy" decoding="async" />
                        ) : (
                          <span className="flex h-7 w-7 items-center justify-center bg-white/5 text-muted">
                            <UserRound className="h-3.5 w-3.5" />
                          </span>
                        )}
                        <span className="max-w-28 truncate font-mono text-[12px] text-ink">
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
              )}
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
                  {isApex ? (
                    <div className="algs-drawer max-h-[70vh] overflow-y-auto px-3 py-3">
                      <SidebarNav
                        seriesOpen={seriesOpen}
                        onToggleSeries={() => setSeriesOpen((open) => !open)}
                        onNavigate={() => setMenuOpen(false)}
                        chatUnread={chatUnread}
                      />
                      <div className="mt-4 flex gap-2 border-t border-line/70 pt-3">
                        <PreferencesMenu align="left" />
                        {user ? (
                          <>
                            <Link to="/profile" className="flex-1" onClick={() => setMenuOpen(false)}>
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
                            <Link to="/login" className="flex-1" onClick={() => setMenuOpen(false)}>
                              <Button variant="secondary" size="sm" className="w-full">
                                登录
                              </Button>
                            </Link>
                            <Link to="/register" className="flex-1" onClick={() => setMenuOpen(false)}>
                              <Button size="sm" className="w-full">
                                注册
                              </Button>
                            </Link>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <nav className="space-y-1 px-4 py-4">
                      {nav.map((item) => {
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
                            {item.to === "/chat" ? (
                              <ChatUnreadBadge count={chatUnread} className="ml-auto" />
                            ) : null}
                          </NavLink>
                        );
                      })}

                      {admin ? (
                        <a
                          href={ADMIN_HREF}
                          className="flex items-center gap-3 border-l-2 border-ember bg-ember/10 px-3 py-2.5 font-display text-sm uppercase tracking-[0.16em] text-ember"
                        >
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
                  )}
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        </header>

        <main className="relative mx-auto min-h-[calc(100vh-18rem)] w-full max-w-[1680px] px-4 py-8 sm:px-6 sm:py-10 lg:px-10">
          <Outlet />
        </main>

        {skin === "ember" ? <EmberFooter /> : skin === "evo" ? <EvoFooter /> : <ApexFooter />}
      </div>
    </div>
  );
}
