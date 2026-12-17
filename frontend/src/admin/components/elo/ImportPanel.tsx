import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, FileSpreadsheet, Loader2, TriangleAlert, Upload, X } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, Input, Label, Select } from "@/components/ui/form";
import { StartTimePicker, ceilToQuarter } from "@/components/StartTimePicker";
import { api, qk } from "@/lib/api";
import { formatDateTime, statusLabel } from "@/lib/format";
import type { TournamentView } from "@/lib/types";
import { cn } from "@/lib/utils";

import { Meta, Panel, PanelHead, TD, TH, THead, TR, TableWrap } from "../AdminKit";
import {
  SKIP_TEAM,
  deltaTone,
  eloKeys,
  eloWeightOptions,
  formatDelta,
  formatElo,
  readCsv,
  refreshElo,
  sortCsv,
  type CsvKind,
  type OverstatImportRow,
  type OverstatPlayerRow,
  type OverstatPreview,
  type PickedCsv,
} from "./shared";

/** 选「网站上没有的比赛」时下拉框的值。 */
const OUTSIDE = "outside";

const KIND_TEXT: Record<CsvKind, string> = {
  teams: "队伍总表",
  players: "选手总表",
  game: "单局",
  unknown: "认不出",
};

const SOURCE_TEXT: Record<OverstatPlayerRow["source"], string> = {
  bound: "以前绑过",
  name: "名字对上",
  picked: "手动选的",
  none: "",
};

function toLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 导入一场比赛：选比赛 → 拖入 CSV → 看变动 → 确认。 */
export function ImportPanel({ target, onDone }: { target: string; onDone: () => void }) {
  const queryClient = useQueryClient();
  const tournamentsQuery = useQuery({
    queryKey: qk.admin("tournaments"),
    queryFn: () => api.get<{ items: TournamentView[] }>("/admin/tournaments"),
  });
  const importsQuery = useQuery({
    queryKey: eloKeys.imports,
    queryFn: () => api.get<{ items: OverstatImportRow[] }>("/admin/elo/imports"),
  });
  const tournaments = (tournamentsQuery.data?.items ?? []).filter((item) => ["checkin", "ongoing", "finished"].includes(item.status));
  const outsideImports = (importsQuery.data?.items ?? []).filter((item) => !item.tournamentId);

  const [choice, setChoice] = useState(target);
  useEffect(() => setChoice(target), [target]);
  const outside = choice === OUTSIDE;

  const [importId, setImportId] = useState("");
  const [title, setTitle] = useState("");
  const [playedAt, setPlayedAt] = useState(() => toLocalInput(ceilToQuarter(new Date(Date.now() - 24 * 3600 * 1000))));
  const [weight, setWeight] = useState(1);
  const [files, setFiles] = useState<PickedCsv[]>([]);
  const [finished, setFinished] = useState(true);
  const [assumeFull, setAssumeFull] = useState(false);
  const [teams, setTeams] = useState<Record<string, string>>({});
  const [players, setPlayers] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<OverstatPreview | null>(null);

  const usable = files.filter((item) => item.kind !== "unknown");
  const ready = Boolean(choice) && usable.length > 0 && (!outside || title.trim().length >= 2);

  const body = (nextTeams = teams, nextPlayers = players, nextAssume = assumeFull) => ({
    ...(outside ? { title: title.trim(), playedAt: new Date(playedAt || Date.now()).toISOString(), eloWeight: weight, importId } : { tournamentId: choice }),
    files: usable.map(({ name, text }) => ({ name, text })),
    final: outside || finished,
    assumeFull: nextAssume,
    teams: nextTeams,
    players: nextPlayers,
  });
  const previewMutation = useMutation({
    mutationFn: (payload: ReturnType<typeof body>) => api.post<OverstatPreview>("/admin/elo/imports/preview", payload),
    onSuccess: setPreview,
    onError: (error) => toast.error((error as Error).message),
  });
  const confirmMutation = useMutation({
    // 把屏幕上看到的绑定原样交上去：确认的就是看到的
    mutationFn: () =>
      api.post<OverstatPreview>(
        "/admin/elo/imports",
        body(teams, Object.fromEntries((preview?.players ?? []).map((item) => [item.overstatId, item.userId]))),
      ),
    onSuccess: (done) => {
      toast.success(`《${done.title}》已导入`);
      refreshElo(queryClient);
      setFiles([]);
      setTitle("");
      setImportId("");
      clear();
      onDone();
    },
    onError: (error) => toast.error((error as Error).message),
  });
  const busy = previewMutation.isPending || confirmMutation.isPending;

  /** 换了比赛、文件或选项，之前的预览就不算数了。 */
  const clear = () => {
    setPreview(null);
    setTeams({});
    setPlayers({});
    setAssumeFull(false);
  };
  const recheck = (nextTeams: Record<string, string>, nextPlayers: Record<string, string>) => {
    setTeams(nextTeams);
    setPlayers(nextPlayers);
    previewMutation.mutate(body(nextTeams, nextPlayers));
  };

  return (
    <div className="space-y-4">
      <Panel>
        <PanelHead title="选比赛和文件" icon={Upload} />
        <div className="space-y-4 p-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Field className="min-w-0">
              <Label htmlFor="elo-target">比赛</Label>
              <Select
                id="elo-target"
                value={choice}
                onChange={(event) => {
                  setChoice(event.target.value);
                  clear();
                }}
              >
                <option value="">请选择</option>
                {tournaments.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title} · {formatDateTime(item.startsAt)} · {statusLabel(item.status)}
                  </option>
                ))}
                <option value={OUTSIDE}>网站上没有的比赛（只算 ELO）</option>
              </Select>
            </Field>
            {outside && outsideImports.length > 0 ? (
              <Field className="min-w-0">
                <Label htmlFor="elo-replace">新的一场，还是重新导入</Label>
                <Select
                  id="elo-replace"
                  value={importId}
                  onChange={(event) => {
                    const item = outsideImports.find((row) => row.id === event.target.value);
                    setImportId(item?.id ?? "");
                    if (item) {
                      setTitle(item.title);
                      setPlayedAt(toLocalInput(new Date(item.playedAt)));
                      setWeight(item.eloWeight);
                    }
                    clear();
                  }}
                >
                  <option value="">新的一场</option>
                  {outsideImports.map((item) => (
                    <option key={item.id} value={item.id}>
                      重新导入：{item.title}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </div>

          {outside ? (
            <div className="grid gap-4 lg:grid-cols-3">
              <Field className="min-w-0">
                <Label htmlFor="elo-title">比赛名称</Label>
                <Input id="elo-title" maxLength={60} placeholder="例：训练赛 #1" value={title} onChange={(event) => { setTitle(event.target.value); setPreview(null); }} />
              </Field>
              <Field className="min-w-0">
                <Label htmlFor="elo-played">开赛时间</Label>
                <StartTimePicker id="elo-played" value={playedAt} onChange={(next) => { setPlayedAt(next); setPreview(null); }} />
              </Field>
              <Field className="min-w-0">
                <Label htmlFor="elo-weight">ELO 系数</Label>
                <Select id="elo-weight" value={String(weight)} onChange={(event) => { setWeight(Number(event.target.value)); setPreview(null); }}>
                  {eloWeightOptions(weight).map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.value} · {item.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          ) : null}

          <FilePicker files={files} onChange={(next) => { setFiles(next); clear(); }} />

          {outside ? null : (
            <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-ink">
              <legend className="sr-only">打到哪了</legend>
              {[
                { value: true, label: "全部打完了，更新积分榜并结算 ELO" },
                { value: false, label: "还在打，只更新积分榜" },
              ].map((item) => (
                <label key={String(item.value)} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="elo-final"
                    className="h-4 w-4 accent-[color:var(--accent)]"
                    checked={finished === item.value}
                    onChange={() => {
                      setFinished(item.value);
                      clear();
                    }}
                  />
                  {item.label}
                </label>
              ))}
            </fieldset>
          )}

          <Button type="button" disabled={!ready || busy} onClick={() => previewMutation.mutate(body())}>
            {previewMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {preview ? "重新核对" : "核对，先看变动"}
          </Button>
        </div>
      </Panel>

      <div aria-live="polite" aria-busy={previewMutation.isPending} className="space-y-4">
        {preview?.problem ? (
          <Notice tone="danger" title={preview.problem.title} items={preview.problem.items ?? []}>
            {preview.problem.needGames ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setAssumeFull(true);
                  previewMutation.mutate(body(teams, players, true));
                }}
              >
                拿不到每一局的，都按打满算
              </Button>
            ) : null}
          </Notice>
        ) : null}

        {preview && !preview.problem ? (
          <>
            {preview.blockers.length > 0 ? <Notice tone="danger" title="先处理这些，才能导入" items={preview.blockers} /> : null}
            {preview.notes.length > 0 ? <Notice tone="warning" title="留意" items={preview.notes} /> : null}
            {preview.teamOptions.length > 0 ? (
              <TeamMapping preview={preview} disabled={busy} onPick={(next) => recheck({ ...teams, ...next }, players)} />
            ) : null}
            <PlayerMapping preview={preview} disabled={busy} onPick={(id, userId) => recheck(teams, { ...players, [id]: userId })} />
            <div className="flex flex-wrap items-center justify-end gap-3 border border-line bg-panel px-4 py-3">
              <span className="mr-auto text-[13px] text-muted">
                《{preview.title}》· {preview.teams.length} 队 · {preview.players.length} 人 · {preview.played} 局
                {preview.final && preview.eloEnabled ? ` · 系数 ${preview.eloWeight}` : ""}
                {preview.replaces ? " · 会覆盖上次导入的" : ""}
              </span>
              <Button type="button" disabled={busy || preview.blockers.length > 0} onClick={() => confirmMutation.mutate()}>
                {confirmMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                确认导入
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function Notice({ tone, title, items, children }: { tone: "danger" | "warning"; title: string; items: string[]; children?: React.ReactNode }) {
  return (
    <div
      role={tone === "danger" ? "alert" : undefined}
      className={cn("border px-4 py-3 text-[13px] leading-relaxed text-ink", tone === "danger" ? "border-red-500/40 bg-red-500/10" : "border-warning/40 bg-warning/10")}
    >
      <p className="flex items-center gap-2 font-semibold">
        <TriangleAlert className={cn("h-4 w-4 shrink-0", tone === "danger" ? "text-red-400" : "text-warning")} aria-hidden />
        {title}
      </p>
      {items.length > 0 ? (
        <ul className="mt-1.5 list-disc space-y-1 pl-9">
          {items.map((item) => (
            <li key={item} className="break-words">
              {item}
            </li>
          ))}
        </ul>
      ) : null}
      {children ? <div className="mt-3 pl-6">{children}</div> : null}
    </div>
  );
}

function FilePicker({ files, onChange }: { files: PickedCsv[]; onChange: (next: PickedCsv[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const add = async (list: FileList | null) => {
    const picked = await Promise.all([...(list ?? [])].map(readCsv));
    const known = new Set(files.map((item) => item.key));
    const fresh = picked.filter((item) => !known.has(item.key));
    if (fresh.length > 0) onChange(sortCsv([...files, ...fresh]));
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    void add(event.dataTransfer.files);
  };
  const move = (index: number, step: number) => {
    const next = [...files];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    onChange(next);
  };
  const firstGame = files.findIndex((item) => item.kind === "game");
  const lastGame = files.reduce((last, item, index) => (item.kind === "game" ? index : last), -1);

  return (
    <div className="space-y-2.5">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={cn("border border-dashed px-4 py-6 text-center transition-colors", over ? "border-ember bg-ember/10" : "border-line bg-void/30")}
      >
        <FileSpreadsheet className="mx-auto h-6 w-6 text-muted" aria-hidden />
        <p className="mt-2 text-[14px] text-ink">把这场的 CSV 全部拖到这里</p>
        <p className="mt-1 text-[13px] text-muted">队伍总表、选手总表，加上每一局的选手数据</p>
        <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => input.current?.click()}>
          选择文件
        </Button>
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-label="选择 CSV 文件"
          onChange={(event) => {
            void add(event.target.files);
            event.target.value = "";
          }}
        />
      </div>

      {files.length > 0 ? (
        <ul className="divide-y divide-line/50 border border-line">
          {files.map((item, index) => (
            <li key={item.key} className="flex items-center gap-3 px-3 py-1.5 text-[13px]">
              <Badge tone={item.kind === "unknown" ? "danger" : "muted"} className="w-24 justify-center">
                {item.kind === "game" ? `第 ${index - firstGame + 1} 局` : KIND_TEXT[item.kind]}
              </Badge>
              <span className="min-w-0 flex-1 truncate text-ink">{item.name}</span>
              {item.kind === "game" ? (
                <span className="flex shrink-0">
                  <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label={`${item.name} 往前一局`} disabled={index === firstGame} onClick={() => move(index, -1)}>
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label={`${item.name} 往后一局`} disabled={index === lastGame} onClick={() => move(index, 1)}>
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                </span>
              ) : null}
              <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0" aria-label={`去掉 ${item.name}`} onClick={() => onChange(files.filter((row) => row.key !== item.key))}>
                <X className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.some((item) => item.kind === "unknown") ? <FieldError>认不出的文件不会导入，请用 Overstat 导出的原文件，所有列都勾上。</FieldError> : null}
    </div>
  );
}

function TeamMapping({ preview, disabled, onPick }: { preview: OverstatPreview; disabled: boolean; onPick: (next: Record<string, string>) => void }) {
  const used = new Set(preview.teams.map((item) => item.teamId));
  const missing = preview.teams.filter((item) => !item.teamId);
  // 没对上的放最前面
  const rows = [...preview.teams].sort((a, b) => Number(Boolean(a.teamId)) - Number(Boolean(b.teamId)) || a.rank - b.rank);
  return (
    <Panel>
      <PanelHead
        title="战队"
        hint={`${preview.teams.filter((item) => item.teamId && item.teamId !== SKIP_TEAM).length} / ${preview.teams.length} 队对上`}
        actions={
          missing.length > 1 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onPick(Object.fromEntries(missing.map((item) => [item.name, SKIP_TEAM])))}
            >
              剩下 {missing.length} 队都没在网站报名
            </Button>
          ) : undefined
        }
      />
      <TableWrap minWidth="min-w-[560px]">
        <THead>
          <TH className="w-14">名次</TH>
          <TH>Overstat 的队名</TH>
          <TH className="w-28">总分 / 击杀</TH>
          <TH className="w-72">报名的战队</TH>
        </THead>
        <tbody>
          {rows.map((item) => (
            <TR key={item.name}>
              <TD className="font-mono tabular-nums">{item.rank}</TD>
              <TD className="text-ink">{item.name}</TD>
              <TD className="font-mono tabular-nums text-muted">
                {item.score} / {item.kills}
              </TD>
              <TD>
                <Select
                  aria-label={`${item.name} 对应的战队`}
                  className={cn("h-9", item.teamId ? "" : "border-red-500/60")}
                  disabled={disabled}
                  value={item.teamId}
                  onChange={(event) => onPick({ [item.name]: event.target.value })}
                >
                  {item.teamId ? null : <option value="">请选择</option>}
                  <option value={SKIP_TEAM}>没在网站报名</option>
                  {preview.teamOptions.map((option) => (
                    <option key={option.teamId} value={option.teamId} disabled={option.teamId !== item.teamId && used.has(option.teamId)}>
                      {option.name}
                    </option>
                  ))}
                </Select>
              </TD>
            </TR>
          ))}
        </tbody>
      </TableWrap>
    </Panel>
  );
}

function PlayerMapping({ preview, disabled, onPick }: { preview: OverstatPreview; disabled: boolean; onPick: (id: string, userId: string) => void }) {
  const counted = preview.final && preview.eloEnabled;
  const members = useMemo(() => {
    const byTeam = new Map(preview.teams.map((item) => [item.name, item.teamId]));
    const options = new Map(preview.teamOptions.map((item) => [item.teamId, item.members]));
    return (team: string) => options.get(byTeam.get(team) ?? "") ?? [];
  }, [preview]);
  const used = new Set(preview.players.map((item) => item.userId).filter(Boolean));
  const rows = counted ? [...preview.players].sort((a, b) => b.delta - a.delta) : preview.players;

  return (
    <Panel>
      <PanelHead title={counted ? "选手和 ELO 变动" : "选手"} hint={`${preview.players.filter((item) => item.userId).length} / ${preview.players.length} 人对上账号`} />
      <TableWrap minWidth="min-w-[760px]">
        <THead>
          <TH>选手</TH>
          <TH>战队</TH>
          <TH className="w-14 text-right">局数</TH>
          {counted ? (
            <>
              <TH className="w-24 text-right">原来</TH>
              <TH className="w-24 text-right">变动</TH>
              <TH className="w-24 text-right">之后</TH>
            </>
          ) : null}
          <TH className="w-72">网站账号</TH>
        </THead>
        <tbody>
          {rows.map((item) => {
            const options = members(item.team).filter((member) => member.userId !== item.userId);
            return (
              <TR key={item.overstatId}>
                <TD className="text-ink">{item.name}</TD>
                <TD className="text-muted">{item.team}</TD>
                <TD className="text-right font-mono tabular-nums">{item.games}</TD>
                {counted ? (
                  <>
                    <TD className="text-right font-mono tabular-nums text-muted">{formatElo(item.before)}</TD>
                    <TD className={cn("text-right font-mono tabular-nums", deltaTone(item.delta))}>{formatDelta(item.delta)}</TD>
                    <TD className="text-right font-mono tabular-nums text-ink">{formatElo(item.after)}</TD>
                  </>
                ) : null}
                <TD>
                  <div className="flex items-center gap-2">
                    <Select
                      aria-label={`${item.name} 的网站账号`}
                      className="h-9 min-w-0 flex-1"
                      disabled={disabled}
                      value={item.userId}
                      onChange={(event) => onPick(item.overstatId, event.target.value)}
                    >
                      <option value="">先不绑定</option>
                      {item.userId ? <option value={item.userId}>{item.userName}</option> : null}
                      {options.map((member) => (
                        <option key={member.userId} value={member.userId} disabled={used.has(member.userId)}>
                          {member.name}
                        </option>
                      ))}
                    </Select>
                    <Meta className="w-16 shrink-0 tracking-normal">{SOURCE_TEXT[item.source]}</Meta>
                  </div>
                </TD>
              </TR>
            );
          })}
        </tbody>
      </TableWrap>
    </Panel>
  );
}
