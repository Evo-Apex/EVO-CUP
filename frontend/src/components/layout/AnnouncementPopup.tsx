/**
 * 公告弹窗：挂在 AppShell 上，进站拉一次「最新已发布公告」，
 * 用户没见过这条 id 就弹一次；关掉后记进 localStorage 不再骚扰。
 *
 * 已读为什么放浏览器不放服务端：公告量级个位数、弹窗是提醒不是通知中心，
 * 换号重看一次也无伤大雅，不值得加一张用户已读表 + 已读接口。
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Megaphone } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { formatDateTime } from "@/lib/format";
import { MarkdownBody } from "@/components/markdown/MarkdownBody";

interface ActiveAnnouncement {
  id: string;
  title: string;
  body: string;
  published: boolean;
  createdAt: string;
}

const SEEN_KEY = "apexnexus:announcement-seen";

function readSeen(): string | null {
  try {
    return window.localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

export function AnnouncementPopup() {
  const userId = useAuthStore(s => s.user?.id);
  const [seen, setSeen] = useState<string | null>(() => readSeen());

  const { data } = useQuery({
    queryKey: ["me", "announcements", "active", userId],
    enabled: Boolean(userId),
    queryFn: () => api.get<ActiveAnnouncement | null>("/me/announcements/active"),
    staleTime: 60_000,
  });

  const open = data !== null && data !== undefined && data.published && data.id !== seen;
  if (!open || !data) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(SEEN_KEY, data.id);
    } catch {
      // 隐私模式写不进 localStorage：弹窗下次还会弹，可接受。
    }
    setSeen(data.id);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) dismiss(); }} title={data.title} description={formatDateTime(data.createdAt)} className="max-w-2xl">
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-flare/10 text-flare">
            <Megaphone className="h-4.5 w-4.5" />
          </span>
          {data.body.trim() ? (
            <MarkdownBody source={data.body} className="min-w-0 flex-1" />
          ) : (
            <p className="text-sm leading-6 text-ink">——</p>
          )}
        </div>
        <div className="flex justify-end">
          <Button onClick={dismiss}>我知道了</Button>
        </div>
      </div>
    </Dialog>
  );
}
