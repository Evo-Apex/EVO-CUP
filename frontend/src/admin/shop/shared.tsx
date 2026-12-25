import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { Package, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { ShopOrder, ShopProduct } from "@/features/shop/types";

export const kinds = { physical: "实物", code: "兑换码", cosmetic: "装扮" };
export const tiers = {
  standard: "标准", premium: "精选", flagship: "旗舰", limited: "限定",
} satisfies Record<ShopProduct["displayTier"], string>;
export const delivery = { platform: "平台发货", sponsor: "赞助商发货", auto: "自动发放" };
export const statuses = {
  pending: "待发货", shipped: "已发货", completed: "已完成", queued: "排队中",
  ready: "待确认", expired: "已过期", cancelled: "已取消",
} satisfies Record<ShopOrder["status"], string>;

export type DialogControls = { close: () => void; refresh: () => void };
export type ProductAction = { kind: "codes"; item: ShopProduct } | { kind: "release"; item: ShopProduct };
export interface AdminOrder extends ShopOrder {
  shippingClaim?: { claimId: string; mine: boolean; username: string; canTakeOver: boolean };
}
export type OrderAction =
  | { kind: "ship"; item: AdminOrder; claimId: string }
  | { kind: "cancel"; item: AdminOrder }
  | { kind: "returnClaim"; item: AdminOrder }
  | { kind: "takeover"; item: AdminOrder };

// 只认下单时记录的赞助商。调整商品所属品牌后，原发货方和收件信息的可见范围不能跟着变。
function hasSponsor(order: ShopOrder) {
  return !!(order.brandId?.trim() && order.brandName?.trim());
}

export function canShip(order: ShopOrder) {
  return order.status === "pending" && order.kind === "physical" &&
    (order.fulfillment === "platform" || (order.fulfillment === "sponsor" && hasSponsor(order)));
}

export function OrderSponsor({ order }: { order: ShopOrder }) {
  if (order.fulfillment !== "sponsor") return null;
  if (!hasSponsor(order)) {
    return (
      <p className="mt-1 max-w-sm text-xs leading-relaxed text-warning">
        缺少下单时的赞助商信息。
        {order.status === "pending" && "无法查看地址或发货，请联系负责人核实，或取消订单退款。"}
      </p>
    );
  }
  return (
    <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
      下单时发货方　<strong className="font-semibold text-ink">{order.brandName}</strong>
      <span className="ml-2 font-mono">{order.brandId}</span>
    </p>
  );
}

export function field(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}

export function FormField({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 content-start gap-1.5 text-xs font-medium text-ink">
      {label}
      {children}
      {hint && <span className="font-normal leading-relaxed text-muted">{hint}</span>}
    </label>
  );
}

// 原生模态框保持后台配色，限制焦点且关闭后回到触发按钮。提交期间禁止二次提交与误关。
export function ShopDialog({
  title, action, close, refresh, submit, children, danger, disabled, wide,
}: DialogControls & {
  title: string;
  action: string;
  submit: (data: FormData) => Promise<string>;
  children: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = previous;
    };
  }, []);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || disabled) return;
    if (event.currentTarget.querySelector('[aria-busy="true"]')) {
      setError("请等图片上传完成后再保存。");
      return;
    }
    const data = new FormData(event.currentTarget);
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const message = await submit(data);
      toast.success(message);
      close();
      refresh();
    } catch (err) {
      lock.current = false;
      setBusy(false);
      if (err instanceof ApiError && (err.status === 403 || err.status === 409)) refresh();
      setError(err instanceof Error ? err.message : "保存失败，请重试。");
    }
  }
  return (
    <dialog ref={ref} aria-labelledby={id}
      onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}
      className={cn("m-auto w-[calc(100%_-_24px)] border border-line bg-panel p-0 text-ink backdrop:bg-black/70", wide ? "max-w-2xl" : "max-w-md")}
    >
      <form className="flex max-h-[min(90dvh,860px)] flex-col" onSubmit={save}>
        <div className="flex shrink-0 items-center justify-between border-b border-line pl-5 pr-1">
          <h2 id={id} className="text-lg font-semibold">{title}</h2>
          <Button type="button" variant="ghost" size="icon" className="size-12" disabled={busy} onClick={close} aria-label="关闭">
            <X size={18} />
          </Button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-5">
          <fieldset className="grid min-w-0 gap-4" disabled={busy}>{children}</fieldset>
        </div>
        <footer className="shrink-0 border-t border-line p-3">
          {error && <p className="mb-2 break-words px-1 text-sm text-warning" role="alert">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" disabled={busy} variant="outline" onClick={close}>返回</Button>
            <Button type="submit" variant={danger ? "danger" : "primary"} disabled={busy || disabled}>
              {busy ? "提交中…" : action}
            </Button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}

export function Thumbnail({ url }: { url: string }) {
  const [failed, setFailed] = useState("");
  return (
    <span className="grid size-14 shrink-0 place-items-center border border-line bg-panel-2">
      {url && url !== failed ? (
        <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-contain"
          onError={() => setFailed(url)} />
      ) : <Package aria-hidden size={18} className="text-muted" />}
    </span>
  );
}

/** 小屏每行切换为带字段名的两列，保留所有操作。 */
export function ListTable({ columns, children }: { columns: string[]; children: ReactNode }) {
  return (
    <table className="block w-full text-left text-sm xl:table">
      <thead className="hidden border-b border-line bg-panel-2/60 text-xs tracking-wider text-muted xl:table-header-group">
        <tr>{columns.map((column) => <th scope="col" key={column} className="whitespace-nowrap px-4 py-3 font-medium">{column}</th>)}</tr>
      </thead>
      <tbody className="block divide-y divide-line xl:table-row-group">{children}</tbody>
    </table>
  );
}

export function ListRow({ children, className, ...props }: ComponentProps<"tr"> & { children: ReactNode }) {
  return (
    <tr {...props} className={cn("grid grid-cols-2 gap-3 p-4 transition-colors hover:bg-panel-2/30 max-xl:[&_button]:min-h-11 xl:table-row xl:p-0", className)}>{children}</tr>
  );
}

export function Cell({ label, children, wide }: { label?: string; children: ReactNode; wide?: boolean }) {
  return (
    <td className={cn("block min-w-0 break-words align-middle xl:table-cell xl:px-4 xl:py-3", wide && "col-span-2")}>
      {label && <p className="mb-1 text-xs text-muted xl:hidden">{label}</p>}
      {children}
    </td>
  );
}
