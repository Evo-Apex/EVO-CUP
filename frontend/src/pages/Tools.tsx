import { useCallback, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Crosshair, Database, Globe2, MonitorCog, Rocket, ShieldAlert, Wrench } from "lucide-react";

import { PageHeader } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { ShareMenu } from "@/components/share/ShareMenu";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BanTracker } from "@/features/tools/BanTracker";
import { LaunchOptionsPanel } from "@/features/tools/LaunchOptionsPanel";
import { MapServerPanel } from "@/features/tools/MapServerPanel";
import { VideoConfigPanel } from "@/features/tools/VideoConfigPanel";
import { WeaponDatabase } from "@/features/tools/WeaponDatabase";
import { TOOL_MODULES, type ToolTab } from "@/features/tools/data";
import { cn } from "@/lib/utils";

const TAB_ICONS: Record<ToolTab, typeof Wrench> = {
  video: MonitorCog,
  launch: Rocket,
  weapons: Crosshair,
  bans: ShieldAlert,
  maps: Globe2,
};

const BRIEF_ITEMS = [
  { label: "生成方式", value: "纯前端本地计算，不上传、不查询" },
  { label: "数据口径", value: "静态整理参考，非官方实时接口" },
  { label: "皮肤适配", value: "三套皮肤 × 明暗两档全部走 token" },
];

function parseTab(raw: string | null): ToolTab {
  return raw === "launch" || raw === "weapons" || raw === "bans" || raw === "maps" ? raw : "video";
}

export default function Tools() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseTab(searchParams.get("tab"));

  const updateTab = useCallback(
    (next: ToolTab) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          // video 是默认 tab，不写参数，URL 更干净
          if (next === "video") params.delete("tab");
          else params.set("tab", next);
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const jsonLd = useMemo(() => {
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    return {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: "ApexNexus 工具箱",
      applicationCategory: "UtilitiesApplication",
      operatingSystem: "Web",
      description:
        "Apex 工具箱：画质配置生成 videoconfig.txt 参考文本、启动项命令行、武器数据库、封禁申诉入口与地图服务器参考，全部本地计算。",
      url: `${origin}/tools`,
      isPartOf: { "@type": "WebSite", name: "ApexNexus", url: origin || "/" },
      featureList: TOOL_MODULES.map((item) => item.label),
      offers: { "@type": "Offer", price: "0", priceCurrency: "CNY" },
    };
  }, []);

  const activeModule = TOOL_MODULES.find((item) => item.value === tab) ?? TOOL_MODULES[0];

  return (
    <div className="tools-page space-y-6">
      <Seo
        title="工具箱"
        description="Apex 工具箱：画质配置生成 videoconfig.txt 参考文本、启动项命令行、20 把武器数据库、封禁申诉入口与地图服务器参考，全部本地计算。"
        canonicalPath="/tools"
        jsonLd={jsonLd}
      />

      <PageHeader
        eyebrow="LOADOUT LAB"
        title="工具箱"
        description="画质配置、启动项、武器数据库、封禁申诉与地图服务器，五个模块一站式解决；生成物都能一键复制。"
        actions={
          <>
            <Badge tone="muted" className="h-8 gap-1.5 px-2.5">
              <Database className="h-3.5 w-3.5" />
              静态参考
            </Badge>
            <ShareMenu
              title="Apex 工具箱"
              url={typeof window === "undefined" ? "/tools" : `${window.location.origin}/tools`}
              compact
            />
          </>
        }
      />

      {/* 页面级口径条：三个模块共用同一套约定 */}
      <section className="grid gap-2 sm:grid-cols-3">
        {BRIEF_ITEMS.map((item) => (
          <div key={item.label} className="border border-line/60 bg-panel/40 px-3 py-2.5">
            <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">{item.label}</div>
            <p className="mt-1 text-xs leading-relaxed text-ink">{item.value}</p>
          </div>
        ))}
      </section>

      {/* 五个模块：Tab 状态写进 ?tab=，刷新 / 分享都能回到同一个模块 */}
      <section>
        <Tabs value={tab} defaultValue="video" onValueChange={(next) => updateTab(parseTab(next))}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-3">
            <TabsList>
              {TOOL_MODULES.map((item) => {
                const Icon = TAB_ICONS[item.value];
                return (
                  <TabsTrigger key={item.value} value={item.value} className="inline-flex items-center gap-1.5">
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            <div className="flex min-w-0 flex-wrap items-center gap-2 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ember" />
                本地生成
              </span>
              <span className="text-line">/</span>
              <span className="truncate text-ember">{activeModule.label}</span>
            </div>
          </div>

          {/*
           * 五个面板全部保持挂载、只做显隐切换：
           * 用户填到一半的画质 / 启动项参数，切 tab 回来不能丢。
           */}
          {TOOL_MODULES.map((item) => {
            const active = item.value === tab;
            return (
              <div key={item.value} hidden={!active} className={cn(active ? "animate-rise" : undefined)}>
                {item.value === "video" ? <VideoConfigPanel /> : null}
                {item.value === "launch" ? <LaunchOptionsPanel /> : null}
                {item.value === "weapons" ? <WeaponDatabase /> : null}
                {item.value === "bans" ? <BanTracker /> : null}
                {item.value === "maps" ? <MapServerPanel /> : null}
              </div>
            );
          })}
        </Tabs>
      </section>

      {/* 收尾说明：口径 / 边界 / 反馈 */}
      <section className="grid gap-2 border border-line/60 bg-panel/40 p-4 sm:grid-cols-3">
        <div className="border-l border-line/70 pl-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">数据更新</div>
          <p className="mt-1 text-xs leading-relaxed text-ink">
            随站点发版更新，不做定时抓取；版本对不上时以游戏内数值为准。
          </p>
        </div>
        <div className="border-l border-line/70 pl-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">免责范围</div>
          <p className="mt-1 text-xs leading-relaxed text-ink">
            本页与 EA / Respawn 无隶属关系；封禁判定、服务器状态与地图轮换均由官方决定。
          </p>
        </div>
        <div className="border-l border-line/70 pl-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">反馈</div>
          <p className="mt-1 text-xs leading-relaxed text-ink">
            发现数值过时或链接失效，去
            <Link to="/feedback" className="mx-1 text-ember underline-offset-4 hover:underline">
              反馈建议
            </Link>
            提一句，我们按版本修。
          </p>
        </div>
      </section>
    </div>
  );
}
