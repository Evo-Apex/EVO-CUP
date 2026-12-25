import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Boxes, GripVertical, Plus } from "lucide-react";

import { EmptyBlock, ErrorBlock, Panel, SkeletonRows, Toolbar } from "@/admin/components/AdminKit";
import { Pager } from "@/admin/components/Pager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import type { Catalog, ShopBrand } from "@/features/shop/types";
import { useShopMutation } from "@/features/shop/write";
import { api } from "@/lib/api";
import { formatDateTime, formatFullDateTime } from "@/lib/format";
import type { CatalogAction } from "./CatalogEditor";
import {
  canShip, Cell, delivery, kinds, ListRow, ListTable, OrderSponsor, statuses, Thumbnail, tiers,
  type AdminOrder, type OrderAction, type ProductAction,
} from "./shared";

type Edit = (action: CatalogAction | ProductAction | OrderAction) => void;

export function Products({ catalog, edit }: { catalog: Catalog; edit: Edit }) {
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("all");
  const brands = new Map(catalog.brands.map(b => [b.id, b]));
  const needle = search.trim().toLowerCase();
  const rows = catalog.products.filter(p => {
    const brand = brands.get(p.brandId);
    if (scope === "active" && !(p.active && brand?.active)) return false;
    if (scope === "hidden" && p.active && brand?.active) return false;
    if (scope === "empty" && p.stock !== 0) return false;
    if (scope === "planned" && !p.planned) return false;
    return [p.name, p.id, p.category, brand?.name].some(s => s?.toLowerCase().includes(needle));
  });
  return (
    <Panel>
      <Toolbar className="items-center">
        <Input aria-label="搜索商品" className="w-full sm:w-72" placeholder="商品、品牌、分类或代号"
          value={search} onChange={e => setSearch(e.currentTarget.value)} />
        <Select aria-label="筛选商品" className="w-auto" value={scope} onChange={e => setScope(e.currentTarget.value)}>
          <option value="all">全部商品</option>
          <option value="active">展示中</option>
          <option value="hidden">未展示</option>
          <option value="empty">无现货</option>
          <option value="planned">有补货计划</option>
        </Select>
        {catalog.brands.length ? (
          <Button className="ml-auto" onClick={() => edit({ kind: "product" })}><Plus size={16} />新增商品</Button>
        ) : (
          <Button className="ml-auto" onClick={() => edit({ kind: "brand" })}><Plus size={16} />新增品牌</Button>
        )}
      </Toolbar>
      {!rows.length ?
        <EmptyBlock icon={Boxes} title={!brands.size ? "先创建合作品牌" : catalog.products.length ? "没有符合条件的商品" : "暂无商品"} /> :
        <ListTable columns={["商品", "状态", "价格", "库存", "选手动态", "操作"]}>
          {rows.map(item => {
            const brand = brands.get(item.brandId);
            return (
              <ListRow key={item.id}>
                <Cell wide>
                  <div className="flex items-center gap-3">
                    <Thumbnail url={item.imageUrl} />
                    <div className="min-w-0 [overflow-wrap:anywhere] xl:max-w-[17rem]">
                      <p className="font-medium">{item.name}</p>
                      <p className="mt-1 text-pretty text-xs text-muted">
                        {brand?.name} · {kinds[item.kind]} · {delivery[item.fulfillment]}
                        {item.displayTier && item.displayTier !== "standard" && " · " + tiers[item.displayTier]}
                      </p>
                    </div>
                  </div>
                </Cell>
                <Cell label="展示状态">
                  <div className="flex flex-wrap gap-1">
                    {item.active ? brand?.active ? <Badge tone="success">已上架</Badge> : <Badge tone="warning">品牌已隐藏</Badge> :
                      <Badge tone="muted">已下架</Badge>}
                    {item.featured && <Badge tone="ion">推荐</Badge>}
                  </div>
                </Cell>
                <Cell label="价格"><span className="tabular-nums xl:whitespace-nowrap">{item.price.toLocaleString()} EP</span></Cell>
                <Cell label="库存">
                  <p className={item.stock ? "" : "text-warning"}>现货 {item.stock} · 计划 {item.planned}</p>
                  {item.planned > 0 && <p className="mt-1 text-xs text-muted">
                    {item.nextReleaseAt ? formatDateTime(item.nextReleaseAt) : "手动补货"}
                  </p>}
                </Cell>
                <Cell label="选手动态">
                  <p>排队 {item.queueSize}</p>
                  <p className="mt-1 text-xs text-muted xl:min-w-24">
                    <span className="inline-block">兑换 {item.redeemed}</span> · <span className="inline-block">收藏 {item.wishCount}</span>
                  </p>
                </Cell>
                <Cell wide>
                  <div className="flex flex-wrap gap-2 xl:max-w-[17rem]">
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "product", item })}>编辑</Button>
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "toggle", item })}>
                      {item.active ? "下架" : "上架"}
                    </Button>
                    {item.planned > 0 && <Button variant="ion" size="sm" onClick={() => edit({ kind: "release", item })}>提前补货</Button>}
                    {item.kind === "code" && <Button variant="ion" size="sm" onClick={() => edit({ kind: "codes", item })}>导入兑换码</Button>}
                  </div>
                </Cell>
              </ListRow>
            );
          })}
        </ListTable>
      }
    </Panel>
  );
}

function brandVisibility(now: number, item: ShopBrand): { label: string; tone: "success" | "muted" | "warning" } {
  if (!item.active) return { label: "已隐藏", tone: "muted" };
  if (item.endsAt && Date.parse(item.endsAt) <= now) return { label: "合约已结束", tone: "warning" };
  if (item.startsAt && Date.parse(item.startsAt) > now) return { label: "待开始", tone: "muted" };
  return { label: "展示中", tone: "success" };
}

export function Brands({ catalog, edit, refresh }: { catalog: Catalog; edit: Edit; refresh: () => void }) {
  const campaigns = catalog.campaigns ?? [];
  // 合约期边界定时器（与 Campaigns 同构）+ 拖拽重排（波 P107）。
  const [now, setNow] = useState(Date.now);
  const [dragId, setDragId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let next = Infinity;
    for (const item of catalog.brands) {
      for (const date of [item.startsAt, item.endsAt]) {
        const time = date && Date.parse(date);
        if (time && time > now) next = Math.min(next, time);
      }
    }
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now), Math.min(2_147_483_647, Math.max(0, next - Date.now() + 1)));
    return () => clearTimeout(timer);
  }, [catalog.brands, now]);

  function drop(targetId: string) {
    if (!dragId || dragId === targetId || saving) return;
    const ids = catalog.brands.map(b => b.id);
    const from = ids.indexOf(dragId), to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    setSaving(true);
    void api.put("/admin/shop/brands/sort", { ids })
      .then(() => { toast.success("品牌顺序已更新"); refresh(); })
      .catch(err => toast.error(err instanceof Error ? err.message : "保存失败，请重试"))
      .finally(() => { setSaving(false); setDragId(null); });
  }

  return (
    <Panel>
      <Toolbar className="items-center justify-between">
        <p className="text-sm text-muted">
          共 {catalog.brands.length} 个合作品牌 · {catalog.products.length} 件商品 · {campaigns.length} 个宣传位。拖动行调整顺序，隐藏品牌会同时隐藏旗下商品和宣传位。
        </p>
        <Button onClick={() => edit({ kind: "brand" })}><Plus size={16} />新增品牌</Button>
      </Toolbar>
      {!catalog.brands.length ? <EmptyBlock title="暂无合作品牌" /> :
        <ListTable columns={["合作品牌", "展示状态", "商品数量", "宣传位", "累计兑换", "曝光(30d)", "操作"]}>
          {catalog.brands.map(item => {
            const products = catalog.products.filter(p => p.brandId === item.id);
            const linkedCampaigns = campaigns.filter(c => c.brandId === item.id).length;
            const vis = brandVisibility(now, item);
            return (
              <ListRow key={item.id}
                draggable
                onDragStart={() => setDragId(item.id)}
                onDragOver={e => e.preventDefault()}
                onDrop={() => drop(item.id)}
                onDragEnd={() => setDragId(null)}
                className={dragId === item.id || saving ? "cursor-grabbing opacity-50" : "cursor-grab"}
              >
                <Cell wide>
                  <div className="flex items-center gap-3">
                    <GripVertical size={16} className="shrink-0 text-muted" aria-hidden />
                    <Thumbnail url={item.logoUrl} />
                    <div className="min-w-0 [overflow-wrap:anywhere] xl:max-w-[21rem]">
                      <p className="font-medium">{item.name}</p>
                      <p className="mt-1 text-xs text-muted">
                        {item.id} · 关联 {item.eventIds?.length ?? 0} 场赛事
                        {item.startsAt ? " · " + formatFullDateTime(item.startsAt) + " 起" : ""}
                        {item.endsAt ? " · " + formatFullDateTime(item.endsAt) + " 到期" : ""}
                      </p>
                    </div>
                  </div>
                </Cell>
                <Cell label="展示状态">
                  <Badge tone={vis.tone}>{vis.label}</Badge>
                </Cell>
                <Cell label="商品数量">{products.length} 件</Cell>
                <Cell label="宣传位">{linkedCampaigns} 个</Cell>
                <Cell label="累计兑换">{products.reduce((sum, p) => sum + p.redeemed, 0)} 件</Cell>
                <Cell label="曝光(30d)">
                  {item.stats ? (
                    <div className="space-y-1">
                      <p className="tabular-nums">{(item.stats.views + item.stats.clicks).toLocaleString()} 次</p>
                      <p className="text-xs text-muted">浏览 {item.stats.views} · 点击 {item.stats.clicks}</p>
                      <Sparkline daily={item.stats.daily} />
                    </div>
                  ) : (
                    <span className="text-muted">-</span>
                  )}
                </Cell>
                <Cell wide>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "brand", item })}>编辑</Button>
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "toggle", item })}>
                      {item.active ? "隐藏" : "展示"}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "brandDelete", item })}>删除</Button>
                  </div>
                </Cell>
              </ListRow>
            );
          })}
        </ListTable>
      }
    </Panel>
  );
}

/** 波 P109：30 天曝光 sparkline——每天一条，高度按当日浏览+点击合计占比。 */
function Sparkline({ daily }: { daily: { day: string; views: number; clicks: number }[] }) {
  const max = Math.max(1, ...daily.map(d => d.views + d.clicks));
  return (
    <svg viewBox={"0 0 " + Math.max(daily.length, 1) * 4 + " 16"} className="h-4 w-24" role="img" aria-label="30 天曝光趋势">
      {daily.map((d, i) => {
        const h = Math.max(1, Math.round(((d.views + d.clicks) / max) * 14));
        return <rect key={d.day} x={i * 4} y={16 - h} width={3} height={h} className="fill-flare/70" />;
      })}
    </svg>
  );
}

export function Orders({ userId, status, changeStatus, edit }: {
  userId: string;
  status: string;
  changeStatus: (status: string) => void;
  edit: Edit;
}) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const queries = useQueryClient();
  const list = useQuery({
    queryKey: ["admin", "shop", userId, "orders", status, page, size],
    queryFn: () => api.get<{ orders: AdminOrder[]; total: number }>(
      `/admin/shop/orders?status=${status}&limit=${size}&offset=${(page - 1) * size}`,
    ),
    retry: false,
    gcTime: 0,
  });
  // 领取只能由明确的点击触发。刷新列表或重挂组件都不会被动领取订单。
  const claim = useShopMutation({
    mutationFn: (item: AdminOrder) => api.post<{ claimId: string }>(`/admin/shop/orders/${item.id}/claim`, {}),
    onError: err => toast.error(err.message),
    onSettled: () => { void queries.invalidateQueries({ queryKey: ["admin", "shop", userId, "orders"] }); },
  });
  const total = list.data?.total;
  useEffect(() => {
    if (total !== undefined && page > 1 && (page - 1) * size >= total) setPage(Math.max(1, Math.ceil(total / size)));
  }, [total, page, size]);
  return (
    <Panel>
      <Toolbar className="items-center">
        <Select aria-label="筛选订单状态" className="w-auto" value={status} onChange={e => changeStatus(e.currentTarget.value)}>
          <option value="all">全部订单</option>
          {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
        <span className="text-xs text-muted">办理发货会领取该单。只有领取人可查看地址，关窗后仍由本人处理。</span>
      </Toolbar>
      {list.isError ? <ErrorBlock message={list.error.message} title="订单加载失败" onRetry={() => void list.refetch()} />
        : !list.data ? <SkeletonRows /> : !(list.data.orders ?? []).length ? <EmptyBlock title="当前状态下没有订单" /> : (
          <>
            <ListTable columns={["订单", "选手编号", "价格", "状态", "处理"]}>
              {(list.data.orders ?? []).map(item => (
                <ListRow key={item.id}>
                  <Cell wide>
                    <p className="font-medium [overflow-wrap:anywhere] xl:max-w-72">{item.name}</p>
                    <p className="mt-1 text-xs text-muted">{formatFullDateTime(item.createdAt)} · {delivery[item.fulfillment]}</p>
                    <OrderSponsor order={item} />
                    <p className="mt-1 break-all font-mono text-xs text-muted">{item.id}</p>
                  </Cell>
                  <Cell label="选手编号" wide>
                    <p className="break-all font-mono text-xs text-muted xl:max-w-44">{item.userId}</p>
                  </Cell>
                  <Cell label="价格">{item.price.toLocaleString()} EP</Cell>
                  <Cell label="状态">
                    <Badge tone={item.status === "pending" ? "warning" : item.status === "completed" ? "success" : "muted"}>
                      {statuses[item.status]}
                    </Badge>
                  </Cell>
                  <Cell wide>
                    {item.status === "pending" ? item.shippingClaim && !item.shippingClaim.mine ? (
                      <div className="space-y-2 text-xs text-muted xl:max-w-52">
                        <p className="break-all">{item.shippingClaim.username ? "@" + item.shippingClaim.username : "原处理人"}
                          {item.shippingClaim.canTakeOver ? " 已失去权限" : " 正在办理，请勿重复寄送"}</p>
                        {item.shippingClaim.canTakeOver &&
                          <Button variant="outline" size="sm" onClick={() => edit({ kind: "takeover", item })}>核实接管</Button>}
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2 xl:max-w-72">
                        {canShip(item) && <Button size="sm" disabled={claim.isPending}
                          onClick={() => claim.mutate(item, {
                            onSuccess: ({ claimId }) => edit({ kind: "ship", item, claimId }),
                          })}>
                          {claim.isPending && claim.variables.id === item.id ? "领取中…" : item.shippingClaim ? "继续发货" : "办理发货"}
                        </Button>}
                        {item.shippingClaim && <Button variant="outline" size="sm" disabled={claim.isPending}
                          onClick={() => edit({ kind: "returnClaim", item })}>放回订单</Button>}
                        <Button variant="danger" size="sm" disabled={claim.isPending}
                          onClick={() => edit({ kind: "cancel", item })}>取消订单</Button>
                      </div>
                    ) : item.tracking ? <p className="max-w-56 break-all">{item.carrier} · {item.tracking}</p> :
                      item.status === "queued" ? `第 ${item.position} 位` :
                      item.status === "ready" ? `${formatDateTime(item.expiresAt)} 前确认` :
                      item.status === "cancelled" && item.paidAt ? "已退回 EP" :
                      <span className="text-muted">无需处理</span>}
                  </Cell>
                </ListRow>
              ))}
            </ListTable>
            <div className="max-sm:[&>div>div]:flex-wrap max-sm:[&>div>div]:justify-between max-sm:[&_button]:size-11 max-sm:[&_select]:min-h-11">
              <Pager total={list.data.total} page={page} pageSize={size} onPage={setPage} onPageSize={setSize} sizes={[10, 25, 50, 100]} />
            </div>
          </>
        )}
    </Panel>
  );
}
