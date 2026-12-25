import { useState, type ComponentProps } from "react";

import { Input, Select, Textarea } from "@/components/ui/form";
import type { Catalog, ShopBrand, ShopProduct } from "@/features/shop/types";
import { api } from "@/lib/api";
import { field, FormField, kinds, ShopDialog, tiers, type DialogControls } from "./shared";
import { Artwork, BrandEvents, Gallery, Identity, localTime, Options, Publish, readTime, WebLink } from "./Presentation";

export type CatalogAction =
  | { kind: "brand"; item?: ShopBrand }
  | { kind: "brandDelete"; item: ShopBrand }
  | { kind: "product"; item?: ShopProduct }
  | { kind: "toggle"; item: ShopBrand | ShopProduct };

function NumberField({ label, hint, ...props }: ComponentProps<"input"> & { label: string; hint?: string }) {
  return (
    <FormField label={label} hint={hint}>
      <Input type="number" min={0} max={100_000_000} step={1} required {...props} />
    </FormField>
  );
}

function Inventory({ item, code }: { item?: ShopProduct; code: boolean }) {
  const [planned, setPlanned] = useState(String(item?.planned ?? 0));
  const [reserve, setReserve] = useState(item?.reservable ?? false);
  const total = (item?.stock ?? 0) + (item?.planned ?? 0);
  const scheduled = Number(planned) > 0;
  return (
    <section className="grid gap-3 border-t border-line pt-4">
      <h3 className="font-semibold">库存与预约</h3>
      {code &&
        <p className="text-xs leading-relaxed text-muted">
          兑换码由系统自动发放。请在保存后导入兑换码，再按需要将现货移至计划库存。
        </p>}
      <div className="grid grid-cols-2 gap-3">
        {code ?
          <NumberField label="现货" name="stock" value={Math.max(0, total - Number(planned))} readOnly /> :
          <NumberField label="现货" name="stock" defaultValue={item?.stock ?? 0} />}
        <NumberField label="计划库存" name="planned" max={code ? total : 100_000_000}
          value={planned} onChange={(e) => setPlanned(e.currentTarget.value)} />
      </div>
      <p className="text-xs leading-relaxed text-muted">
        计划库存是已经落实、尚未开放兑换的数量。补货会优先分给排队选手。
        {!!item?.queueSize && ` 目前已有 ${item.queueSize} 人排队。`}
      </p>
      {scheduled && (
        <>
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input className="size-4" type="checkbox" name="reservable" checked={reserve} onChange={e => setReserve(e.currentTarget.checked)} />
            现货不足时允许预约
          </label>
          <FormField label="下次补货时间（本地时间）" hint={reserve ? "开放预约需要设置补货时间与每批数量" : "不填则仅手动补货"}>
            <Input type="datetime-local" name="next" required={reserve || !!item?.queueSize} defaultValue={localTime(item?.nextReleaseAt)} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="每批数量" min={reserve ? 1 : 0} name="batch" defaultValue={item?.batchSize || 1} />
            <NumberField label="间隔天数" name="interval" max={36500} defaultValue={item?.releaseDays ?? 0} hint="填 0 按北京时间逐月补货" />
            {(reserve || !!item?.queueSize) && <>
              <NumberField label="预约人数上限" name="maxQueue" defaultValue={item?.maxQueue ?? 0} hint="填 0 按计划库存" />
              <NumberField label="确认时限（小时）" name="hours" min={1} max={8760} defaultValue={item?.confirmHours ?? 48} />
            </>}
          </div>
        </>
      )}
    </section>
  );
}

export function CatalogEditor({ action, catalog, ...controls }: DialogControls & { action: CatalogAction; catalog: Catalog }) {
  const [kind, setKind] = useState<ShopProduct["kind"]>(action.kind === "product" && action.item ? action.item.kind : "physical");
  if (action.kind === "toggle") {
    const item = action.item;
    const product = "brandId" in item;
    const label = product ? (item.active ? "下架商品" : "上架商品") : (item.active ? "隐藏品牌" : "展示品牌");
    const count = catalog.products.filter(p => p.brandId === item.id && p.active).length;
    const linked = catalog.campaigns?.filter(c => c.active && (product ? c.productId : c.brandId) === item.id).length ?? 0;
    return (
      <ShopDialog {...controls} title={label} action={label} danger={item.active}
        submit={async () => {
          await api.put(`/admin/shop/${product ? "products" : "brands"}/${item.id}`, { ...item, active: !item.active });
          return "展示状态已更新";
        }}>
        <p className="break-words font-semibold">{item.name}</p>
        <p className="text-sm text-muted">
          {product
            ? item.active ? "下架后不再接受新兑换。已预约和已兑换的订单继续处理。" : "所属品牌也在展示时，选手才能看到这件商品。"
            : item.active ? `同时隐藏旗下 ${count} 件已上架商品。已有预约和订单仍然有效。` : `同时展示旗下 ${count} 件已上架商品。`}
        </p>
        {linked > 0 && <p className="text-sm text-muted">
          关联的 {linked} 个已启用宣传位将{item.active ? "同时隐藏" : "按原有排期和上下架状态展示"}。
        </p>}
      </ShopDialog>
    );
  }
  if (action.kind === "brandDelete") {
    const brand = action.item;
    const products = catalog.products.filter(p => p.brandId === brand.id).length;
    const campaignCount = (catalog.campaigns ?? []).filter(c => c.brandId === brand.id).length;
    return (
      <ShopDialog {...controls} title="删除品牌" action="确认删除" danger
        submit={async () => {
          await api.del(`/admin/shop/brands/${brand.id}`);
          return "品牌已删除";
        }}>
        <p className="text-sm leading-relaxed text-muted">
          确认删除合作品牌「{brand.name}」？
          {products > 0 || campaignCount > 0
            ? ` 名下还有 ${products} 件商品、${campaignCount} 个宣传位——后端会拒绝，先清理挂钩，或者改用「隐藏」。`
            : " 名下没有商品和宣传位，删除后不可恢复。"}
        </p>
      </ShopDialog>
    );
  }

  if (action.kind === "brand") {
    const brand = action.item;
    return (
      <ShopDialog {...controls} title={brand ? "编辑品牌" : "新增品牌"} action="保存品牌" wide
        submit={async (data) => {
          const id = field(data, "id");
          if (!brand && catalog.brands.some(b => b.id === id)) throw new Error("该品牌代号已被使用，请更换。");
          const coverUrl = field(data, "coverUrl");
          if (!coverUrl && catalog.campaigns?.some(c => c.brandId === id && !c.productId && !c.imageUrl)) {
            throw new Error("有宣传位在使用品牌封面，请先为它们配置独立背景图或关联商品。");
          }
          const body: Omit<ShopBrand, "events"> = {
            id, name: field(data, "name"), logoUrl: field(data, "art"), website: field(data, "website"),
            coverUrl, storeUrl: field(data, "storeUrl"), eventIds: data.getAll("eventIds").map(String),
            description: field(data, "description"), sort: Number(data.get("sort")), active: data.has("active"),
            startsAt: readTime(data, "startsAt", brand?.startsAt),
            endsAt: readTime(data, "endsAt", brand?.endsAt),
            updatedAt: brand?.updatedAt,
          };
          await api.put(`/admin/shop/brands/${id}`, body);
          return "品牌已保存";
        }}>
        <Identity kind="brand" item={brand} />
        <Artwork label="品牌标志" value={brand?.logoUrl} />
        <FormField label="品牌简介">
          <Textarea name="description" maxLength={2000} defaultValue={brand?.description} />
        </FormField>
        <Options title="品牌封面与网站">
          <Artwork label="品牌封面" name="coverUrl" value={brand?.coverUrl} />
          <WebLink name="website" label="官网链接" value={brand?.website} />
          <WebLink name="storeUrl" label="旗舰店链接" value={brand?.storeUrl} />
        </Options>
        <BrandEvents item={brand} />
        <Options title="合约期（可选）">
          <FormField label="开始时间" hint="留空则保存即生效">
            <Input type="datetime-local" name="startsAt" defaultValue={localTime(brand?.startsAt)} />
          </FormField>
          <FormField label="结束时间" hint="留空则长期展示；到期自动从商城下架，admin 仍可见">
            <Input type="datetime-local" name="endsAt" defaultValue={localTime(brand?.endsAt)} />
          </FormField>
        </Options>
        <Publish kind="brand" item={brand} />
      </ShopDialog>
    );
  }

  const product = action.item;
  const code = kind === "code";
  async function submit(data: FormData) {
    const id = field(data, "id");
    if (!product && catalog.products.some(p => p.id === id)) throw new Error("该商品代号已被使用，请更换。");
    const brandId = field(data, "brandId");
    if (product && brandId !== product.brandId && catalog.campaigns?.some(c => c.productId === id)) {
      throw new Error("已有宣传位关联这件商品，请先调整宣传位再更换品牌。");
    }
    const nextReleaseAt = readTime(data, "next", product?.nextReleaseAt);
    const qty = (key: string) => Number(data.get(key));
    const planned = qty("planned");
    if (planned && nextReleaseAt && !qty("batch")) throw new Error("定时补货的每批数量至少为 1。");
    if (planned + qty("stock") < (product?.queueSize ?? 0)) throw new Error("请为已经排队的选手保留足够的库存。");
    const body: Omit<ShopProduct, "createdAt" | "updatedAt" | "queueSize" | "wishCount" | "redeemed"> & { updatedAt?: string } = {
      id, kind, brandId, name: field(data, "name"), category: field(data, "category"),
      imageUrl: field(data, "art"), subtitle: field(data, "subtitle"), description: field(data, "description"),
      gallery: data.getAll("gallery").map(url => String(url).trim()).filter(Boolean),
      detailUrl: field(data, "detailUrl"), buyUrl: field(data, "buyUrl"), deliveryNote: field(data, "deliveryNote"),
      displayTier: field(data, "displayTier") as ShopProduct["displayTier"],
      price: qty("price"), stock: qty("stock"), planned,
      batchSize: planned ? qty("batch") : product?.batchSize ?? 0,
      releaseDays: planned ? qty("interval") : product?.releaseDays ?? 0,
      nextReleaseAt, reservable: planned ? data.has("reservable") : product?.reservable ?? false,
      maxQueue: data.has("maxQueue") ? qty("maxQueue") : product?.maxQueue ?? 0,
      confirmHours: qty("hours") || product?.confirmHours || 48, limitDays: qty("limit"),
      fulfillment: kind !== "physical" ? "auto" : field(data, "delivery") === "sponsor" ? "sponsor" : "platform",
      featured: data.has("featured"), active: data.has("active"), sort: qty("sort"), updatedAt: product?.updatedAt,
    };
    await api.put(`/admin/shop/products/${id}`, body);
    return "商品已保存";
  }
  return (
    <ShopDialog {...controls} title={product ? "编辑商品" : "新增商品"} action="保存商品" wide submit={submit}>
      <Identity item={product} kind="product" />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="合作品牌">
          <Select name="brandId" required defaultValue={product?.brandId || ""}>
            <option value="" disabled>选择品牌</option>
            {catalog.brands.map(b => <option key={b.id} value={b.id}>{b.name}{b.active ? "" : "（已隐藏）"}</option>)}
          </Select>
        </FormField>
        <FormField label="分类">
          <Input name="category" list="shop-categories" required maxLength={40} placeholder="游戏外设" defaultValue={product?.category} />
          <datalist id="shop-categories">
            {Array.from(new Set(catalog.products.map(p => p.category))).map(c => <option key={c} value={c} />)}
          </datalist>
        </FormField>
        <FormField label="商品类型">
          <Select value={kind} disabled={!!product} onChange={e => setKind(e.currentTarget.value as ShopProduct["kind"])}>
            {Object.entries(kinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </FormField>
        {kind === "physical" && <FormField label="发货方式">
          <Select name="delivery" defaultValue={product?.fulfillment || "platform"}>
            <option value="platform">平台发货</option>
            <option value="sponsor">赞助商发货</option>
          </Select>
        </FormField>}
        <NumberField label="兑换价格（EP）" name="price" min={1} max={1_000_000_000} defaultValue={product?.price} />
        {kind === "cosmetic" ? (
          <p className="self-center text-sm text-muted">装扮自动归入选手账户，每人仅可兑换一次。</p>
        ) : (
          <NumberField label="每人限兑一次的间隔天数" name="limit" max={36500} defaultValue={product?.limitDays ?? 0} hint="填 0 不设间隔" />
        )}
      </div>
      <Artwork label="商品主图" value={product?.imageUrl} />
      <Inventory key={kind} item={product} code={code} />
      <Options title="展示级别、商品详情与发放说明">
        <FormField label="展示级别">
          <Select name="displayTier" defaultValue={product?.displayTier || "standard"}>
            {Object.entries(tiers).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </FormField>
        <FormField label="副标题">
          <Input name="subtitle" maxLength={180} defaultValue={product?.subtitle} />
        </FormField>
        <FormField label="详情">
          <Textarea name="description" maxLength={5000} defaultValue={product?.description} />
        </FormField>
        <FormField label="发放说明">
          <Textarea name="deliveryNote" maxLength={1000} defaultValue={product?.deliveryNote} />
        </FormField>
        <WebLink name="buyUrl" label="官方购买链接" value={product?.buyUrl} />
      </Options>
      <Gallery item={product} />
      <Publish item={product} kind="product" />
    </ShopDialog>
  );
}
