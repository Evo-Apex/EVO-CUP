import {
  AlertTriangle,
  History,
  IdCard,
  Loader2,
  RefreshCw,
  ShieldHalf,
  Skull,
  Trophy,
} from "lucide-react";
import { Link } from "react-router-dom";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { MemberAvatar, RoleBadge } from "@/features/team/shared";
import { AstraMedal } from "@/features/medals/AstraMedal";
import { LegendIcon } from "@/components/LegendIcon";
import { ApiError } from "@/lib/api";
import { formatFullDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { buildEloTrend, formatEloDelta, type EloHistoryPoint } from "./elo";
import { usePlayerCard, type PlayerCardFallback, type PlayerCardView } from "./usePlayerCard";

/** 分区标题：和站点其它 HUD 区块保持同一套「编号 + 小标签」节奏。 */
function SectionHeading({ index, label, hint }: { index: string; label: string; hint?: string }) {
  return (
    <div className="mb-2 flex items-end justify-between gap-2">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.3em] text-ember/80">{index}</span>
        <h4 className="font-display text-sm font-semibold uppercase tracking-[0.14em] text-ink">{label}</h4>
      </div>
      {hint ? (
        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">{hint}</span>
      ) : null}
    </div>
  );
}

function StatCell({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="clip-notch-sm border border-line/70 bg-void/60 px-3 py-2.5">
      <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">{label}</div>
      <div className={cn("mt-1 font-display text-xl font-bold leading-none tabular-nums", tone ?? "text-ink")}>
        {value}
      </div>
    </div>
  );
}

function Hint({ children }: { children: string }) {
  return <p className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted/60">{children}</p>;
}

/**
 * ELO 极简走势：最近 20 次结算的折线，40px 高、没有坐标轴。
 *
 * 为什么做得这么小：上面的徽章已经回答「现在多少分」，这条线只回答「最近在涨还是在跌」，
 * 所以不标刻度、不写数值；精确读数留给徽章，单次明细留给悬停（+12 / 2026-12-12）。
 * 点数不足 2 个（或走势接口没上线 / 请求失败）时返回 null —— 不占位、不出空白块。
 */
function EloTrend({ history }: { history: EloHistoryPoint[] }) {
  const trend = buildEloTrend(history);
  if (!trend) return null;

  // 每个点一个透明热区，宽度平均分：viewBox 是 0-100，所以一格刚好 100 / 点数。
  const slot = 100 / trend.points.length;
  const last = trend.points[trend.points.length - 1];
  const direction = trend.change > 0 ? "上升" : trend.change < 0 ? "下降" : "持平";

  return (
    <div
      // 上涨取 ember、下跌取 muted：颜色本身就是结论，所以线上不再写数字。
      className={cn("h-10 w-[132px]", trend.rising ? "text-ember" : "text-muted")}
    >
      <svg
        viewBox="0 0 100 40"
        // 横向撑满容器：折线的 stroke 用 non-scaling，才不会跟着被横向拉粗。
        preserveAspectRatio="none"
        className="block h-full w-full"
        role="img"
        aria-label={`ELO 走势：最近 ${trend.points.length} 次结算，${direction} ${Math.abs(trend.change)} 分`}
      >
        {/* 面积填充：一眼看出起伏，又不会盖住卡片底纹 */}
        <path d={trend.area} className="fill-current opacity-10" />
        <polyline
          points={trend.line}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {/* 最新一点画个小圆点；viewBox 横向被拉伸约 1.3 倍，误差不到半像素 */}
        <circle cx={last.x} cy={last.y} r={1.6} fill="currentColor" />
        {/* 每点一个透明竖条：hover 走原生 title，直接看「+12 / 2026-12-12」 */}
        {trend.points.map((point) => (
          <rect
            key={`${point.date}-${point.x}`}
            x={point.x - slot / 2}
            y={0}
            width={slot}
            height={40}
            className="fill-current opacity-0 hover:opacity-20"
          >
            <title>{`${formatEloDelta(point.delta)} / ${point.date || "日期未知"}`}</title>
          </rect>
        ))}
      </svg>
    </div>
  );
}

/** 404 说明这名选手不存在（或已被删除）：给用户一句人话，而不是「请求失败（HTTP 404）」。 */
function errorText(error: Error): string {
  if (error instanceof ApiError && error.status === 404) {
    return "找不到这位选手，可能账号已被删除。";
  }
  return error.message || "选手资料接口暂时不可用，请稍后重试。";
}

function CardSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-live="polite">
      <div className="flex items-center gap-3">
        <div className="h-16 w-16 shrink-0 animate-pulse border border-line/60 bg-white/5" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="h-5 w-1/3 animate-pulse bg-white/5" />
          <div className="h-3 w-1/2 animate-pulse bg-white/5" />
          <div className="h-3 w-2/3 animate-pulse bg-white/5" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="h-16 animate-pulse border border-line/60 bg-white/5" />
        ))}
      </div>
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="h-9 w-full animate-pulse bg-white/5" />
        ))}
      </div>
      <span className="sr-only">正在加载选手卡片</span>
    </div>
  );
}

/** 涨绿跌红；没有变动记录的置灰。 */
function eloDeltaTone(delta: number | null): string {
  if (delta === null) return "text-muted/40";
  if (delta > 0) return "text-success";
  if (delta < 0) return "text-red-400 [[data-mode=light]_&]:text-red-700";
  return "text-muted";
}

/** 战绩表：一场比赛一行（局数 / 总名次 / 击杀 / 积分 / ELO 变动），窄屏横向滚动而不是挤压换行。 */
function RecentMatches({ matches }: { matches: PlayerCardView["recentMatches"] }) {
  if (matches === null) {
    return <Hint>选手战绩接口暂不可用，恢复后这里会显示最近 10 场比赛。</Hint>;
  }
  if (matches.length === 0) {
    return (
      <div className="border border-dashed border-line/70 bg-void/40 px-4 py-6 text-center text-xs text-muted">
        这位选手还没有比赛记录
      </div>
    );
  }

  return (
    <div className="-mx-1 overflow-x-auto px-1">
      <table className="w-full min-w-[560px] border-collapse text-[12px]">
        <thead>
          <tr className="border-b border-line/70 bg-black/20 text-left font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            <th className="px-1.5 py-1.5 font-medium">赛事</th>
            <th className="w-14 px-1.5 py-1.5 text-right font-medium">局数</th>
            <th className="w-14 px-1.5 py-1.5 text-right font-medium">名次</th>
            <th className="w-20 px-1.5 py-1.5 text-right font-medium">队伍击杀</th>
            <th className="w-14 px-1.5 py-1.5 text-right font-medium">积分</th>
            <th className="w-20 px-1.5 py-1.5 text-right font-medium">ELO 变动</th>
          </tr>
        </thead>
        <tbody>
          {matches.map((match) => (
            <tr
              key={match.key}
              className="border-b border-line/40 transition-colors last:border-b-0 hover:bg-white/[0.03]"
            >
              <td className="max-w-[220px] px-1.5 py-2">
                {match.tournamentId ? (
                  <Link
                    to={`/tournaments/${match.tournamentId}`}
                    className="block truncate text-ink transition-colors hover:text-ember"
                    title={match.tournamentTitle || "未命名赛事"}
                  >
                    {match.tournamentTitle || "未命名赛事"}
                  </Link>
                ) : (
                  <span className="block truncate text-ink">{match.tournamentTitle || "未命名赛事"}</span>
                )}
                {match.playedAt ? (
                  <span className="mt-0.5 block font-mono text-[11px] text-muted/60">
                    {formatFullDateTime(match.playedAt)}
                  </span>
                ) : null}
              </td>
              <td className="px-1.5 py-2 text-right font-mono tabular-nums text-muted">{match.games}</td>
              <td className="px-1.5 py-2 text-right font-mono tabular-nums">
                {match.placement > 0 ? (
                  <span className={match.placement === 1 ? "text-[#ffd166]" : "text-ink"}>
                    #{match.placement}
                  </span>
                ) : (
                  <span className="text-muted/40">—</span>
                )}
              </td>
              <td className="px-1.5 py-2 text-right font-mono tabular-nums text-flare">{match.kills}</td>
              <td className="px-1.5 py-2 text-right font-display font-bold tabular-nums text-ember">
                {match.points}
              </td>
              <td className={cn("px-1.5 py-2 text-right font-mono tabular-nums", eloDeltaTone(match.eloDelta))}>
                {match.eloDelta === null ? "—" : formatEloDelta(match.eloDelta)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 战队历史时间线：后端目前只保留「当前在队」记录，所以通常只有一行并带 current 标记。 */
function TeamHistoryTimeline({ items }: { items: PlayerCardView["teamHistory"] }) {
  if (items.length === 0) {
    return <Hint>没有可展示的战队历史。</Hint>;
  }

  return (
    <ol className="relative mt-3 space-y-3 border-l border-line/60 pl-4">
      {items.map((item) => (
        <li key={`${item.teamId}-${item.joinedAt}`} className="relative">
          <span
            aria-hidden
            className={cn(
              "absolute -left-[21px] top-1.5 h-2 w-2 rounded-full border",
              item.current ? "border-ember bg-ember" : "border-line bg-void",
            )}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-display text-[13px] font-semibold tracking-wide text-ink">
              {item.name}
            </span>
            {item.tag ? <Badge tone="muted">{item.tag}</Badge> : null}
            {item.current ? <Badge tone="success">现役</Badge> : null}
          </div>
          <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {item.role === "captain" ? "队长" : "队员"} · 加入于{" "}
            {formatFullDateTime(item.joinedAt)}
          </div>
        </li>
      ))}
    </ol>
  );
}

function PlayerCardBody({ data, degradedReason, retry, isFetching, onNavigate }: {
  data: PlayerCardView;
  degradedReason: Error | null;
  retry: () => void;
  isFetching: boolean;
  /** 点卡片里的战队链接时关掉弹窗，不然会盖在新打开的战队页上。 */
  onNavigate: () => void;
}) {
  const stats = data.stats;
  const matchCount = data.recentMatches?.length ?? 0;
  // 404 说明接口还没上线（后端按路由缺失返回），直接把「HTTP 404」抛给用户没有意义。
  const degradedText = !degradedReason
    ? "接口暂无响应"
    : degradedReason instanceof ApiError && degradedReason.status === 404
      ? "选手资料接口尚未上线"
      : degradedReason.message;

  return (
    <div className="space-y-5">
      {/* 头部：头像 / 用户名 / EA ID / 简介 */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <MemberAvatar name={data.username} avatarUrl={data.avatarUrl} className="h-16 w-16 text-base" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
              {data.username}
            </h3>
            {/* ELO 归选手个人（EVO 计分模式）；没结算过时明确写「暂无」，不留空格 */}
            <div className="flex flex-col items-start gap-1">
              <Badge
                tone={data.elo.hasData ? "flare" : "muted"}
                title="个人 ELO：每场比赛结算一次"
              >
                ELO {data.elo.text}
              </Badge>
              {/* 走势挂在徽章正下方：徽章答「现在多少分」，折线答「最近在涨还是在跌」 */}
              <EloTrend history={data.eloHistory} />
            </div>
            {data.degraded ? <Badge tone="warning">公开资料摘要</Badge> : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] tracking-wide text-muted">
            <span className="text-ink">EA ID：{data.eaId || "未填写"}</span>
            {data.createdAt ? (
              <>
                <span aria-hidden className="text-line">
                  |
                </span>
                <span>入列 {formatFullDateTime(data.createdAt)}</span>
              </>
            ) : null}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            {data.bio || (data.degraded ? "选手资料接口恢复后可查看简介。" : "这位选手还没有写简介。")}
          </p>
        </div>
        <AstraMedal userId={data.userId} compact />
      </div>

      {/* 降级说明：接口 404 / 未上线时，这里给出原因与重试入口 */}
      {data.degraded ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-warning/40 bg-warning/10 px-3 py-2">
          <span className="flex items-start gap-2 text-[12px] leading-relaxed text-warning">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            选手卡片数据暂不可用（{degradedText}），以下为列表页已有的公开信息。
          </span>
          <Button size="sm" variant="outline" onClick={retry} disabled={isFetching}>
            {isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            重试
          </Button>
        </div>
      ) : null}

      {/* 比赛常用传奇：裁判录分时记的，按局数从多到少（2026-12-14 替换掉自己填的「本命传奇」） */}
      <section>
        <SectionHeading index="01" label="比赛常用传奇" />
        {data.matchLegends === null ? (
          <Hint>暂不可用</Hint>
        ) : data.matchLegends.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {data.matchLegends.map((legend) => (
              <li
                key={legend.legend}
                className="clip-notch-sm flex items-center gap-2 border border-line/80 bg-void/50 py-1 pl-1 pr-2.5"
              >
                <LegendIcon icon={legend.icon} className="h-6 w-6 text-ink" />
                <span className="text-[13px] text-ink">{legend.name}</span>
                <span className="font-mono text-[12px] tabular-nums text-muted">{legend.games} 局</span>
              </li>
            ))}
          </ul>
        ) : (
          <Hint>比赛里还没有记录</Hint>
        )}
      </section>

      {/* 当前战队 + 队伍历史 */}
      <section>
        <SectionHeading
          index="02"
          label="战队归属"
          hint={data.teamHistory.length > 0 && !data.degraded ? `${data.teamHistory.length} 段经历` : undefined}
        />
        {data.team ? (
          <div className="clip-notch-sm flex items-center gap-3 border border-line/80 bg-void/50 p-3">
            <TeamLogo src={data.team.logoUrl} name={data.team.name} size="md" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate font-display text-sm font-semibold tracking-[0.06em] text-ink">
                  {data.team.name}
                </span>
                {data.team.tag ? <Badge tone="ember">{data.team.tag}</Badge> : null}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <RoleBadge role={data.team.role} />
                <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">当前战队</span>
              </div>
            </div>
            {data.team.teamId ? (
              <Link
                to={`/teams/${data.team.teamId}`}
                onClick={onNavigate}
                className="shrink-0 font-mono text-[11px] uppercase tracking-[0.18em] text-muted transition-colors hover:text-ember"
              >
                战队主页
              </Link>
            ) : null}
          </div>
        ) : (
          <Hint>{data.degraded ? "暂不可用" : "当前没有加入任何战队"}</Hint>
        )}
        {data.mercenaryTeams.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[12px] text-muted">正在当雇佣兵</span>
            {data.mercenaryTeams.map((team) => (
              <Link
                key={team.id}
                to={`/teams/${team.id}`}
                onClick={onNavigate}
                className="inline-flex items-center gap-2 border border-line/80 bg-void/50 py-1 pl-1 pr-2.5 text-[13px] text-ink transition-colors hover:border-ember/50 hover:text-ember focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
              >
                <TeamLogo src={team.logoUrl} name={team.name} size="sm" />
                {team.name}
              </Link>
            ))}
          </div>
        ) : null}
        {data.degraded ? (
          <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/60">
            <History className="mr-1 inline h-3 w-3" />
            队伍历史暂不可用
          </p>
        ) : (
          <TeamHistoryTimeline items={data.teamHistory} />
        )}
      </section>

      {/* 个人数据，来自导入的比赛；和积分中心的选手榜是同一份 */}
      <section>
        <SectionHeading index="03" label="生涯统计" />
        {stats && stats.games > 0 ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <StatCell label="局数" value={String(stats.games)} />
              <StatCell label="局均击杀" value={(stats.kills / stats.games).toFixed(2)} tone="text-ember" />
              <StatCell label="局均助攻" value={(stats.assists / stats.games).toFixed(2)} />
              <StatCell label="局均伤害" value={String(Math.round(stats.damage / stats.games))} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-line/60 pt-2 text-[12px] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <Trophy className="h-3 w-3 text-[#ffd166]" aria-hidden />
                参赛 {stats.events} 场
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Skull className="h-3 w-3 text-flare" aria-hidden />
                单局最高 {stats.bestKills > 0 ? `${stats.bestKills} 杀` : "—"}
              </span>
            </div>
          </>
        ) : (
          <Hint>{data.degraded ? "暂不可用" : "还没有个人数据"}</Hint>
        )}
      </section>

      {/* 最近 10 场战绩 */}
      <section>
        <SectionHeading
          index="04"
          label="最近战绩"
          hint={!data.degraded && matchCount > 0 ? `最近 ${matchCount} 场` : undefined}
        />
        <RecentMatches matches={data.recentMatches} />
      </section>
    </div>
  );
}

/**
 * 选手卡片弹窗：从战队阵容 / 选手榜 / 个人档案点开。
 * 受控组件（open + onOpenChange），键盘关闭依赖 Dialog 自带的 Esc 监听。
 */
export function PlayerCardDialog({
  userId,
  open,
  onOpenChange,
  fallback,
}: {
  userId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fallback?: PlayerCardFallback;
}) {
  const { data, isLoading, error, degradedReason, isFetching, retry } = usePlayerCard({
    userId,
    open,
    fallback,
  });

  // 没有选中选手时不渲染弹窗：调用方可能在关闭动画 / 首帧里传 null。
  if (!userId) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="选手卡片"
      description="PLAYER CARD · 选手档案"
      className="sm:max-w-2xl"
    >
      {isLoading ? (
        <CardSkeleton />
      ) : error ? (
        <div className="flex flex-col items-center justify-center border border-dashed border-line/80 bg-void/40 px-6 py-12 text-center">
          <IdCard className="h-7 w-7 text-muted/60" />
          <p className="mt-3 font-display text-lg tracking-wide text-ink">选手卡片加载失败</p>
          <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted">{errorText(error)}</p>
          <Button className="mt-4" size="sm" variant="secondary" onClick={retry} disabled={isFetching}>
            {isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            重试
          </Button>
        </div>
      ) : data ? (
        <PlayerCardBody data={data} degradedReason={degradedReason} retry={retry} isFetching={isFetching} onNavigate={() => onOpenChange(false)} />
      ) : (
        <div className="flex flex-col items-center justify-center border border-dashed border-line/80 bg-void/40 px-6 py-12 text-center">
          <ShieldHalf className="h-7 w-7 text-muted/60" />
          <p className="mt-3 font-display text-lg tracking-wide text-ink">没有可展示的选手资料</p>
          <p className="mt-1 text-xs text-muted">该链接可能已失效，或者选手资料尚未公开。</p>
        </div>
      )}
    </Dialog>
  );
}

export default PlayerCardDialog;
