import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowLeft, RefreshCw } from "lucide-react";

import { EmptyBlock, ErrorBlock, PageHeader, SkeletonRows } from "@/admin/components/AdminKit";
import { Button, buttonVariants } from "@/components/ui/button";
import type { Catalog, ShopMe } from "@/features/shop/types";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { Brands } from "./Lists";
import { CatalogEditor, type CatalogAction } from "./CatalogEditor";
import type { OrderAction, ProductAction } from "./shared";

/**
 * 波 P108：合作品牌独立页（/admin/shop/brands）。
 *
 * 为什么拆出来：品牌管理此前是商城管理的一个 tab，商品、宣传位、订单、品牌
 * 四类挤在一屏，Papa 看着怪——商城管理（前台视角）只管商品/宣传位/订单，
 * 品牌这侧（列表 + 拖拽重排 + 合约期 + 编辑器）整页搬到这里。数据源与商城
 * 管理共用 /admin/shop，编辑器共用 CatalogEditor，两边 invalidate 同一批
 * queryKey，任何一边改完另一边回来就是新的。
 */
export default function BrandHall() {
  const id = useAuthStore(state => state.user?.id);
  if (!id) return null;
  return <BrandHallInner key={id} userId={id} />;
}

function BrandHallInner({ userId }: { userId: string }) {
  const queries = useQueryClient();
  const [action, setAction] = useState<CatalogAction | ProductAction | OrderAction | null>(null);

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
      <Brands catalog={data} edit={setAction} refresh={refresh} />
      {action && (action.kind === "brand" || action.kind === "brandDelete" || action.kind === "toggle") && (
        <CatalogEditor action={action} catalog={data} {...controls} />
      )}
    </div>
  );
}