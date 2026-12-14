import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Copy,
  Eye,
  Loader2,
  LogIn,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  UserX,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { useSpectator } from "@/features/spectator/useSpectator";
import { useSecondTick } from "@/features/tournament/useTournamentStream";
import { countdown } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SpectatorStatus, TournamentView } from "@/lib/types";

/** 与后端 service.spectatorCapacity 保持一致：单场观战人数上限。 */
const SPECTATOR_CAPACITY = 100;

const STATUS_META: Record<
  SpectatorStatus,
  { label: string; tone: "success" | "ember" | "muted"; description: string }
> = {
  approved: {
    label: "已通过",
    tone: "success",
    description: "观战资格已通过，房间码在开赛前 5 分钟解锁。",
  },
  rejected: {
    label: "已拒绝",
    tone: "ember",
    description: "该观战申请未通过，如需观战请联系赛事管理员。",
  },
  withdrawn: {
    label: "已撤回",
    tone: "muted",
    description: "已撤回观战申请，观战名额已释放，可以随时重新申请。",
  },
};

/** 赛事开赛前 5 分钟是观战房间码的解锁点（与后端 roomCodeUnlocked 一致）。 */
function spectatorUnlockAt(startsAt: string): string | null {
  const start = new Date(startsAt).getTime();
  if (Number.isNaN(start)) return null;
  return new Date(start - 5 * 60_000).toISOString();
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="border border-line/70 bg-white/[0.02] p-2.5">
      <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">{label}</div>
      <div className="mt-1 font-display text-lg font-bold leading-none tabular-nums text-white">
        {value}
        {hint ? <span className="ml-1 font-mono text-[12px] font-normal text-muted">{hint}</span> : null}
      </div>
    </div>
  );
}

/**
 * 赛事详情页的观战卡：与报名面板并列，走独立通道。
 * - 未申请：申请观战（自动通过，上限 100 人）
 * - 已通过：状态徽章、观战人数、房间码（未解锁显示倒计时，解锁后可复制）
 * - 已撤回 / 已拒绝：状态说明，撤回后允许重新申请
 */
export function SpectatorPanel({ tournament }: { tournament: TournamentView }) {
  const { token, state, isLoading, isError, error, isFetching, refetch, apply, withdraw } =
    useSpectator(tournament.id);
  useSecondTick();

  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const status = state?.status ?? "none";
  const meta = status === "none" ? null : STATUS_META[status];
  const approved = status === "approved";
  const count = state?.spectatorCount ?? 0;
  const unlocked = state?.roomCodeUnlocked ?? tournament.roomCodeUnlocked;
  const full = count >= SPECTATOR_CAPACITY;
  const unlockAt = spectatorUnlockAt(tournament.startsAt);
  const unlockPassed = unlockAt ? new Date(unlockAt).getTime() <= Date.now() : false;

  const copyRoomCode = async () => {
    if (!state?.roomCode) return;
    try {
      await navigator.clipboard.writeText(state.roomCode);
      setCopied(true);
      toast.success("房间码已复制到剪贴板");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("复制失败，请手动选中房间码复制");
    }
  };

  /* ---------- 未登录 ---------- */
  if (!token) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>观战通道</CardTitle>
          <CardDescription>不参赛也能看比赛：申请通过后，开赛时同步房间号。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="border border-line/70 bg-black/25 px-4 py-6 text-center">
            <LogIn className="mx-auto h-6 w-6 text-muted" />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              登录后即可申请观战、查看观战人数与房间号。
            </p>
            <Link to="/login" className="mt-4 block">
              <Button className="w-full">登录 / 注册</Button>
            </Link>
          </div>
        </CardContent>
      </Card>
    );
  }

  const description = meta
    ? meta.description
    : "观战与参赛分流，不占队伍名额；申请自动通过，开赛后同步房间号。";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle>观战通道</CardTitle>
          {meta ? (
            <Badge tone={meta.tone}>{meta.label}</Badge>
          ) : (
            <Badge tone="muted">{isLoading ? "读取中" : "未申请"}</Badge>
          )}
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {isError ? (
          <div className="border border-ember/30 bg-ember/[0.06] px-3 py-2.5 text-xs leading-relaxed text-ember">
            观战状态加载失败：{error?.message ?? "请稍后重试"}
            <Button
              variant="secondary"
              size="sm"
              className="mt-2 w-full"
              onClick={() => void refetch()}
            >
              重新加载
            </Button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Metric
                label="观战人数"
                value={isLoading ? "—" : String(count)}
                hint={`/ ${SPECTATOR_CAPACITY}`}
              />
              <Metric
                label="我的通道"
                value={
                  isLoading
                    ? "—"
                    : approved
                      ? "已占位"
                      : status === "withdrawn"
                        ? "可重申"
                        : status === "rejected"
                          ? "已拒绝"
                          : "未申请"
                }
              />
            </div>

            {isLoading ? (
              <p className="text-xs text-muted">正在读取观战状态…</p>
            ) : approved ? (
              <>
                <div className="space-y-2 border border-line/70 bg-black/25 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                      房间码
                    </span>
                    {unlocked ? <Badge tone="ion">已解锁</Badge> : <Badge tone="muted">未解锁</Badge>}
                  </div>

                  {state?.roomCode ? (
                    <div className="border border-ion/40 bg-ion/[0.08] p-3">
                      <div className="font-mono text-[12px] uppercase tracking-[0.28em] text-ion">
                        观战房间号
                      </div>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                        <span className="break-all font-mono text-2xl leading-none tracking-[0.24em] text-white tabular-nums">
                          {state.roomCode}
                        </span>
                        <Button size="sm" variant="ion" onClick={() => void copyRoomCode()}>
                          {copied ? (
                            <ShieldCheck className="h-3.5 w-3.5" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          {copied ? "已复制" : "复制"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs leading-relaxed text-muted">
                        {state?.roomCodeMessage ||
                          (unlocked
                            ? "房间码尚未公布，请稍后刷新。"
                            : "房间码将在开赛前 5 分钟解锁。")}
                      </p>
                      {!unlocked && unlockAt && !unlockPassed ? (
                        <div className="flex items-center justify-between gap-2 border border-line/60 bg-white/[0.02] px-3 py-2">
                          <span className="text-xs text-muted">距解锁</span>
                          <span className="font-mono text-sm tabular-nums text-flare">
                            {countdown(unlockAt)}
                          </span>
                        </div>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="w-full"
                          disabled={isFetching}
                          onClick={() => void refetch()}
                        >
                          <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
                          刷新房间码
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                <Button
                  variant="outline"
                  className="w-full"
                  disabled={withdraw.isPending}
                  onClick={() => setWithdrawOpen(true)}
                >
                  <UserX className="h-4 w-4" />
                  撤回观战申请
                </Button>
              </>
            ) : status === "withdrawn" ? (
              <Button
                className="w-full"
                disabled={apply.isPending || full}
                onClick={() => apply.mutate()}
              >
                {apply.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                {full ? "观战名额已满" : "重新申请观战"}
              </Button>
            ) : status === "rejected" ? (
              <p className="border border-line/70 bg-black/25 px-3 py-2.5 text-xs leading-relaxed text-muted">
                该申请已被拒绝，暂时无法重复申请。如有疑问请联系赛事管理员。
              </p>
            ) : (
              <>
                <Button
                  className="w-full"
                  disabled={apply.isPending || full}
                  onClick={() => apply.mutate()}
                >
                  {apply.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
                  {full ? "观战名额已满" : "申请观战"}
                </Button>
                <p className="text-center font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                  开赛后同步房间号 · 不占参赛名额
                </p>
              </>
            )}

            <p className="border-t border-line/60 pt-3 font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
              观战名额上限 {SPECTATOR_CAPACITY} 人；房间码仅对已通过观战的用户、在开赛前 5
              分钟解锁后可见。撤回后名额立即释放。
            </p>
          </>
        )}
      </CardContent>

      <Dialog
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        title="撤回观战申请"
        description="撤回后观战名额立即释放，房间码将不再可见。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setWithdrawOpen(false)}>
              取消
            </Button>
            <Button
              variant="danger"
              disabled={withdraw.isPending}
              onClick={() =>
                withdraw.mutate(undefined, { onSuccess: () => setWithdrawOpen(false) })
              }
            >
              {withdraw.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              确认撤回
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-muted">
          确认撤回「{tournament.title}」的观战申请？撤回后可随时重新申请，但需要重新排队占用名额。
        </p>
      </Dialog>
    </Card>
  );
}

export default SpectatorPanel;
