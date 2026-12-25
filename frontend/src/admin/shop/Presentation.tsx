import { useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { ImageUpload } from "@/components/ui/image-upload";
import type { ShopAd, ShopBrand, ShopCampaign, ShopProduct } from "@/features/shop/types";
import { api } from "@/lib/api";
import type { TournamentView } from "@/lib/types";
import { field, FormField } from "./shared";

type Listing = ShopBrand | ShopProduct | ShopCampaign | ShopAd;

export function Identity({ item, kind }: { item?: Listing; kind: "product" | "brand" | "campaign" | "ad" }) {
  const label = { product: "商品名称", brand: "品牌名称", campaign: "宣传位标题", ad: "广告标题" }[kind];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField label={label}>
        <Input name={kind === "campaign" || kind === "ad" ? "title" : "name"} required maxLength={kind === "brand" ? 80 : 100}
          defaultValue={item && ("title" in item ? item.title : item.name)} />
      </FormField>
      <FormField label="链接代号" hint={item ? "创建后不可更改" : "小写字母、数字和连字符，创建后不可更改"}>
        <Input name="id" required maxLength={64} pattern="[a-z0-9][a-z0-9\-]{0,63}" defaultValue={item?.id}
          placeholder={{ product: "series-one", brand: "evo", campaign: "winter-cup", ad: "alpha-banner" }[kind]}
          readOnly={!!item} autoCapitalize="off" spellCheck={false} />
      </FormField>
    </div>
  );
}

export function Artwork({ name = "art", label, value = "" }: { name?: string; label: string; value?: string }) {
  const [url, setUrl] = useState(value);
  const valid = /^(\/assets\/|\/uploads\/|https:\/\/)/.test(url.trim());
  return (
    <div className="grid min-w-0 gap-2">
      <ImageUpload kind="news-cover" value={valid ? url.trim() : ""} onChange={setUrl}
        label={label} hint="可上传图片，也可以直接填写下方的图片地址。" />
      <Input name={name} value={url} onChange={e => setUrl(e.currentTarget.value)}
        pattern="(?:/assets/|/uploads/|https://).+" maxLength={512}
        aria-label={label + "地址"} placeholder="/assets/…、/uploads/… 或 https://…" />
    </div>
  );
}

export function WebLink({ name, label, value }: { name: string; label: string; value?: string }) {
  return (
    <FormField label={label}>
      <Input type="url" name={name} maxLength={512} defaultValue={value} placeholder="https://…"
        pattern="https://.+" title="请输入以 https:// 开头的完整网址" />
    </FormField>
  );
}

export function Publish({ item, kind }: { item?: Listing; kind: "product" | "brand" | "campaign" | "ad" }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-3 text-sm">
      <label className="flex min-h-10 items-center gap-2">
        <input className="size-4" type="checkbox" name="active" defaultChecked={item?.active} />
        {{ product: "上架商品", brand: "展示品牌", campaign: "启用宣传位", ad: "启用小广告" }[kind]}
      </label>
      {kind === "product" && <label className="flex min-h-10 items-center gap-2">
        <input className="size-4" type="checkbox" name="featured" defaultChecked={item && "featured" in item && item.featured} />
        首页推荐
      </label>}
      <label className="flex min-h-10 items-center gap-2">
        排序
        <Input className="w-24" type="number" name="sort" required defaultValue={item?.sort ?? 0} />
        <span className="text-xs text-muted">小值在前</span>
      </label>
    </div>
  );
}

// 表单只显示到分钟。编辑其他字段时保留原始时间的秒数和时区。
export const localTime = (at?: string | null) => at ? format(new Date(at), "yyyy-MM-dd'T'HH:mm") : "";
export function readTime(data: FormData, key: string, original?: string | null) {
  const date = field(data, key);
  if (date === localTime(original)) return original ?? null;
  return date ? new Date(date).toISOString() : null;
}

export function Options({ title, children, onExpand }: { title: string; children: ReactNode; onExpand?: () => void }) {
  return (
    <details className="min-w-0 border-t border-line" onToggle={e => { if (e.currentTarget.open) onExpand?.(); }}>
      <summary className="cursor-pointer py-3 text-sm font-semibold hover:text-ember">{title}</summary>
      <div className="grid min-w-0 gap-4 pb-2">{children}</div>
    </details>
  );
}

function Sequence<T>({ name, rows, index, change }: {
  name: string; rows: T[]; index: number; change: (rows: T[]) => void;
}) {
  function move(by: number) {
    const next = rows.slice();
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    change(next);
  }
  return (
    <div className="flex justify-end">
      <Button type="button" variant="ghost" size="icon" aria-label={"上移" + name} disabled={!index}
        onClick={() => move(-1)}><ArrowUp size={16} /></Button>
      <Button type="button" variant="ghost" size="icon" aria-label={"下移" + name} disabled={index === rows.length - 1}
        onClick={() => move(1)}><ArrowDown size={16} /></Button>
      <Button type="button" variant="ghost" size="icon" aria-label={"移除" + name}
        onClick={() => change(rows.filter((_, i) => i !== index))}><X size={16} /></Button>
    </div>
  );
}

export function Gallery({ item }: { item?: ShopProduct }) {
  const [rows, setRows] = useState(() => (item?.gallery ?? []).map((url, key) => ({ url, key })));
  const id = useRef(rows.length);
  return (
    <Options title={`商品附图（${rows.length}/8）与详情长图`}>
      {rows.map((row, index) => (
        <div key={row.key} className="grid min-w-0 gap-1 border-b border-line pb-1">
          <Artwork label={`附图 ${index + 1}`} value={row.url} name="gallery" />
          <Sequence name={`附图 ${index + 1}`} rows={rows} change={setRows} index={index} />
        </div>
      ))}
      {rows.length < 8 && (
        <Button type="button" variant="outline" onClick={() => setRows([...rows, { key: id.current++, url: "" }])}>
          <Plus size={16} /> 添加附图
        </Button>
      )}
      <Artwork label="详情长图" name="detailUrl" value={item?.detailUrl} />
    </Options>
  );
}

type EventInfo = ShopBrand["events"][number];
const pageSize = 50;

export function BrandEvents({ item }: { item?: ShopBrand }) {
  const [enabled, setEnabled] = useState(false);
  const [ids, setIds] = useState(item?.eventIds ?? []);
  const events = useInfiniteQuery({
    queryKey: ["admin", "shop", "public-tournaments"],
    enabled,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.get<{ items: TournamentView[] }>(`/tournaments?limit=${pageSize}&offset=${pageParam}`),
    getNextPageParam: (page, pages) => page.items.length === pageSize ? pages.length * pageSize : undefined,
  });
  const available = new Map<string, EventInfo>();
  for (const page of events.data?.pages ?? []) {
    for (const event of page.items) {
      if (["registering", "checkin", "ongoing", "finished"].includes(event.status)) available.set(event.id, event);
    }
  }
  const title = (event: EventInfo) => localTime(event.startsAt).slice(0, 10) + " · " + event.title;
  return (
    <Options title={`关联公开赛事（${ids.length}）`} onExpand={() => setEnabled(true)}>
      {ids.map((id, index) => {
        const event = available.get(id) ?? item?.events?.find(e => e.id === id);
        return (
          <div key={id} className="flex flex-wrap items-center justify-between gap-x-3 border-b border-line text-sm">
            <input type="hidden" name="eventIds" value={id} />
            <span className="min-w-0 flex-1 basis-44 [overflow-wrap:anywhere]">{event ? title(event) : id}</span>
            <Sequence name={event?.title ?? id} rows={ids} change={setIds} index={index} />
          </div>
        );
      })}
      <FormField label="添加关联赛事">
        <Select value="" onChange={e => setIds([...ids, e.currentTarget.value])}>
          <option value="" disabled>{events.isPending ? "正在读取赛事…" : "选择一场公开赛事"}</option>
          {[...available.values()].filter(event => !ids.includes(event.id)).map(event => (
            <option key={event.id} value={event.id}>{title(event)}</option>
          ))}
        </Select>
      </FormField>
      {events.isError && <Button type="button" variant="outline" onClick={() => void events.refetch()}>读取失败，重试</Button>}
      {events.hasNextPage && <Button type="button" variant="outline" disabled={events.isFetchingNextPage}
        onClick={() => void events.fetchNextPage()}>加载更多赛事</Button>}
      {events.isSuccess && !available.size && !events.hasNextPage && <p className="text-sm text-muted">暂无可关联的赛事。</p>}
    </Options>
  );
}
