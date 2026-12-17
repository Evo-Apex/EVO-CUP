import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { api } from "@/lib/api";
import type { OverstatAccountView } from "@/lib/types";

import { overstatMatchText, overstatProfileUrl } from "./shared";

const KEY = ["me", "overstat"] as const;

const STATUS: Record<OverstatAccountView["status"], { label: string; tone: BadgeProps["tone"] }> = {
  bound: { label: "已绑定", tone: "success" },
  pending: { label: "等管理员确认", tone: "flare" },
  rejected: { label: "没通过", tone: "danger" },
};

interface Payload {
  items: OverstatAccountView[];
  limit: number;
}

/**
 * 个人资料里的「Overstat 账号」：2026-12-17 起管理员在后台统一填写，选手侧只读。
 * 要加要减找管理员；通知里的链接是 /profile#overstat。
 */
export function MyOverstatCard() {
  const query = useQuery({ queryKey: KEY, queryFn: () => api.get<Payload>("/me/overstat") });
  const items = query.data?.items ?? [];
  const limit = query.data?.limit ?? 3;
  const used = items.filter((item) => item.status !== "rejected").length;

  return (
    <Card id="overstat" className="scroll-mt-24 p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-lg font-bold tracking-[0.04em] text-ink">Overstat 账号</h2>
        <Badge tone="muted">{used}/{limit} 个</Badge>
      </div>
      <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
        在{" "}
        <a
          href="https://overstat.gg/players"
          target="_blank"
          rel="noreferrer"
          className="text-ember underline-offset-2 hover:underline"
        >
          overstat.gg
        </a>{" "}
        搜自己的名字就能找到主页。账号由管理员在后台统一录入，要添加或解除请联系管理员。
      </p>

      {query.isLoading ? (
        <p className="mt-4 text-[13px] text-muted">正在加载…</p>
      ) : query.isError ? (
        <p className="mt-4 text-[13px] text-ember">{query.error.message}</p>
      ) : items.length > 0 ? (
        <ul className="mt-4 divide-y divide-line/60 border border-line/70 bg-panel-2/40">
          {items.map((item) => (
            <li key={item.overstatId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={overstatProfileUrl(item)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-w-0 items-center gap-1.5 font-display text-base font-semibold text-ink hover:text-ember"
                  >
                    <span className="truncate">{item.name || item.overstatId}</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted" aria-label="在 Overstat 打开" />
                  </a>
                  <Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>
                </div>
                <div className="mt-0.5 text-[12px] text-muted">
                  {item.name ? `${item.overstatId} · ` : ""}
                  {overstatMatchText(item)}
                </div>
                {item.status === "rejected" && item.note ? (
                  <div className="mt-0.5 text-[12px] text-ember">原因：{item.note}</div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-[13px] text-muted">还没有录入 Overstat 账号。</p>
      )}
    </Card>
  );
}