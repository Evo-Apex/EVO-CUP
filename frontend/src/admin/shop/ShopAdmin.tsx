import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowUpRight, RefreshCw } from "lucide-react";

import { AdminTabs, EmptyBlock, ErrorBlock, PageHeader, SkeletonRows, SkeletonTiles } from "@/admin/components/AdminKit";
import { Button, buttonVariants } from "@/components/ui/button";
import type { Catalog, ShopMe } from "@/features/shop/types";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { CampaignEditor, Campaigns, type CampaignAction } from "./Campaigns";
import { CatalogEditor, type CatalogAction } from "./CatalogEditor";
import { Orders, Products } from "./Lists";
import { OrderEditor, StockAction } from "./Operations";
import { statuses, type OrderAction, type ProductAction } from "./shared";

type Tab = "products" | "campaigns" | "orders";
interface Dashboard extends Catalog {
  stats: { orders: number; spent: number; pending: number; queued: number };
}

export default function ShopAdmin() {
  const id = useAuthStore(state => state.user?.id);
  if (!id) return null;
  return <Management key={id} userId={id} />;
}

function Management({ userId }: { userId: string }) {
  const queries = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [action, edit] = useState<CatalogAction | ProductAction | OrderAction | CampaignAction | null>(null);
  const tab = params.get("tab");
  // 波 P108：品牌搬去独立页 /admin/shop/brands——旧链接 ?tab=brands 直接跳过去。
  const active: Tab = tab === "orders" || tab === "campaigns" ? tab : "products";
  const filter = params.get("status");
  const status = filter && Object.hasOwn(statuses, filter) ? filter : "all";
  function changeTab(tab: Tab, status = "all") {
    setParams(status === "all" ? { tab } : { tab, status });
  }
  useEffect(() => {
    if (tab === "brands") navigate("/admin/shop/brands", { replace: true });
  }, [tab, navigate]);

  const me = useQuery({
    queryKey: ["shop", "me", userId], queryFn: () => api.get<ShopMe>("/shop/me"), retry: false,
  });
  const dashboard = useQuery({
    queryKey: ["admin", "shop", userId],
    queryFn: () => api.get<Dashboard>("/admin/shop"),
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
    return <ErrorBlock title="无法读取商城" message={(me.error ?? dashboard.error)!.message} onRetry={refresh} />;
  }
  if (me.data && !me.data.canManage) return <EmptyBlock title="此账号没有商城管理权限" />;
  const data = dashboard.data;
  if (!data) return <div className="space-y-4"><SkeletonTiles /><SkeletonRows /></div>;

  const controls = { close: () => edit(null), refresh };
  const metrics = [
    { label: "累计消耗 EP", value: data.stats.spent, status: "all" },
    { label: "订单总数", value: data.stats.orders, status: "all" },
    { label: "待发货", value: data.stats.pending, status: "pending" },
    { label: "排队中", value: data.stats.queued, status: "queued" },
  ];

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="EVO CUP / EP STORE" title="商城管理" actions={<>
        <Link className={buttonVariants({ variant: "outline", size: "sm" })} to="/admin/shop/brands">
          合作品牌 <ArrowUpRight size={15} />
        </Link>
        <Link className={buttonVariants({ variant: "outline", size: "sm" })} to="/store">
          查看商城 <ArrowUpRight size={15} />
        </Link>
        <Button variant="outline" size="sm" onClick={refresh} disabled={dashboard.isFetching}>
          <RefreshCw size={14} className={dashboard.isFetching ? "motion-safe:animate-spin" : undefined} /> 刷新
        </Button>
      </>} />
      <div className="grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4">
        {metrics.map(metric => (
          <button key={metric.label} type="button" onClick={() => changeTab("orders", metric.status)}
            className="group min-w-0 bg-panel px-4 py-3 text-left transition-colors hover:bg-panel-2">
            <span className="flex items-center justify-between gap-1 text-xs text-muted">
              {metric.label}<ArrowUpRight size={14} className="group-hover:text-flare" />
            </span>
            <span className="mt-1 block break-all font-display text-2xl font-bold tabular-nums sm:text-3xl">{metric.value.toLocaleString()}</span>
          </button>
        ))}
      </div>
      <AdminTabs<Tab> className="[&>button]:min-h-11 max-sm:[&>button]:flex-1 max-sm:[&>button]:flex-col max-sm:[&>button]:gap-0 max-sm:[&>button]:px-1"
        value={active} onChange={changeTab} tabs={[
          { key: "products", label: "商品", count: data.products?.length ?? 0 },
          { key: "campaigns", label: "宣传位", count: data.campaigns?.length ?? 0 },
          { key: "orders", label: "订单", count: data.stats.orders },
        ]} />
      {active === "products" ? <Products catalog={data} edit={edit} /> :
        active === "campaigns" ? <Campaigns catalog={data} edit={edit} /> :
        <Orders key={status} status={status} userId={userId} changeStatus={s => changeTab("orders", s)} edit={edit} />}
      {action && (
        action.kind === "ship" || action.kind === "cancel" || action.kind === "returnClaim" || action.kind === "takeover"
          ? <OrderEditor action={action} {...controls} /> :
        action.kind === "release" || action.kind === "codes" ? <StockAction action={action} {...controls} /> :
        action.kind === "campaign" || action.kind === "publish" ? <CampaignEditor action={action} catalog={data} {...controls} /> :
        <CatalogEditor action={action} catalog={data} {...controls} />
      )}
    </div>
  );
}
