import { ExternalLink, Globe2, MapPin, Radio } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { APEX_MAPS } from "@/lib/maps";
import { cn } from "@/lib/utils";

import {
  MAP_GUIDES,
  MAP_STATIC_NOTE,
  OFFICIAL_LINKS,
  SERVER_REGIONS,
  SERVER_TIPS,
  STATIC_REFERENCE_NOTE,
} from "./data";
import { CopyButton, StaticNote, SubHeading, ToolPanel } from "./shared";

const SERVER_TEXT = SERVER_REGIONS.map(
  (server) => `${server.city}（${server.area}）· 建议目标 ≤ ${server.targetPing} ms · ${server.note}`,
).join("\n");

export function MapServerPanel() {
  return (
    <div className="space-y-4">
      <StaticNote>
        {MAP_STATIC_NOTE} {STATIC_REFERENCE_NOTE}
      </StaticNote>

      {/* ---------------- 地图 ---------------- */}
      <ToolPanel
        eyebrow="MAPS"
        title="地图与落点提示"
        hint="三张主流地图的静态资料与落点参考。"
        actions={
          <Badge tone="muted" className="h-6">
            3 张地图
          </Badge>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {APEX_MAPS.map((map) => {
            const guide = MAP_GUIDES[map.id];
            const hotPois = map.pois.filter((poi) => poi.tier === "hot");
            return (
              <article
                key={map.id}
                className="group flex flex-col overflow-hidden border border-line/70 bg-panel-2/30 transition-colors hover:border-ember/50"
              >
                {/* hero-dark 保证图片上的文字在任何皮肤 / 亮色模式下都保持浅色；
                    EVO 下整块头图折叠（skin-bg-media，v33 · F），卡片塌成纯色 panel */}
                <div className="skin-bg-media hero-dark relative aspect-[16/9] overflow-hidden">
                  <img
                    src={map.image}
                    alt={`${map.name} 地图`}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 p-3">
                    <h3 className="font-display text-lg font-bold uppercase tracking-[0.06em] text-white">
                      {map.name}
                    </h3>
                    <p className="font-mono text-[12px] uppercase tracking-[0.18em] text-white/70">
                      {map.pois.length} POI · {hotPois.length} 热区
                    </p>
                  </div>
                </div>

                <div className="flex flex-1 flex-col gap-2 p-3">
                  <div className="flex flex-wrap gap-1">
                    {hotPois.slice(0, 4).map((poi) => (
                      <span
                        key={poi.id}
                        className="border border-ember/40 bg-ember/10 px-1.5 py-0.5 font-mono text-[12px] text-ember"
                      >
                        {poi.name}
                      </span>
                    ))}
                  </div>

                  <p className="text-[13px] leading-relaxed text-ink/90">
                    {guide?.headline ?? "暂无静态打法整理。"}
                  </p>

                  {guide ? (
                    <ul className="space-y-1">
                      {guide.tips.map((tip) => (
                        <li key={tip} className="flex gap-1.5 text-[12px] leading-relaxed text-muted">
                          <span className="text-ember">›</span>
                          <span className="min-w-0">{tip}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </ToolPanel>

      {/* ---------------- 服务器 ---------------- */}
      <ToolPanel
        eyebrow="SERVERS"
        title="服务器区域"
        hint="九个常用数据中心的静态参考；目标 ping 非实时测量。"
        actions={
          <>
            <CopyButton
              value={SERVER_TEXT}
              label="复制服务器清单"
              successMessage="服务器清单已复制"
              variant="ghost"
              size="sm"
            />
            <a
              href={OFFICIAL_LINKS.serviceStatus}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "gap-1.5")}
            >
              <Radio className="h-3.5 w-3.5" />
              官方服务器状态
              <ExternalLink className="h-3 w-3" />
            </a>
          </>
        }
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {SERVER_REGIONS.map((server) => (
              <li key={server.id} className="border border-line/70 bg-void/40 p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="font-display text-sm font-semibold text-ink">{server.city}</span>
                    <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                      {server.area}
                    </span>
                  </div>
                  <span className="font-display text-sm font-semibold tabular-nums text-ember">
                    ≤ {server.targetPing} ms
                  </span>
                </div>
                <p className="mt-1 text-[12px] text-muted">
                  <span className="text-ink/80">适合：</span>
                  {server.audience}
                </p>
                <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{server.note}</p>
              </li>
            ))}
          </ul>

          <div className="space-y-3">
            <div>
              <SubHeading hint="官方内置，最准">怎么选服</SubHeading>
              <ul className="space-y-1.5">
                {SERVER_TIPS.map((tip, index) => (
                  <li
                    key={tip}
                    className="flex items-start gap-2.5 border border-line/70 bg-void/40 px-3 py-2 text-[12px] leading-relaxed text-muted"
                  >
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border border-ember/40 bg-ember/10 font-mono text-[12px] text-ember">
                      {index + 1}
                    </span>
                    <span className="min-w-0">{tip}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="border border-line/70 bg-panel-2/50 px-3 py-2.5">
              <div className="flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                <Globe2 className="h-3.5 w-3.5 text-ember" />
                外链说明
              </div>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">
                「官方服务器状态」跳转 EA 的服务状态页，是唯一权威来源；第三方状态站只用来交叉核对，
                本页不提供也不伪造任何实时 ping 接口。
              </p>
            </div>

            <div className="flex items-start gap-2 border border-line/70 bg-void/40 px-3 py-2 text-[12px] leading-relaxed text-muted">
              <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
              <span>
                地图轮换与服务器增删由官方调整，遇到对不上的情况以游戏内大厅为准，并顺手在
                <span className="text-ink"> 反馈建议 </span>
                里告诉我们。
              </span>
            </div>
          </div>
        </div>
      </ToolPanel>
    </div>
  );
}
