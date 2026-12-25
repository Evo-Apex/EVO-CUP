import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowLeft, Eye, Megaphone, MousePointerClick, RefreshCw, Store } from "lucide-react";

import { AdminTabs, EmptyBlock, ErrorBlock, Metric, PageHeader, Panel, SkeletonRows } from "@/admin/components/AdminKit";
import { Button, buttonVariants } from "@/components/ui/button";
import type { Catalog, ShopMe } from "@/features/shop/types";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { CampaignEditor, Campaigns, type CampaignAction } from "./Campaigns";
import { AdEditor, Ads, type AdAction } from "./Ads";
import { CatalogEditor, type CatalogAction } from "./CatalogEditor";
import { Brands } from "./Lists";
import type { OrderAction, ProductAction } from "./shared";

type Tab = "brands" | "campaigns" | "ads";

/**
 * 波 P108：合作品牌独立页（/admin/shop/brands）。
 *
 * 为什么拆出来：品牌管理此前是商城管理的一个 tab，商品、宣传位、订单、品牌
 * 四类挤在一屏，Papa 看着怪——商城管理（前台视角）只管商品/订单，品牌这侧
 * （列表 + 拖拽重排 + 合约期 + 编辑器）整页搬到这里。数据源与商城管理共用
 * /admin/shop，编辑器共用 CatalogEditor，两边 invalidate 同一批 queryKey。
 *
 * 波 P110：Papa 要求「合作品牌页面完善成为利于管理品牌相关的功能」——
 * ①宣传位从商城管理拆进来（内 tab 品牌/宣传位，商城管理只剩商品/订单）
 * ②顶部加数据看板：品牌数/宣传位/30 天曝光/浏览/点击五卡 + 30 天趋势柱状。
 */
export default function BrandHall() {
  const id = useAuthStore(state => state.user?.id);
  if (!id) return null;
  return <BrandHallInner key={id} userId={id} />;
}

function BrandHallInner({ userId }: { userId: string }) {
  const queries = useQueryClient();
  const [tab, setTab] = useState<Tab>("brands");
  const [action, setAction] = useState<CatalogAction | ProductAction | OrderAction | CampaignAction | AdAction | null>(null);

  const me = useQuery({
    queryKey: ["shop", "me", userId], queryFn: () => api.get<ShopMe>("/shop/me"), retry: false,
  });
  const dashboard = useQuery({
    queryKey: ["admin", "shop", userId],
    queryFn: () => api.get<Catalog>("/admin/shop"),
    enabled: !!me.data?.canManage,
    retry: false,
    gcTime: 0,
  });
  function refresh() {
    void queries.invalidateQueries({ queryKey: ["admin", "shop", userId] });
    void queries.invalidateQueries({ queryKey: ["admin", "audit"] });
    void queries.invalidateQueries({ queryKey: ["shop"] });
  }

  if (me.isError || dashboard.isError) {
    return <ErrorBlock title="无法读取合作品牌" message={(me.error ?? dashboard.error)!.message} onRetry={refresh} />;
  }
  if (me.data && !me.data.canManage) return <EmptyBlock title="此账号没有商城管理权限" />;
  const data = dashboard.data;
  if (!data) return <div className="space-y-4"><SkeletonRows /></div>;

  const controls = { close: () => setAction(null), refresh };
  return (
    <div className="space-y-5">
      <PageHeader eyebrow={"EVO CUP / EP STORE · " + (data.brands?.length ?? 0) + " 个品牌"} title="合作品牌" actions={<>
        <Link className={buttonVariants({ variant: "outline", size: "sm" })} to="/admin/shop">
          <ArrowLeft size={15} /> 商城管理
        </Link>
        <Button variant="outline" size="sm" onClick={refresh} disabled={dashboard.isFetching}>
          <RefreshCw size={14} className={dashboard.isFetching ? "motion-safe:animate-spin" : undefined} /> 刷新
        </Button>
      </>} />
      <BrandBoard data={data} />
      <AdminTabs<Tab> value={tab} onChange={setTab} tabs={[
        { key: "brands", label: "合作品牌", count: data.brands.length },
        { key: "campaigns", label: "宣传位", count: data.campaigns.length },
        { key: "ads", label: "小广告", count: data.ads?.length ?? 0 },
      ]} />
      {tab === "brands"
        ? <Brands catalog={data} edit={setAction} refresh={refresh} />
        : tab === "campaigns"
          ? <Campaigns catalog={data} edit={setAction} />
          : <Ads catalog={data} edit={setAction} />}
      {action && (
        action.kind === "campaign" || action.kind === "publish"
          ? <CampaignEditor action={action} catalog={data} {...controls} />
          : action.kind === "ad" || action.kind === "adDelete" || action.kind === "adPublish"
            ? <AdEditor action={action} catalog={data} {...controls} />
            : (action.kind === "brand" || action.kind === "brandDelete" || action.kind === "toggle")
              ? <CatalogEditor action={action} catalog={data} {...controls} />
              : null
      )}
    </div>
  );
}

/** 波 P110：数据看板——五张 Metric 卡 + 30 天曝光趋势柱状。全部从 catalog
 *  brands[].stats 前端聚合，不加新接口；beacon 数据攒一天就有一天的柱子。 */
function BrandBoard({ data }: { data: Catalog }) {
  const totals = { views: 0, clicks: 0 };
  const dailyMap = new Map<string, { views: number; clicks: number }>();
  for (const brand of data.brands) {
    totals.views += brand.stats?.views ?? 0;
    totals.clicks += brand.stats?.clicks ?? 0;
    for (const d of brand.stats?.daily ?? []) {
      const hit = dailyMap.get(d.day) ?? { views: 0, clicks: 0 };
      hit.views += d.views;
      hit.clicks += d.clicks;
      dailyMap.set(d.day, hit);
    }
  }
  const daily = [...dailyMap.entries()]
    .map(([day, v]) => ({ day, ...v }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const max = Math.max(1, ...daily.map(d => d.views + d.clicks));
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Metric label="合作品牌" value={data.brands.length} icon={Store} tone="ember" />
        <Metric label="宣传位" value={data.campaigns.length} icon={Megaphone} tone="ember" />
        <Metric label="曝光(30d)" value={(totals.views + totals.clicks).toLocaleString()} icon={Eye} tone="flare" hint="浏览 + 点击合计" />
        <Metric label="浏览(30d)" value={totals.views.toLocaleString()} icon={Eye} tone="ink" />
        <Metric label="点击(30d)" value={totals.clicks.toLocaleString()} icon={MousePointerClick} tone="ink" />
      </div>
      <Panel className="px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">30 天曝光趋势</p>
          <p className="text-[12px] text-muted">{daily.length} 天有数据</p>
        </div>
        {daily.length ? (
          <svg viewBox={"0 0 " + daily.length * 8 + " 40"} className="mt-3 h-20 w-full" role="img" aria-label="30 天曝光趋势" preserveAspectRatio="none">
            {daily.map((d, i) => {
              const total = d.views + d.clicks;
              const h = Math.max(1, Math.round((total / max) * 36));
              return <rect key={d.day} x={i * 8} y={40 - h} width={6} height={h} className="fill-flare/70" />;
            })}
          </svg>
        ) : (
          <p className="mt-3 text-sm text-muted">还没有曝光数据——品牌页浏览、商品卡品牌徽章点击、轮播品牌亮相都会计数。</p>
        )}
      </Panel>
    </div>
  );
}