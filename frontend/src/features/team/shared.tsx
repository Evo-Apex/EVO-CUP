import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { POSITION_ICONS, positionLabel } from "@/lib/format";
import { rankMeta } from "@/lib/ranks";
import type { Position, TeamMemberView } from "@/lib/types";
import { cn, initials } from "@/lib/utils";

export const POSITION_VALUES = [
  "assault",
  "skirmisher",
  "recon",
  "controller",
  "support",
] as const;

export const POSITION_OPTIONS: { value: Position; label: string; icon: string }[] =
  POSITION_VALUES.map((value) => ({
    value,
    label: positionLabel(value),
    icon: POSITION_ICONS[value] ?? "◇",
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
  return (
    <Badge tone="ion" className={className}>
      <span aria-hidden>{role ? POSITION_ICONS[role] ?? "◇" : "◇"}</span>
      {positionLabel(role)}
    </Badge>
  );
}

export function RoleBadge({ role }: { role: "captain" | "member" | "sub" }) {
  if (role === "captain") {
    return <Badge tone="ember">队长</Badge>;
  }
  if (role === "sub") {
    return <Badge tone="flare">替补</Badge>;
  }
  return <Badge tone="success">主力</Badge>;
}

/**
 * 段位徽章：只按 8 档枚举渲染中文名与配色，不再展示 RP 数字。
 *
 * 为什么还留着 rp 参数：Lft / Teams 等页面暂时仍会传 `rp={null}`，
 * 直接删参数会让那些不归本文件维护的调用方编译失败；保留但忽略即可。
 */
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

export function InviteCodeChip({
  code,
  label = "邀请码",
  className,
}: {
  code: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(code);
    if (!ok) {
      toast.error("复制失败，请手动选中邀请码");
      return;
    }
    setCopied(true);
    toast.success("邀请码已复制");
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      title="点击复制邀请码"
      className={cn(
        "clip-notch-sm inline-flex items-center gap-2 border border-line bg-black/40 px-2.5 py-1.5 transition-colors hover:border-ember/50",
        className,
      )}
    >
      <span className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">{label}</span>
      <span className="font-mono text-xs tracking-[0.3em] text-ember">{code}</span>
      {copied ? (
        <Check className="h-3.5 w-3.5 text-emerald-300" />
      ) : (
        <Copy className="h-3.5 w-3.5 text-muted" />
      )}
    </button>
  );
}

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
            <span aria-hidden>{option.icon}</span>
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function TeamSlotGrid({ members }: { members: TeamMemberView[] }) {
  const starters = members.filter((member) => member.role !== "sub");
  const subs = members.filter((member) => member.role === "sub");

  const slots: { key: string; label: string; member: TeamMemberView | null }[] = [
    { key: "starter-1", label: "主力 01", member: starters[0] ?? null },
    { key: "starter-2", label: "主力 02", member: starters[1] ?? null },
    { key: "starter-3", label: "主力 03", member: starters[2] ?? null },
    { key: "sub-1", label: "替补 04", member: subs[0] ?? null },
  ];

  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
      {slots.map((slot) => {
        if (!slot.member) {
          return (
            <div
              key={slot.key}
              className="clip-notch-sm flex min-h-[118px] flex-col items-center justify-center border border-dashed border-line/80 bg-black/20 px-2 text-center"
            >
              <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
                {slot.label}
              </span>
              <span className="mt-2 font-display text-sm tracking-[0.08em] text-muted/80">
                席位空缺
              </span>
              <span className="mt-1 text-[12px] text-muted/50">等待招募加入</span>
            </div>
          );
        }

        const member = slot.member;
        return (
          <div
            key={slot.key}
            className="clip-notch-sm hud-frame relative border border-line/80 bg-panel-2/80 p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
                {slot.label}
              </span>
              <RoleBadge role={member.role} />
            </div>
            <div className="mt-2.5 flex items-center gap-2.5">
              <MemberAvatar
                name={member.username}
                avatarUrl={member.avatarUrl}
                className="h-10 w-10 text-sm"
              />
              <div className="min-w-0">
                <div className="truncate font-display text-sm font-semibold tracking-[0.06em] text-white">
                  {member.username}
                </div>
                <div className="truncate font-mono text-[12px] text-muted">
                  {member.eaId.length > 0 ? member.eaId : "未填写 EA ID"}
                </div>
              </div>
            </div>
            <div className="mt-2.5 flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-line/60 pt-2">
              <RankTag tier={member.rankTier} className="min-w-0" />
              {member.preferredRoles && member.preferredRoles.length > 0 ? (
                <PositionBadge role={member.preferredRoles[0]} />
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
