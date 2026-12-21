import { rankMeta } from "@/lib/ranks";
import { INITIAL_ELO, eloOrInitial } from "@/features/mercenary/shared";
import { Badge } from "@/components/ui/badge";
import { positionLabel } from "@/lib/format";
import type { Position } from "@/lib/types";
import { cn, initials } from "@/lib/utils";

export const POSITION_VALUES = ["slot1", "slot2", "slot3"] as const;

export const POSITION_OPTIONS: { value: Position; label: string }[] = POSITION_VALUES.map((value) => ({
  value,
  label: positionLabel(value),
}));

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "true");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function MemberAvatar({
  name,
  avatarUrl,
  className,
}: {
  name: string;
  avatarUrl?: string | null;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "clip-notch-sm flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden border border-line bg-black/60 font-display text-xs font-bold tracking-[0.08em] text-muted",
        className,
      )}
    >
      {avatarUrl ? (
        <img src={avatarUrl} alt={name} className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <span>{initials(name)}</span>
      )}
    </span>
  );
}

export function PositionBadge({ role, className }: { role?: string | null; className?: string }) {
  // 只认一号位、二号位、三号位：旧数据里残留的定位（如 support）不显示。
  if (!role || !(POSITION_VALUES as readonly string[]).includes(role)) return null;
  return (
    <Badge tone="ion" className={className}>
      {positionLabel(role)}
    </Badge>
  );
}

/** 队内只标队长（2026-12-15 起不分主力替补，普通队员不打标）。 */
export function RoleBadge({ role }: { role: "captain" | "member" | "sub" }) {
  if (role !== "captain") return null;
  return <Badge tone="ember">队长</Badge>;
}

// 已废弃：邀请码入队组件随「申请制入队」一起下线（后端 invite_code 列仍在，前端不再展示）。

export function PositionPicker({
  value,
  onChange,
  disabled,
}: {
  value: Position[];
  onChange: (next: Position[]) => void;
  disabled?: boolean;
}) {
  const toggle = (pos: Position) => {
    if (value.includes(pos)) {
      onChange(value.filter((item) => item !== pos));
      return;
    }
    onChange([...value, pos]);
  };

  return (
    <div className="flex flex-wrap gap-1.5">
      {POSITION_OPTIONS.map((option) => {
        const active = value.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => toggle(option.value)}
            className={cn(
              "clip-notch-sm inline-flex items-center gap-1.5 border px-2.5 py-1.5 font-mono text-[13px] uppercase tracking-[0.14em] transition-colors disabled:opacity-40",
              active
                ? "border-ember/60 bg-ember/15 text-ember"
                : "border-line bg-white/[0.03] text-muted hover:border-line/80 hover:text-ink",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** 名单行右侧的 ELO：没打过的写「起始 ELO」，免得和选手卡片的「暂无」对不上。 */
export function EloCell({ rating, games }: { rating?: number | null; games?: number | null }) {
  const value = Math.round(eloOrInitial(rating));
  const initial = !games && value === INITIAL_ELO;
  return (
    <div className="shrink-0 text-right">
      <div className="text-[12px] text-muted">{initial ? "起始 ELO" : "ELO"}</div>
      <div
        className={cn(
          "mt-1 font-display text-2xl font-bold leading-none tabular-nums",
          initial ? "text-muted" : "text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

// ---- 回灌：RankTag ----

export function RankTag({
  tier,
  rp: _rp,
  className,
}: {
  tier?: string | null;
  rp?: number | null;
  className?: string;
}) {
  const meta = rankMeta(tier);
  if (!meta) {
    return (
      <span className={cn("font-mono text-[12px] tracking-wide text-muted/70", className)}>
        未填写
      </span>
    );
  }
  return (
    <Badge tone={meta.tone} className={cn("normal-case tracking-[0.08em]", className)}>
      {meta.label}
    </Badge>
  );
}
