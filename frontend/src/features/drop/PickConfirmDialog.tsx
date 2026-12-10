import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { ApexMap, MapPoi } from "@/lib/maps";
import type { DropTeam } from "@/lib/types";
import { tierLabel } from "@/features/drop/model";

/** 二次确认：提交后本局跳点不可修改，避免误触。 */
export function PickConfirmDialog({
  poi,
  map,
  team,
  open,
  onOpenChange,
  onConfirm,
  pending,
}: {
  poi: MapPoi | null;
  map: ApexMap;
  team: DropTeam | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  pending: boolean;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
      title="确认跳点"
      description={`${map.name} · ${poi ? tierLabel(poi.tier) : "点位"} · 提交后本局不可修改`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button onClick={onConfirm} disabled={pending || !poi}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            确认提交
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-ember/40 bg-ember/[0.08] px-3 py-2.5">
          <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-ember">目标点位</div>
          <div className="mt-1 font-display text-2xl font-bold leading-none tracking-wide text-ink">
            {poi?.name ?? "—"}
          </div>
          <div className="mt-1 font-mono text-[10px] tabular-nums text-muted">
            x {poi?.x ?? "—"}% · y {poi?.y ?? "—"}%
          </div>
        </div>

        <p className="text-sm leading-relaxed text-muted">
          以
          <span className="mx-1 font-display text-ink">
            {team ? `${team.name}（${team.tag}）` : "本队"}
          </span>
          身份把该点位作为本局跳点提交？顺位名单会立即更新，其他队伍将无法再选此点。
        </p>

        <p className="font-mono text-[10px] leading-relaxed tracking-[0.1em] text-muted">
          提交后如选错，请联系裁判在后台重置，队员端没有撤回入口。
        </p>
      </div>
    </Dialog>
  );
}

export default PickConfirmDialog;
