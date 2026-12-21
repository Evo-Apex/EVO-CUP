import { User, Users } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";

import { Seo } from "@/components/Seo";
import { PageHeader } from "@/components/hud";
import { ShareMenu } from "@/components/share/ShareMenu";
import { PlayersBoard } from "@/features/points/PlayersBoard";
import { TeamsBoard } from "@/features/points/TeamsBoard";
import { useBrand } from "@/lib/brand";
import { cn } from "@/lib/utils";


/**
 * 积分中心（2026-12-16 维护者定的重做）：只有战队榜和选手榜两部分，都按 ELO 排。
 * 各场比赛自己的积分榜在赛事页。
 */
export default function Points() {
  const { t } = useTranslation();
  const brand = useBrand();
  const DESCRIPTION = `${brand.name} 社区的战队和选手 ELO 排名，以及击杀、助攻、伤害等数据之最。`;
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab") === "players" ? "players" : "teams";
  const url = typeof window === "undefined" ? "/points" : `${window.location.origin}/points`;
  const title = t("points.title", "赛事积分中心");

  const jsonLd = useMemo(
    () => ({
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: `${title} · ${brand.name}`,
      description: DESCRIPTION,
      url,
    }),
    [title, url, brand.name],
  );

  const tabs = [
    { value: "teams", label: t("points.teams", "战队"), icon: Users },
    { value: "players", label: t("points.playersCount", "选手"), icon: User },
  ] as const;

  return (
    <div className="space-y-8">
      <Seo title={title} description={DESCRIPTION} canonicalPath="/points" jsonLd={jsonLd} />
      <PageHeader
        title={title}
        actions={<ShareMenu title={title} url={tab === "players" ? `${url}?tab=players` : url} compact />}
      />

      <div
        role="tablist"
        aria-label={title}
        className="grid grid-cols-2 border border-line/80 bg-panel/60 p-1 sm:max-w-md"
      >
        {tabs.map(({ value, label, icon: Icon }) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`points-tab-${value}`}
            aria-selected={tab === value}
            aria-controls="points-panel"
            // 默认的战队榜不写进地址栏
            onClick={() => setSearchParams(value === "players" ? { tab: value } : {}, { replace: true })}
            className={cn(
              "flex h-12 items-center justify-center gap-2 font-display text-lg font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40",
              tab === value
                ? "bg-ember text-[color:var(--on-accent)]"
                : "text-muted hover:bg-white/5 hover:text-ink",
            )}
          >
            <Icon className="h-5 w-5" aria-hidden />
            {label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="points-panel" aria-labelledby={`points-tab-${tab}`}>
        {tab === "players" ? <PlayersBoard /> : <TeamsBoard />}
      </div>
    </div>
  );
}
