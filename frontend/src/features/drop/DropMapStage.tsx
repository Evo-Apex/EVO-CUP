import { Check, Crosshair, Loader2, MapPin, MapPinned, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { APEX_MAPS, type MapPoi } from "@/lib/maps";
import type { DropTeam } from "@/lib/types";

import { freePois } from "./modes";

function findPoisFor(mapId: string): MapPoi[] {
  return APEX_MAPS.find((map) => map.id === mapId)?.pois ?? [];
}

/**
 * 右栏：16:9 地图 + POI 叠加。
 *
 * 交互契约：
 * - 只有 canPick 且还在 picking 阶段时 POI 才是可点的；
 * - 点一下 = 选中草稿，必须再点「确认提交」才真的写库（POI 不可撤销）；
 * - 已被别人占掉的点位显示对方的队标缩写，点不动。
 */
export function DropMapStage({
  mapId,
  mapName,
  teams,
  taken,
  draft,
  canPick,
  phase,
  submitting,
  onDraft,
  onSubmit,
  className,
}: {
  mapId: string;
  mapName: string;
  teams: DropTeam[];
  taken: Set<string>;
  draft: string;
  canPick: boolean;
  phase: string;
  submitting: boolean;
  onDraft: (poi: string) => void;
  onSubmit: () => void;
  className?: string;
}) {
  const [manual, setManual] = useState("");
  const pois = useMemo(() => findPoisFor(mapId), [mapId]);
  const free = useMemo(() => freePois(pois, taken), [pois, taken]);

  /** 已被占用的点位 → 占它的队伍（按 POI 名大小写不敏感匹配）。 */
  const owners = useMemo(() => {
    const map = new Map<string, DropTeam>();
    for (const team of teams) {
      const poi = team.poi.trim().toLowerCase();
      if (poi) map.set(poi, team);
    }
    return map;
  }, [teams]);

  const draftTaken = draft.length > 0 && taken.has(draft.trim().toLowerCase());
  const selectable = canPick && phase === "picking";
  const image = APEX_MAPS.find((map) => map.id === mapId)?.image ?? "";

  const submitManual = () => {
    const value = manual.trim();
    if (!value) return;
    onDraft(value.slice(0, 64));
    setManual("");
  };

  return (
    <div className={cn("space-y-3", className)}>
      <div className="relative aspect-video w-full overflow-hidden border border-line/80 bg-void">
        {image ? (
          <img
            src={image}
            alt={`${mapName} 地图`}
            className="absolute inset-0 h-full w-full object-cover opacity-80 [[data-mode=light]_&]:opacity-95"
            loading="eager"
            decoding="async"
            onError={(event) => {
              event.currentTarget.style.display = "none";
            }}
          />
        ) : null}
        <div className="hud-grid absolute inset-0 opacity-30" />
        <div className="absolute inset-0 bg-gradient-to-t from-void/85 via-void/20 to-void/45 [[data-mode=light]_&]:from-void/70" />

        {/* 地图角标 */}
        <div className="absolute left-2 top-2 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 border border-line/70 bg-void/80 px-2 py-1 font-mono text-[11px] uppercase tracking-[0.2em] text-ink">
            <MapPinned className="h-3 w-3 text-ember" aria-hidden />
            {mapName || "未知地图"}
          </span>
          <span className="border border-line/70 bg-void/80 px-2 py-1 font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
            剩余 {free.length} 点
          </span>
        </div>

        {selectable ? (
          <span className="absolute right-2 top-2 inline-flex animate-hud-pulse items-center gap-1.5 border border-ember/50 bg-ember/15 px-2 py-1 font-mono text-[11px] uppercase tracking-[0.2em] text-ember">
            <Crosshair className="h-3 w-3" aria-hidden />
            轮到你
          </span>
        ) : null}

        {pois.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
            <MapPin className="h-6 w-6 text-muted/60" aria-hidden />
            <p className="font-display text-sm tracking-[0.08em] text-ink">这张图还没收录点位</p>
            <p className="max-w-sm text-[13px] leading-relaxed text-muted">
              直接在下方的输入框里打点位名提交就行，后端只校验不重复、长度不超过 64 个字符。
            </p>
          </div>
        ) : (
          pois.map((poi) => {
            const key = poi.name.trim().toLowerCase();
            const owner = owners.get(key);
            const isDraft = draft.trim().toLowerCase() === key;
            const disabled = Boolean(owner) || !selectable;

            return (
              <button
                key={poi.id}
                type="button"
                disabled={disabled}
                onClick={() => onDraft(isDraft ? "" : poi.name)}
                title={
                  owner
                    ? `已被 ${owner.name} 锁定`
                    : selectable
                      ? `选择 ${poi.name}`
                      : "只有当前顺位队伍的队长可以选点"
                }
                aria-pressed={isDraft}
                style={{ left: `${poi.x}%`, top: `${poi.y}%` }}
                className={cn(
                  "absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap border px-1.5 py-1 font-mono text-[11px] tracking-[0.08em] transition-all",
                  owner
                    ? "cursor-not-allowed border-flare/50 bg-void/85 text-flare/90"
                    : isDraft
                      ? "border-ember bg-ember text-[color:var(--on-accent)] shadow-[0_0_18px_var(--accent)]"
                      : selectable
                        ? "border-line/80 bg-void/80 text-ink hover:border-ember hover:text-ember"
                        : "border-line/50 bg-void/70 text-muted",
                  poi.tier === "hot" && !owner && !isDraft && "border-flare/45",
                )}
              >
                {owner ? `${owner.tag || owner.name} ` : null}
                {poi.name}
              </button>
            );
          })
        )}
      </div>

      {/* 选中 / 提交条 */}
      <div className="flex flex-wrap items-center gap-2 border border-line/80 bg-panel/60 px-3 py-2.5">
        {draft ? (
          <>
            <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] text-ink">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-ember" aria-hidden />
              <span className="truncate font-semibold">{draft}</span>
            </span>
            {draftTaken ? (
              <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-flare">
                已被占用
              </span>
            ) : null}
            <div className="ml-auto flex items-center gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => onDraft("")} disabled={submitting}>
                <RotateCcw className="h-3.5 w-3.5" />
                重选
              </Button>
              <Button
                size="sm"
                onClick={onSubmit}
                disabled={!selectable || draftTaken || submitting}
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                确认提交
              </Button>
            </div>
          </>
        ) : (
          <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
            {phase === "complete"
              ? "选点已全部完成"
              : selectable
                ? "点地图上的点位选中，再确认提交"
                : "只读：等当前顺位队伍的队长选点"}
          </span>
        )}
      </div>

      {selectable ? (
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={manual}
            maxLength={64}
            onChange={(event) => setManual(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitManual();
              }
            }}
            placeholder="地图里没有的点位？手动输入点位名"
            aria-label="手动输入点位名"
            className="min-w-0 flex-1 border border-line/80 px-2.5 py-2 font-mono text-[13px] tracking-[0.04em] outline-none focus:border-ember"
          />
          <Button size="sm" variant="secondary" onClick={submitManual} disabled={!manual.trim()}>
            填入
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default DropMapStage;
