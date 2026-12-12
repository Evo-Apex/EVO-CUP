import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { BarChart3, Crosshair, ListOrdered, type LucideIcon } from "lucide-react";

import { Seo } from "@/components/Seo";
import { PageHeader } from "@/components/hud";
import { ShareMenu } from "@/components/share/ShareMenu";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PlayersBoard } from "@/features/points/PlayersBoard";
import { PointsOverview } from "@/features/points/PointsOverview";
import { StandingsBoard } from "@/features/points/StandingsBoard";

type PointsTab = "overview" | "standings" | "players";

const TABS: { value: PointsTab; labelKey: string; labelFallback: string; icon: LucideIcon }[] = [
  { value: "overview", labelKey: "points.overview", labelFallback: "总览", icon: BarChart3 },
  { value: "standings", labelKey: "points.standings", labelFallback: "排名榜", icon: ListOrdered },
  { value: "players", labelKey: "points.players", labelFallback: "选手数据", icon: Crosshair },
];

function parseTab(raw: string | null): PointsTab {
  return raw === "standings" || raw === "players" ? raw : "overview";
}

/**
 * 赛事积分中心。
 *
 * 组别（精英 / 挑战 / 新秀）已经合并成一份赛季总榜：页面不再有组别 tab 与组别说明，
 * 三个视图的请求也不再带 division —— 后端把它当无效参数忽略，
 * 前端继续发只会让「这个参数到底还管不管用」变成下一个人的疑问。
 */
export default function Points() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();

  const tab = parseTab(searchParams.get("tab"));

  /*
   * 旧链接与收藏夹里可能还留着 ?division=elite：
   * 进页面顺手删掉，地址栏与分享出去的链接不再挂着一个已经不生效的筛选。
   */
  useEffect(() => {
    if (!searchParams.has("division")) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("division");
        return next;
      },
      { replace: true },
    );
  }, [searchParams, setSearchParams]);

  // 只保留 tab 一个参数：刷新与分享保持当前视图，组别不再进地址栏。
  const updateTab = useCallback(
    (next: PointsTab) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          // 默认视图不写进地址栏：/points 就是总览，链接更短也不会有两份等价 URL
          if (next === "overview") params.delete("tab");
          else params.set("tab", next);
          params.delete("division");
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const description = t("points.subtitle", "整个赛季的战队积分、排名与选手数据汇总，一份总榜。");

  const jsonLd = useMemo(
    () => ({
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: `${t("points.title", "赛事积分中心")} · ApexNexus`,
      description,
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
    [t, description],
  );

  return (
    <div className="space-y-6">
      <Seo
        title={t("points.title", "赛事积分中心")}
        description={description}
        canonicalPath="/points"
        jsonLd={jsonLd}
      />

      <PageHeader
        eyebrow="SEASON POINTS"
        title={t("points.title", "赛事积分中心")}
        description={description}
        actions={
          <>
            <Badge tone="ember" className="h-8 px-2.5">
              赛季总榜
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

      {/* 三视图：总览 / 排名榜 / 选手数据 */}
      <section>
        <Tabs
          value={tab}
          defaultValue="overview"
          onValueChange={(next) => updateTab(parseTab(next))}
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
            </div>
          </div>

          <TabsContent value="overview">
            <PointsOverview />
          </TabsContent>
          <TabsContent value="standings">
            <StandingsBoard />
          </TabsContent>
          <TabsContent value="players">
            <PlayersBoard />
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
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">榜单口径</div>
          <p className="mt-1 text-xs leading-relaxed text-ink">全赛季一份总榜，不按组别拆分</p>
        </div>
        <div className="border-l border-line/70 pl-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">ELO 归属</div>
          <p className="mt-1 text-xs leading-relaxed text-ink">个人 ELO 归选手，赛事不再单独出榜</p>
        </div>
      </section>
    </div>
  );
}
