import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";

import green from "@/features/medals/A3.webp";
import mvp from "@/features/medals/B1.webp";
import { communityKey, type CommunityKind } from "@/features/medals/community";
import { api } from "@/lib/api";
import { MedalPlayerList } from "./MetalMedalPanel";
import { postReviewUrl } from "./tournamentSelection";

export function ReviewRule({ children }: { children: ReactNode }) {
  const { data } = useQuery({
    queryKey: ["me", "permissions"],
    queryFn: () => api.get<{ permissions?: string[] }>("/me/permissions"),
    staleTime: 60_000,
    retry: false,
  });
  const canReview = data?.permissions?.includes("registrations.manage");
  return (
    <>
      {children}
      {canReview && (
        <Link to={postReviewUrl()}
          className="inline-flex items-center gap-1 align-middle font-semibold text-ion hover:underline focus-visible:outline-2 focus-visible:outline-ember">
          前往赛后复核 <ArrowUpRight aria-hidden className="size-4" />
        </Link>
      )}
    </>
  );
}

const grantMvp = {
  action: "grant",
  label: "颁发勋章",
  success: "已颁发曜金星芒",
  detail: "请确认该选手曾获 EVO 系列赛 MVP。勋章会显示在档案和名片中，不改变报名审核资格。",
} as const;

export function CommunityMedalPanel({ kind }: { kind: CommunityKind }) {
  const isGreen = kind === "green";
  return (
    <MedalPlayerList
      description={isGreen ? "绿玩 · EVO 常规系列赛免审" : "EVO 系列赛 MVP · 曜金星芒"}
      image={isGreen ? green : mvp}
      countLabel={isGreen ? "持有绿玩资格" : "全站持章"}
      endpoint={`/admin/community-medals/${kind}`}
      listKey={["admin", "community-medals", kind]}
      playerKey={communityKey}
      affectsRegistration={isGreen}
      filters={{ active: "已获章", revoked: "已撤销", none: "未获章" }}
      activeLabel={isGreen ? "可免审" : "已获章"}
      actions={isGreen ? {
        active: {
          action: "revoke", label: "撤销资格", success: "已撤销绿玩勋章和免审资格",
          detail: "撤销后，后续结算不会自动恢复绿玩资格。名单尚未公布时，依赖该资格自动过审的战队将退回待审。人工审核通过的战队和已公布的名单不受影响。",
        },
        revoked: {
          action: "grant", label: "恢复资格", success: "已恢复绿玩勋章和免审资格",
          detail: "恢复勋章和绿玩免审资格，仅对后续符合条件的报名生效。已提交的报名保持原审核状态。",
        },
      } : {
        none: grantMvp,
        revoked: { ...grantMvp, label: "重新颁发" },
        active: {
          action: "revoke", label: "撤销勋章", success: "已撤销曜金星芒",
          detail: "选手档案和名片将移除曜金星芒。此操作不影响赛果、其他勋章或报名审核资格。",
        },
      }}
    />
  );
}
