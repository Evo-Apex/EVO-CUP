import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gauge, Plus, RefreshCw, ShieldHalf, Swords, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Label, Select } from "@/components/ui/form";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  EmptyState,
  LiveDot,
  PageHeader,
  SectionTitle,
  Stat,
  TournamentStatusBadge,
} from "@/components/hud";
import { CreateTournamentDialog } from "@/features/admin/CreateTournamentDialog";
import { ScheduleControl } from "@/features/admin/ScheduleControl";
import { ScoreEntryPanel } from "@/features/admin/ScoreEntryPanel";
import { api, qk } from "@/lib/api";
import { formatDateTime, formatFullDateTime, formatLabel, statusLabel } from "@/lib/format";
import type { TournamentDetailResponse, TournamentStatus, TournamentView } from "@/lib/types";

const STATUS_PRIORITY: TournamentStatus[] = ["ongoing", "checkin", "registering", "draft"];

function pickDefaultTournament(items: TournamentView[]): string {
  if (items.length === 0) return "";
  for (const status of STATUS_PRIORITY) {
    const hit = items.find((item) => item.status === status);
    if (hit) return hit.id;
  }
  const fallback = items.find((item) => item.status !== "cancelled") ?? items[0];
  return fallback.id;
}

function statusOptionLabel(tournament: TournamentView): string {
  return `${tournament.title} · ${statusLabel(tournament.status)} · ${formatDateTime(tournament.startsAt)}`;
}

export default function Admin() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState("schedule");
  const [selectedId, setSelectedId] = useState("");
  const [createOpen, setCreateOpen] = useState(false);

  const tournamentsQuery = useQuery({
    queryKey: qk.tournaments(),
    queryFn: () => api.get<{ items: TournamentView[] }>("/tournaments"),
  });

  const tournaments = useMemo(
    () => tournamentsQuery.data?.items ?? [],
    [tournamentsQuery.data],
  );

  const defaultId = useMemo(() => pickDefaultTournament(tournaments), [tournaments]);
  const activeId = selectedId && tournaments.some((item) => item.id === selectedId) ? selectedId : defaultId;

  const detailQuery = useQuery({
    queryKey: qk.tournament(activeId),
    queryFn: () => api.get<TournamentDetailResponse>(`/tournaments/${activeId}`),
    enabled: Boolean(activeId),
  });

  const tournament = detailQuery.data?.tournament ?? null;
  const drafts = tournaments.filter((item) => item.status === "draft");

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
    if (activeId) {
      void queryClient.invalidateQueries({ queryKey: qk.tournament(activeId) });
      void queryClient.invalidateQueries({ queryKey: qk.matches(activeId) });
      void queryClient.invalidateQueries({ queryKey: qk.standings(activeId) });
    }
  };

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow="REFEREE CONSOLE"
        title="裁判台"
        description="比赛指挥终端：推进赛程状态、下发房间码、逐局录分。所有改动即时通过 SSE 广播到选手端。"
        actions={
          <>
            {tournament?.status === "ongoing" ? <LiveDot label="LIVE OPS" /> : null}
            <Badge tone="ember" className="gap-1.5">
              <ShieldHalf className="h-3 w-3" /> 管理员权限
            </Badge>
            <Button variant="ghost" size="sm" onClick={refreshAll}>
              <RefreshCw className="h-3.5 w-3.5" /> 刷新
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> 创建赛事
            </Button>
          </>
        }
      />

      <Card>
        <div className="flex flex-col gap-4 p-5 lg:flex-row lg:items-end">
          <Field className="w-full lg:max-w-xl">
            <Label htmlFor="tournament-select">当前赛事</Label>
            <Select
              id="tournament-select"
              value={activeId}
              disabled={tournamentsQuery.isLoading || tournaments.length === 0}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {tournaments.length === 0 ? <option value="">暂无赛事</option> : null}
              {tournaments.map((item) => (
                <option key={item.id} value={item.id}>
                  {statusOptionLabel(item)}
                </option>
              ))}
            </Select>
          </Field>

          {tournament ? (
            <div className="grid flex-1 grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat
                label="确认队伍"
                value={`${tournament.confirmedCount}/${tournament.maxTeams}`}
                accent="ember"
              />
              <Stat label="候补" value={tournament.waitlistCount} accent="flare" />
              <Stat
                label="已打局数"
                value={`${tournament.roundsPlayed}/${tournament.totalMatches}`}
                accent="ion"
              />
              <Stat label="赛点门槛" value={tournament.matchPointThreshold} suffix="分" />
            </div>
          ) : (
            <p className="flex-1 text-xs text-muted">
              选择一场赛事后即可进入赛程控制与录分流程。
            </p>
          )}
        </div>
        {tournament ? (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line/70 px-5 py-3 font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
            <span className="inline-flex items-center gap-2">
              <TournamentStatusBadge status={tournament.status} />
            </span>
            <span>{formatLabel(tournament.format)}</span>
            <span>开赛 {formatFullDateTime(tournament.startsAt)}</span>
            <span>编号 {tournament.slug}</span>
            {tournament.champion ? (
              <span className="text-flare">冠军 {tournament.champion.name}</span>
            ) : null}
          </div>
        ) : null}
      </Card>

      {tournamentsQuery.isError ? (
        <div className="border border-ember/40 bg-ember/10 px-4 py-3 text-xs text-ember">
          赛事列表加载失败：{(tournamentsQuery.error as Error).message}
        </div>
      ) : null}

      <Tabs value={tab} defaultValue="schedule" onValueChange={setTab}>
        <TabsList className="clip-notch-sm">
          <TabsTrigger value="schedule">
            <span className="mr-1.5 font-mono text-[10px] opacity-70">01</span> 赛程控制
          </TabsTrigger>
          <TabsTrigger value="scoring">
            <span className="mr-1.5 font-mono text-[10px] opacity-70">02</span> 录分
          </TabsTrigger>
          <TabsTrigger value="create">
            <span className="mr-1.5 font-mono text-[10px] opacity-70">03</span> 赛事创建
          </TabsTrigger>
        </TabsList>

        <TabsContent value="schedule" className="mt-6">
          {detailQuery.isLoading ? (
            <div className="h-48 animate-pulse bg-white/5" />
          ) : tournament ? (
            <ScheduleControl tournament={tournament} />
          ) : (
            <EmptyState
              icon={<Swords className="h-7 w-7" />}
              title="还没有可管理的赛事"
              description="先在「赛事创建」标签页建一场比赛，创建后会在这里出现。"
              action={
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> 创建赛事
                </Button>
              }
            />
          )}
        </TabsContent>

        <TabsContent value="scoring" className="mt-6">
          {detailQuery.isLoading ? (
            <div className="h-48 animate-pulse bg-white/5" />
          ) : tournament ? (
            <ScoreEntryPanel tournament={tournament} />
          ) : (
            <EmptyState
              icon={<Gauge className="h-7 w-7" />}
              title="没有可录分的赛事"
              description="录分面板需要一场已确认队伍的赛事，先完成创建与报名流程。"
              action={
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> 创建赛事
                </Button>
              }
            />
          )}
        </TabsContent>

        <TabsContent value="create" className="mt-6">
          <SectionTitle
            index="03 / SETUP"
            title="赛事创建"
            hint="三步走：建赛事 → 开放报名 → 签到开赛，之后进入录分。"
            action={
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> 打开创建向导
              </Button>
            }
          />

          <div className="grid gap-4 lg:grid-cols-[1.15fr_.85fr]">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldHalf className="h-4 w-4 text-ember" /> 建赛流程
                </CardTitle>
                <CardDescription>所有字段都以中文展示，创建后进入筹备中状态。</CardDescription>
              </CardHeader>
              <CardContent>
                <ol className="space-y-3 text-xs leading-relaxed text-muted">
                  {[
                    "填写标题、说明与封面，设定开赛时间与队伍上限（2 - 20 队）。",
                    "选择赛制：ALGS 赛点制需要设定赛点门槛（10 - 200 分）。",
                    "设定总局数与单局击杀上限，房间码可以赛前再补。",
                    "创建后在赛程控制里「开放报名」，队长即可报名与签到。",
                    "签到结束点「开赛」，在录分面板逐局提交名次与击杀。",
                  ].map((step, index) => (
                    <li key={step} className="flex gap-3">
                      <span className="clip-notch-sm mt-0.5 flex h-5 w-7 shrink-0 items-center justify-center border border-line bg-black/40 font-mono text-[10px] text-ember">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-flare" /> 筹备中的赛事
                  <Badge tone="flare">{drafts.length}</Badge>
                </CardTitle>
                <CardDescription>点选即可切到该赛事并推进赛程。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {drafts.length === 0 ? (
                  <p className="border border-dashed border-line/80 bg-black/20 px-3 py-6 text-center text-xs text-muted">
                    暂无筹备中的赛事。
                  </p>
                ) : (
                  drafts.map((draft) => (
                    <button
                      key={draft.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(draft.id);
                        setTab("schedule");
                      }}
                      className="flex w-full items-center justify-between gap-3 border border-line/70 bg-white/[0.03] px-3 py-2 text-left transition-colors hover:border-ember/50 hover:bg-white/[0.06]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[12px] text-ink">{draft.title}</span>
                        <span className="mt-0.5 block font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                          {formatDateTime(draft.startsAt)} · {draft.maxTeams} 队
                        </span>
                      </span>
                      <TournamentStatusBadge status={draft.status} />
                    </button>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      <CreateTournamentDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(created) => {
          setSelectedId(created.id);
          setTab("schedule");
        }}
      />
    </div>
  );
}
