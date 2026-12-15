import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  CalendarDays,
  ChevronRight,
  CornerDownLeft,
  LayoutDashboard,
  Newspaper,
  Search,
  ShieldHalf,
  MessageSquare,
  Swords,
  UsersRound,
  Wrench,
  Trophy,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  useCommandState,
} from "cmdk";

import { api, qk } from "@/lib/api";
import { fromNow, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { NewsPost, TeamView, TournamentView } from "@/lib/types";
import { useBrand } from "@/lib/brand";

/** 与 cmdk 的 CommandFilter 同签名。 */
type PaletteFilter = (value: string, search: string, keywords?: string[]) => number;

interface PageEntry {
  to: string;
  labelKey: string;
  icon: LucideIcon;
  /** 额外的中英文别名，供搜索命中。 */
  extra: string;
}

/** 页面组：与 AppShell 导航一一对应（含后台）。 */
const PAGES: PageEntry[] = [
  { to: "/", labelKey: "nav.home", icon: LayoutDashboard, extra: "home index 首页 指挥中心 主页" },
  { to: "/tournaments", labelKey: "nav.tournaments", icon: Trophy, extra: "tournament tournaments events 赛事 比赛 报名" },
  { to: "/calendar", labelKey: "nav.calendar", icon: CalendarDays, extra: "calendar schedule 日历 赛程 报名截止" },
  { to: "/news", labelKey: "nav.news", icon: Newspaper, extra: "news posts 资讯 新闻 公告" },
  { to: "/points", labelKey: "nav.points", icon: BarChart3, extra: "points standings ranking 积分 排名 榜单" },
  { to: "/teams", labelKey: "nav.teams", icon: Users, extra: "teams squad 战队 小队 队伍" },
  { to: "/hall", labelKey: "nav.hall", icon: UsersRound, extra: "hall squad lfg 组队 大厅 自由人 招募 求组" },
  { to: "/tools", labelKey: "nav.tools", icon: Wrench, extra: "tools loadout config weapon 工具箱 武器 画质 启动项" },
  { to: "/feedback", labelKey: "nav.feedback", icon: MessageSquare, extra: "feedback bug feature 反馈 建议 bug" },
  { to: "/admin", labelKey: "nav.admin", icon: ShieldHalf, extra: "admin dashboard backend 后台 管理 运营" },
];

/** 与资讯列表页保持一致（后端 limit 上限 50），直接共用 ["news","all"] 缓存。 */
const NEWS_LIMIT = 50;
const MAX_TOURNAMENTS = 6;
const MAX_NEWS = 5;
const MAX_TEAMS = 5;

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-[1.25rem] items-center justify-center border border-line/80 bg-white/[0.04] px-1 font-mono text-[12px] leading-none text-muted">
      {children}
    </kbd>
  );
}

function Row({
  icon: Icon,
  label,
  meta,
  value,
  keywords,
  onSelect,
}: {
  icon: LucideIcon;
  label: string;
  meta?: string;
  value: string;
  keywords: string[];
  onSelect: () => void;
}) {
  return (
    <CommandItem
      value={value}
      keywords={keywords}
      onSelect={onSelect}
      className={cn(
        "group flex cursor-pointer items-center gap-2.5 px-2.5 py-2 text-sm text-muted outline-none",
        "data-[selected=true]:bg-ember/10 data-[selected=true]:text-ink",
      )}
    >
      <Icon className="h-4 w-4 shrink-0 text-muted/70 group-data-[selected=true]:text-ember" />
      <span className="min-w-0 flex-1 truncate font-display tracking-wide">{label}</span>
      {meta ? (
        <span className="shrink-0 font-mono text-[12px] uppercase tracking-[0.16em] text-muted/60">{meta}</span>
      ) : null}
      <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-data-[selected=true]:opacity-80" />
    </CommandItem>
  );
}

function GroupHeading({ zh, en }: { zh: string; en: string }) {
  return (
    <span>
      {zh}
      <span className="ml-1.5 text-muted/50">/ {en}</span>
    </span>
  );
}

function PaletteLoading({ label }: { label: string }) {
  return (
    <div className="space-y-1.5 px-2 py-2.5">
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="h-7 animate-pulse bg-line/40"
          style={{ animationDelay: `${index * 90}ms` }}
        />
      ))}
      <div className="pt-1 font-mono text-[12px] uppercase tracking-[0.22em] text-muted/60">{label}…</div>
    </div>
  );
}

function PaletteFooter({ isMac }: { isMac: boolean }) {
  const { t } = useTranslation();
  const count = useCommandState((state) => state.filtered.count);
  const search = useCommandState((state) => state.search);

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line/70 bg-void/50 px-3 py-2 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
      <span className="flex items-center gap-1.5">
        <Kbd>
          <ArrowUp className="h-2.5 w-2.5" />
        </Kbd>
        <Kbd>
          <ArrowDown className="h-2.5 w-2.5" />
        </Kbd>
        选择
      </span>
      <span className="flex items-center gap-1.5">
        <Kbd>
          <CornerDownLeft className="h-2.5 w-2.5" />
        </Kbd>
        打开
      </span>
      <span className="flex items-center gap-1.5">
        <Kbd>esc</Kbd>
        {t("common.close")}
      </span>
      <span className="ml-auto text-muted/70">
        {search ? `${count} 项结果` : `${isMac ? "⌘K" : "Ctrl K"} 随时唤起`}
      </span>
    </div>
  );
}

/**
 * ⌘K / Ctrl+K 命令面板：页面 + 赛事 + 资讯 + 战队全库检索，回车跳转。
 * 必须挂在 Router 内部（用 useNavigate）。
 */
export function CommandPalette() {
  const brand = useBrand();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const [isMac] = useState(() => {
    if (typeof navigator === "undefined") return false;
    return /mac|iphone|ipad|ipod/i.test(navigator.userAgent);
  });

  // 全局快捷键：捕获阶段拦截，避免 cmdk 内部按键先吃掉。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (open) event.stopPropagation();
      setOpen((value) => !value);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  /** 中文/英文都走「包含」匹配，比默认的模糊打分更可预测。 */
  const filter = useMemo<PaletteFilter>(
    () => (value, search, keywords) => {
      const needle = search.trim().toLowerCase();
      if (!needle) return 1;
      const haystack = `${value} ${(keywords ?? []).join(" ")}`.toLowerCase();
      return haystack.includes(needle) ? 1 : 0;
    },
    [],
  );

  // 只在打开时取数据，复用页面已有的 query key，缓存共享不重复请求。
  const tournamentsQuery = useQuery({
    queryKey: qk.tournaments(),
    queryFn: () => api.get<{ items: TournamentView[] }>("/tournaments"),
    enabled: open,
  });

  const newsQuery = useQuery({
    queryKey: qk.news(),
    queryFn: () => api.get<{ items: NewsPost[]; total?: number }>(`/news?limit=${NEWS_LIMIT}`),
    enabled: open,
  });

  const teamsQuery = useQuery({
    queryKey: ["teams", "community"],
    queryFn: () => api.get<{ items: TeamView[] }>("/teams"),
    enabled: open,
  });

  const isLoading = tournamentsQuery.isLoading || newsQuery.isLoading || teamsQuery.isLoading;

  const tournaments = (tournamentsQuery.data?.items ?? []).slice(0, MAX_TOURNAMENTS);
  const news = (newsQuery.data?.items ?? []).slice(0, MAX_NEWS);
  const teams = (teamsQuery.data?.items ?? []).slice(0, MAX_TEAMS);

  const go = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  return (
    <>
      {/* 右下角固定触发按钮（移动端隐藏） */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("common.search")}
        className={cn(
          "fixed bottom-5 right-5 z-[60] hidden items-center gap-2 border border-line/80 bg-panel/90 px-3 py-2 font-mono text-[13px] uppercase tracking-[0.18em] text-muted backdrop-blur transition-colors md:inline-flex",
          "shadow-[0_18px_40px_-22px_rgba(0,0,0,0.9)] hover:border-ember/50 hover:text-ink",
        )}
      >
        <Search className="h-3.5 w-3.5" />
        <span className="hidden lg:inline">{t("common.search")}</span>
        <span className="text-line">/</span>
        <span className="flex items-center gap-1">
          {isMac ? <Kbd>⌘</Kbd> : <Kbd>Ctrl</Kbd>}
          <Kbd>K</Kbd>
        </span>
      </button>

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        label={`${t("common.search")} · ${brand.name}`}
        filter={filter}
        vimBindings={false}
        overlayClassName="fixed inset-0 z-[110] bg-void/80 backdrop-blur-sm"
        contentClassName="fixed left-1/2 top-[9vh] z-[120] w-[min(94vw,44rem)] -translate-x-1/2 overflow-hidden border border-line/80 bg-panel/95 shadow-[0_40px_120px_-40px_rgba(0,0,0,0.95)] backdrop-blur-xl"
      >
        <div className="flex items-center gap-2.5 border-b border-line/70 px-3">
          <Search className="h-4 w-4 shrink-0 text-ember" />
          <CommandInput
            placeholder={`${t("common.search")} 页面 · 赛事 · 资讯 · 战队`}
            className="h-12 w-full bg-transparent font-display text-sm tracking-wide text-ink outline-none placeholder:text-muted/60"
          />
          <Kbd>esc</Kbd>
        </div>

        <CommandList
          className={cn(
            "max-h-[min(56vh,24rem)] overflow-y-auto overscroll-contain p-1.5",
            "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2",
            "[&_[cmdk-group-heading]]:font-mono [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:uppercase",
            "[&_[cmdk-group-heading]]:tracking-[0.24em] [&_[cmdk-group-heading]]:text-muted/70",
          )}
        >
          {isLoading ? <PaletteLoading label={t("common.loading")} /> : null}

          {!isLoading ? (
            <CommandEmpty className="px-4 py-10 text-center">
              <div className="mx-auto flex max-w-xs flex-col items-center gap-2">
                <Search className="h-6 w-6 text-muted/60" />
                <p className="font-display text-sm tracking-wide text-ink">{t("common.empty")}</p>
                <p className="text-[13px] leading-relaxed text-muted">
                  没有匹配的页面、赛事、资讯或战队。试试战队标签、赛事名或页面别名。
                </p>
              </div>
            </CommandEmpty>
          ) : null}

          <CommandGroup heading={<GroupHeading zh="页面" en="PAGES" />}>
            {PAGES.map((page) => {
              const label = t(page.labelKey);
              return (
                <Row
                  key={page.to}
                  icon={page.icon}
                  label={label}
                  meta={page.to === "/" ? "/" : page.to}
                  value={`page:${page.to}`}
                  keywords={[label, page.extra]}
                  onSelect={() => go(page.to)}
                />
              );
            })}
          </CommandGroup>

          {tournaments.length > 0 ? (
            <CommandGroup heading={<GroupHeading zh="赛事" en="TOURNAMENTS" />}>
              {tournaments.map((tournament) => (
                <Row
                  key={tournament.id}
                  icon={Trophy}
                  label={tournament.title}
                  meta={statusLabel(tournament.status)}
                  value={`tournament:${tournament.id}`}
                  keywords={[tournament.title, tournament.slug, tournament.status, statusLabel(tournament.status)]}
                  onSelect={() => go(`/tournaments/${tournament.id}`)}
                />
              ))}
            </CommandGroup>
          ) : null}

          {news.length > 0 ? (
            <CommandGroup heading={<GroupHeading zh="资讯" en="NEWS" />}>
              {news.map((post) => (
                <Row
                  key={post.id}
                  icon={Newspaper}
                  label={post.title}
                  meta={fromNow(post.publishedAt)}
                  value={`news:${post.id}`}
                  keywords={[post.title, post.slug, (post.summary ?? "").slice(0, 60), (post.tags ?? []).join(" ")]}
                  onSelect={() => go(`/news/${post.slug}`)}
                />
              ))}
            </CommandGroup>
          ) : null}

          {teams.length > 0 ? (
            <CommandGroup heading={<GroupHeading zh="战队" en="TEAMS" />}>
              {teams.map((team) => (
                <Row
                  key={team.id}
                  icon={Users}
                  label={team.name}
                  meta={team.tag || undefined}
                  value={`team:${team.id}`}
                  keywords={[team.name, team.tag]}
                  onSelect={() => go(`/teams/${team.id}`)}
                />
              ))}
            </CommandGroup>
          ) : null}
        </CommandList>

        <PaletteFooter isMac={isMac} />
      </CommandDialog>
    </>
  );
}

export default CommandPalette;
