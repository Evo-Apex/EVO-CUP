import { useEffect, useState } from "react";
import { Plus } from "lucide-react";

import { EmptyBlock, Panel, Toolbar } from "@/admin/components/AdminKit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import type { Catalog, ShopAd, ShopBrand } from "@/features/shop/types";
import { api } from "@/lib/api";
import { Artwork, Identity, localTime, Publish, readTime, WebLink } from "./Presentation";
import { Cell, field, FormField, ListRow, ListTable, ShopDialog, Thumbnail, type DialogControls } from "./shared";

export type AdAction =
  | { kind: "ad"; item?: ShopAd }
  | { kind: "adDelete"; item: ShopAd }
  | { kind: "adPublish"; item: ShopAd };

/** 位置枚举——后端开放校验，前端按已知位置渲染 AdSlot；新增位置只加这里。 */
const AD_POSITIONS = [
  { value: "store_top", label: "商城顶部横幅" },
  { value: "product_detail", label: "商品详情侧栏" },
  { value: "footer", label: "站点页脚" },
  { value: "sidebar", label: "管理侧边栏" },
] as const;

function positionLabel(position: string) {
  return AD_POSITIONS.find(p => p.value === position)?.label ?? position;
}

/** 可见性——与 Campaigns.visibility 同构，小广告没有商品关联，只看品牌传播。 */
function adVisibility(now: number, item: ShopAd, brand?: ShopBrand) {
  if (!item.active) return "未启用";
  if (item.endsAt && Date.parse(item.endsAt) <= now) return "已结束";
  if (!brand?.active) return "品牌已隐藏";
  if (brand.endsAt && Date.parse(brand.endsAt) <= now) return "品牌合约已结束";
  if (brand.startsAt && Date.parse(brand.startsAt) > now) return "品牌待开始";
  if (item.startsAt && Date.parse(item.startsAt) > now) return "待开始";
  return "展示中";
}

export function Ads({ catalog, edit }: { catalog: Catalog; edit: (action: AdAction) => void }) {
  // 与 Campaigns 同款：跨越展示期边界时定时器推进，无需轮询。
  const [now, setNow] = useState(Date.now);
  const [brandFilter, setBrandFilter] = useState("");
  useEffect(() => {
    let next = Infinity;
    for (const item of catalog.ads ?? []) {
      if (!item.active) continue;
      for (const date of [item.startsAt, item.endsAt]) {
        const time = date && Date.parse(date);
        if (time && time > now) next = Math.min(next, time);
      }
    }
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.max(0, next - Date.now() + 1)));
    return () => clearTimeout(timer);
  }, [catalog.ads, now]);
  const brands = new Map(catalog.brands.map(b => [b.id, b]));
  const visible = (catalog.ads ?? []).filter(item => !brandFilter || item.brandId === brandFilter);
  return (
    <Panel>
      <Toolbar className="items-center justify-between">
        <p className="text-sm text-muted">品牌隐藏或合约到期时，该品牌的小广告会全站同步隐藏。</p>
        <div className="flex items-center gap-2">
          {brands.size > 1 && (
            <Select aria-label="按品牌筛选" value={brandFilter} onChange={e => setBrandFilter(e.target.value)} className="w-44">
              <option value="">全部品牌</option>
              {catalog.brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          )}
          {brands.size > 0 && <Button onClick={() => edit({ kind: "ad" })}><Plus size={16} />新增小广告</Button>}
        </div>
      </Toolbar>
      {!visible.length ? <EmptyBlock title={brandFilter ? "该品牌暂无小广告" : brands.size ? "暂无小广告" : "请先在品牌页创建合作品牌"} /> :
        <ListTable columns={["小广告", "位置", "品牌", "展示时间（本地）", "状态", "操作"]}>
          {visible.map(item => {
            const brand = brands.get(item.brandId);
            const state = adVisibility(now, item, brand);
            return (
              <ListRow key={item.id}>
                <Cell wide>
                  <div className="flex items-center gap-3">
                    <Thumbnail url={item.imageUrl} />
                    <div className="min-w-0 [overflow-wrap:anywhere] xl:max-w-64">
                      <p className="font-medium">{item.title}</p>
                      <p className="mt-1 text-xs text-muted">排序 {item.sort} · {item.id}</p>
                    </div>
                  </div>
                </Cell>
                <Cell label="位置">
                  <Badge tone="flare">{positionLabel(item.position)}</Badge>
                </Cell>
                <Cell label="品牌">
                  <div className="[overflow-wrap:anywhere] xl:max-w-48">
                    <p>{brand?.name ?? item.brandId}</p>
                    {item.linkUrl && <p className="mt-1 text-xs text-muted">外部链接</p>}
                  </div>
                </Cell>
                <Cell label="展示时间（本地）">
                  <p className="text-xs">{item.startsAt ? localTime(item.startsAt).replace("T", " ") : "启用即开始"}</p>
                  <p className="mt-1 text-xs text-muted">{item.endsAt ? "至 " + localTime(item.endsAt).replace("T", " ") : "长期展示"}</p>
                </Cell>
                <Cell label="状态">
                  <Badge tone={state === "展示中" ? "success" : item.active ? "warning" : "muted"}>{state}</Badge>
                </Cell>
                <Cell wide>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "ad", item })}>编辑</Button>
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "adPublish", item })}>
                      {item.active ? "停用" : "启用"}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "adDelete", item })}>删除</Button>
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

export function AdEditor({ action, catalog, ...controls }: DialogControls & { action: AdAction; catalog: Catalog }) {
  const [brandId, setBrand] = useState(action.item?.brandId || "");
  const [position, setPosition] = useState(action.item?.position || "store_top");
  const brand = catalog.brands.find(b => b.id === brandId);

  if (action.kind === "adPublish") {
    const item = action.item;
    const label = item.active ? "停用小广告" : "启用小广告";
    return (
      <ShopDialog {...controls} title={label} action={label} danger={item.active}
        submit={async () => {
          await api.put(`/admin/shop/ads/${item.id}`, { ...item, active: !item.active });
          return item.active ? "小广告已停用" : "小广告已启用";
        }}>
        <p className="break-words font-semibold">{item.title}</p>
        <p className="text-sm text-muted">
          {item.active ? "仅停止展示这条广告，关联品牌保留原有设置。" :
            "启用后按设定时间在各位置展示，关联品牌需同时上架。"}
        </p>
      </ShopDialog>
    );
  }

  if (action.kind === "adDelete") {
    const item = action.item;
    return (
      <ShopDialog {...controls} title="删除小广告" action="确认删除" danger
        submit={async () => {
          await api.del(`/admin/shop/ads/${item.id}`);
          return "小广告已删除";
        }}>
        <p className="text-sm leading-relaxed text-muted">
          确认删除小广告「{item.title}」（{positionLabel(item.position)}）？删除后不可恢复；
          只想暂时不展示，请改用「停用」。
        </p>
      </ShopDialog>
    );
  }

  const item = action.item;
  async function submit(data: FormData) {
    const id = field(data, "id");
    if (!item && catalog.ads?.some(a => a.id === id)) throw new Error("广告代号已被使用，请更换。");
    const startsAt = readTime(data, "startsAt", item?.startsAt);
    const endsAt = readTime(data, "endsAt", item?.endsAt);
    if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
      throw new Error("广告结束时间必须晚于开始时间。");
    }
    const body: ShopAd = {
      id, brandId, title: field(data, "title"), imageUrl: field(data, "art"),
      linkUrl: field(data, "linkUrl"), position, startsAt, endsAt,
      sort: Number(data.get("sort")), active: data.has("active"), updatedAt: item?.updatedAt,
    };
    await api.put(`/admin/shop/ads/${id}`, body);
    return "小广告已保存";
  }
  return (
    <ShopDialog {...controls} title={item ? "编辑小广告" : "新增小广告"} action="保存小广告" wide submit={submit}>
      <Identity kind="ad" item={item} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="合作品牌">
          <Select name="brandId" required value={brandId} onChange={e => setBrand(e.currentTarget.value)}>
            <option value="" disabled>选择品牌</option>
            {catalog.brands.map(b => <option key={b.id} value={b.id}>{b.name}{b.active ? "" : "（已隐藏）"}</option>)}
          </Select>
        </FormField>
        <FormField label="广告位置">
          <Select name="position" value={position} onChange={e => setPosition(e.currentTarget.value)}>
            {AD_POSITIONS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </Select>
        </FormField>
      </div>
      <Artwork label="广告图" value={item?.imageUrl} />
      <WebLink name="linkUrl" label="跳转链接" value={item?.linkUrl} />
      <p className="text-xs leading-relaxed text-muted">
        填写链接后点击广告会跳转；留空时前端默认前往关联品牌详情页。
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="开始时间（本地）" hint="留空则启用即开始">
          <Input type="datetime-local" name="startsAt" defaultValue={localTime(item?.startsAt)} />
        </FormField>
        <FormField label="结束时间（本地）" hint="留空则长期展示">
          <Input type="datetime-local" name="endsAt" defaultValue={localTime(item?.endsAt)} />
        </FormField>
      </div>
      <Publish kind="ad" item={item} />
    </ShopDialog>
  );
}