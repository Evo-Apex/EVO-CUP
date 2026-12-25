import { useEffect, useState } from "react";
import { Plus } from "lucide-react";

import { EmptyBlock, Panel, Toolbar } from "@/admin/components/AdminKit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import type { Catalog, ShopBrand, ShopCampaign, ShopProduct } from "@/features/shop/types";
import { api } from "@/lib/api";
import { Artwork, Identity, localTime, Publish, readTime, WebLink } from "./Presentation";
import { Cell, field, FormField, ListRow, ListTable, ShopDialog, Thumbnail, type DialogControls } from "./shared";

export type CampaignAction =
  | { kind: "campaign"; item?: ShopCampaign }
  | { kind: "publish"; item: ShopCampaign };

function visibility(now: number, item: ShopCampaign, brand?: ShopBrand, product?: ShopProduct) {
  if (!item.active) return "未启用";
  if (item.endsAt && Date.parse(item.endsAt) <= now) return "已结束";
  if (!brand?.active) return "品牌已隐藏";
  // 波 P107：品牌合约期——到期或未到期的品牌，宣传位同步不可见。
  if (brand.endsAt && Date.parse(brand.endsAt) <= now) return "品牌合约已结束";
  if (brand.startsAt && Date.parse(brand.startsAt) > now) return "品牌待开始";
  if (item.productId && !product?.active) return "商品已下架";
  if (item.startsAt && Date.parse(item.startsAt) > now) return "待开始";
  return "展示中";
}

export function Campaigns({ catalog, edit }: { catalog: Catalog; edit: (action: CampaignAction) => void }) {
  // 保持列表打开时，跨越展示期边界即可更新状态，无需轮询后台。
  const [now, setNow] = useState(Date.now);
  // 品牌筛选（波 P106）：宣传位多了按品牌收窄列表。
  const [brandFilter, setBrandFilter] = useState("");
  useEffect(() => {
    let next = Infinity;
    for (const item of catalog.campaigns ?? []) {
      if (!item.active) continue;
      for (const date of [item.startsAt, item.endsAt]) {
        const time = date && Date.parse(date);
        if (time && time > now) next = Math.min(next, time);
      }
    }
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.max(0, next - Date.now() + 1)));
    return () => clearTimeout(timer);
  }, [catalog.campaigns, now]);
  const brands = new Map(catalog.brands.map(b => [b.id, b]));
  const products = new Map(catalog.products.map(p => [p.id, p]));
  const visible = (catalog.campaigns ?? []).filter(item => !brandFilter || item.brandId === brandFilter);
  return (
    <Panel>
      <Toolbar className="items-center justify-between">
        <p className="text-sm text-muted">品牌隐藏或关联商品下架时，宣传位会同步隐藏。</p>
        <div className="flex items-center gap-2">
          {brands.size > 1 && (
            <Select aria-label="按品牌筛选" value={brandFilter} onChange={e => setBrandFilter(e.target.value)} className="w-44">
              <option value="">全部品牌</option>
              {catalog.brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          )}
          {brands.size > 0 && <Button onClick={() => edit({ kind: "campaign" })}><Plus size={16} />新增宣传位</Button>}
        </div>
      </Toolbar>
      {!visible.length ? <EmptyBlock title={brandFilter ? "该品牌暂无宣传位" : brands.size ? "暂无宣传位" : "请先在品牌页创建合作品牌"} /> :
        <ListTable columns={["宣传位", "关联内容", "展示时间（本地）", "状态", "操作"]}>
          {visible.map(item => {
            const brand = brands.get(item.brandId);
            const product = products.get(item.productId);
            const state = visibility(now, item, brand, product);
            return (
              <ListRow key={item.id}>
                <Cell wide>
                  <div className="flex items-center gap-3">
                    <Thumbnail url={item.imageUrl || product?.imageUrl || brand?.coverUrl || ""} />
                    <div className="min-w-0 [overflow-wrap:anywhere] xl:max-w-64">
                      <p className="font-medium">{item.title}</p>
                      <p className="mt-1 text-xs text-muted">排序 {item.sort} · {item.id}</p>
                    </div>
                  </div>
                </Cell>
                <Cell label="关联内容">
                  <div className="[overflow-wrap:anywhere] xl:max-w-48">
                    <p>{brand?.name ?? item.brandId}</p>
                    {product && <p className="mt-1 text-xs text-muted">{product.name}</p>}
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
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "campaign", item })}>编辑</Button>
                    <Button variant="outline" size="sm" onClick={() => edit({ kind: "publish", item })}>
                      {item.active ? "停用" : "启用"}
                    </Button>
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

export function CampaignEditor({ action, catalog, ...controls }: DialogControls & { action: CampaignAction; catalog: Catalog }) {
  const [brandId, setBrand] = useState(action.item?.brandId || "");
  const [productId, setProduct] = useState(action.item?.productId || "");
  const brand = catalog.brands.find(b => b.id === brandId);
  const products = catalog.products.filter(p => p.brandId === brandId);

  if (action.kind === "publish") {
    const item = action.item;
    const label = item.active ? "停用宣传位" : "启用宣传位";
    return (
      <ShopDialog {...controls} title={label} action={label} danger={item.active}
        submit={async () => {
          await api.put(`/admin/shop/campaigns/${item.id}`, { ...item, active: !item.active });
          return item.active ? "宣传位已停用" : "宣传位已启用";
        }}>
        <p className="break-words font-semibold">{item.title}</p>
        <p className="text-sm text-muted">
          {item.active ? "仅停止展示此宣传位，关联品牌和商品仍保留原有设置。" :
            "启用后按设定时间展示，关联品牌和商品需同时上架。"}
        </p>
      </ShopDialog>
    );
  }

  const item = action.item;
  async function submit(data: FormData) {
    const id = field(data, "id");
    if (!item && catalog.campaigns?.some(c => c.id === id)) throw new Error("宣传位代号已被使用，请更换。");
    const imageUrl = field(data, "art");
    if (!productId && !imageUrl && !brand?.coverUrl) {
      throw new Error("未关联商品时，请提供宣传背景图或先设置品牌封面。");
    }
    const startsAt = readTime(data, "startsAt", item?.startsAt);
    const endsAt = readTime(data, "endsAt", item?.endsAt);
    if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
      throw new Error("展示结束时间必须晚于开始时间。");
    }
    const body: ShopCampaign = {
      id, brandId, productId, title: field(data, "title"), subtitle: field(data, "subtitle"),
      imageUrl, linkUrl: field(data, "linkUrl"), startsAt, endsAt, sort: Number(data.get("sort")),
      ctaText: field(data, "ctaText"), ctaUrl: field(data, "ctaUrl"), ctaEnabled: data.has("ctaEnabled"),
      active: data.has("active"), updatedAt: item?.updatedAt,
    };
    await api.put(`/admin/shop/campaigns/${id}`, body);
    return "宣传位已保存";
  }
  return (
    <ShopDialog {...controls} title={item ? "编辑宣传位" : "新增宣传位"} action="保存宣传位" wide submit={submit}>
      <Identity kind="campaign" item={item} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="合作品牌">
          <Select name="brandId" required value={brandId} onChange={e => { setBrand(e.currentTarget.value); setProduct(""); }}>
            <option value="" disabled>选择品牌</option>
            {catalog.brands.map(b => <option key={b.id} value={b.id}>{b.name}{b.active ? "" : "（已隐藏）"}</option>)}
          </Select>
        </FormField>
        <FormField label="关联商品">
          <Select name="productId" value={productId} disabled={!brandId} onChange={e => setProduct(e.currentTarget.value)}>
            <option value="">不关联商品</option>
            {products.map(p => <option key={p.id} value={p.id}>{p.name}{p.active ? "" : "（已下架）"}</option>)}
          </Select>
        </FormField>
      </div>
      <FormField label="副标题">
        <Input name="subtitle" maxLength={180} defaultValue={item?.subtitle} />
      </FormField>
      <Artwork label="宣传背景图" value={item?.imageUrl} />
      {!productId && <p className="text-xs text-muted">{brand?.coverUrl ? "不上传背景图时使用品牌封面。" : "未关联商品且无品牌封面时需要提供背景图。"}</p>}
      <WebLink name="linkUrl" label="官网链接" value={item?.linkUrl} />
      <p className="text-xs leading-relaxed text-muted">
        填写链接后，主按钮会打开外部网站。留空时前往{productId ? "商品详情" : "品牌主页"}。
      </p>
      {/* 波 P113：附加按钮——自定义名称 + 链接 + 开关，与「前往官网」并排。 */}
      <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
        <FormField label="附加按钮名称" hint="如「专属下载」· 最多 40 字">
          <Input name="ctaText" maxLength={40} defaultValue={item?.ctaText} placeholder="专属下载" />
        </FormField>
        <FormField label="附加按钮链接" hint="留空跳商品/品牌">
          <Input type="url" name="ctaUrl" maxLength={512} defaultValue={item?.ctaUrl} placeholder="https://…" />
        </FormField>
      </div>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input className="size-4" type="checkbox" name="ctaEnabled" defaultChecked={item?.ctaEnabled} />
        显示附加按钮
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="开始时间（本地）" hint="留空则启用即开始">
          <Input type="datetime-local" name="startsAt" defaultValue={localTime(item?.startsAt)} />
        </FormField>
        <FormField label="结束时间（本地）" hint="留空则长期展示">
          <Input type="datetime-local" name="endsAt" defaultValue={localTime(item?.endsAt)} />
        </FormField>
      </div>
      <Publish kind="campaign" item={item} />
    </ShopDialog>
  );
}
