import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { BarChart3, Crosshair, ListOrdered, Trophy } from "lucide-react";

import { Seo } from "@/components/Seo";
import { PageHeader } from "@/components/hud";
import { ShareMenu } from "@/components/share/ShareMenu";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DivisionTabs, divisionMeta, type DivisionFilter } from "@/features/points/DivisionTabs";
import { PlayersBoard } from "@/features/points/PlayersBoard";
import { PointsOverview } from "@/features/points/PointsOverview";
import { StandingsBoard } from "@/features/points/StandingsBoard";

type PointsTab = "overview" | "standings" | "players";

const TABS: { value: PointsTab; labelKey: string; labelFallback: string; icon: typeof Trophy }[] = [
  { value: "overview", labelKey: "points.overview", labelFallback: "总览", icon: BarChart3 },
  { value: "standings", labelKey: "points.standings", labelFallback: "排名榜", icon: ListOrdered },
  { value: "players", labelKey: "points.players", labelFallback: "选手数据", icon: Crosshair },
];

function parseDivision(raw: string | null): DivisionFilter {
  return raw === "elite" || raw === "challenger" || raw === "rookie" ? raw : "all";
}

function parseTab(raw: string | null): PointsTab {
  return raw === "standings" || raw === "players" ? raw : "overview";
}

export default function Points() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();

  const division = parseDivision(searchParams.get("division"));
  const tab = parseTab(searchParams.get("tab"));
  const meta = divisionMeta(division);

  const updateSearch = useCallback(
    (patch: { division?: DivisionFilter; tab?: PointsTab }) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const nextDivision = patch.division ?? division;
          if (nextDivision === "all") next.delete("division");
          else next.set("division", nextDivision);
          const nextTab = patch.tab ?? tab;
          if (nextTab === "overview") next.delete("tab");
          else next.set("tab", nextTab);
          return next;
        },
        { replace: true },
      );
    },
    [division, tab, setSearchParams],
  );

  const jsonLd = useMemo(
    () => ({
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: `${t("points.title", "赛事积分中心")} · ApexNexus`,
      description: t("points.subtitle", "按组别汇总整个赛季的战队积分、排名与选手数据。"),
      url:
        typeof window === "undefined"
          ? "/points"
          : `${window.location.origin}/points`,
      isPartOf: {
        "@type": "WebSite",
        name: "ApexNexus",
        url: typeof window === "undefined" ? "/" : window.location.origin,
      },
    }),
    [t],
  );

  return (
    <div className="space-y-6">
      <Seo
        title={t("points.title", "赛事积分中心")}
        description={t("points.subtitle", "按组别汇总整个赛季的战队积分、排名与选手数据。")}
        canonicalPath="/points"
        jsonLd={jsonLd}
      />

      <PageHeader
        eyebrow="SEASON POINTS"
        title={t("points.title", "赛事积分中心")}
        description={t("points.subtitle", "按组别汇总整个赛季的战队积分、排名与选手数据。")}
        actions={
          <>
            <Badge tone={meta.tone} className="h-8 px-2.5">
              {t(meta.labelKey, meta.labelFallback)}
            </Badge>
            <ShareMenu
              title={t("points.title", "赛事积分中心")}
              url={
                typeof window === "undefined"
                  ? "/points"
                  : `${window.location.origin}/points`
              }
              compact
            />
          </>
        }
      />

      {/* 组别筛选：写入 ?division=，刷新与分享都保持 */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ember">
              DIVISION FILTER
            </div>
            <h2 className="mt-1 font-display text-lg font-semibold uppercase tracking-[0.06em] text-white">
              {t("points.division", "组别")}
            </h2>
          </div>
          <p className="max-w-xl text-[13px] leading-relaxed text-muted">
            切换组别会同步刷新总览、排名榜与选手数据；当前选择写在 URL 的 division 参数里，刷新、收藏与分享都能保持。
          </p>
        </div>
        <DivisionTabs value={division} onChange={(next) => updateSearch({ division: next })} />
      </section>

      {/* 三视图：总览 / 排名榜 / 选手数据 */}
      <section>
        <Tabs
          value={tab}
          defaultValue="overview"
          onValueChange={(next) => updateSearch({ tab: parseTab(next) })}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-3">
            <TabsList>
              {TABS.map((item) => {
                const Icon = item.icon;
                return (
                  <TabsTrigger key={item.value} value={item.value} className="inline-flex items-center gap-1.5">
                    <Icon className="h-3.5 w-3.5" />
                    {t(item.labelKey, item.labelFallback)}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ember" />
                ALGS 计分引擎
              </span>
              <span className="text-line">/</span>
              <span>裁判录分后实时同步</span>
              <span className="text-line">/</span>
              <span className={meta.text}>{t(meta.labelKey, meta.labelFallback)}</span>
            </div>
          </div>

          <TabsContent value="overview">
            <PointsOverview division={division} />
          </TabsContent>
          <TabsContent value="standings">
            <StandingsBoard division={division} />
          </TabsContent>
          <TabsContent value="players">
            <PlayersBoard division={division} />
          </TabsContent>
        </Tabs>
      </section>

      {/* 口径说明条：三个视图共用 */}
      <section className="grid grid-cols-1 gap-2 border border-line/60 bg-panel/40 p-4 sm:grid-cols-3">
        <div className="border-l border-line/70 pl-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">计分口径</div>
          <p className="mt-1 text-xs leading-relaxed text-ink">ALGS 名次分 + 击杀分累计</p>
        </div>
        <div className="border-l border-line/70 pl-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">组别规则</div>
          <p className="mt-1 text-xs leading-relaxed text-ink">三档组别独立累计，跨档不互通</p>
        </div>
        <div className="border-l border-line/70 pl-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">数据归属</div>
          <p className="mt-1 text-xs leading-relaxed text-ink">选手数据归属所在战队的赛事战果</p>
        </div>
      </section>
    </div>
  );
}
