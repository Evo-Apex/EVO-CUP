import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { ErrorBlock, SkeletonRows } from "@/admin/components/AdminKit";
import { Input, Textarea } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { demoShop, shopRequestId } from "@/features/shop/data";
import { api } from "@/lib/api";
import {
  canShip,
  delivery,
  field,
  FormField,
  OrderSponsor,
  ShopDialog,
  type DialogControls,
  type OrderAction,
  type ProductAction,
} from "./shared";

function inspectCodes(raw: string) {
  const codes = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const duplicates = codes.length - new Set(codes).size;
  const invalid = codes.findIndex((code) => [...code].length > 256 || /\p{Cc}/u.test(code));
  const issue =
    codes.length > 1000
      ? "每批最多 1,000 个，请拆分后再导入。"
      : invalid >= 0
        ? `第 ${invalid + 1} 个兑换码超出 256 个字符或含有控制字符。`
        : duplicates > 0
          ? `本批有 ${duplicates} 个重复项，请去重后再导入。`
          : "";
  return { codes, issue };
}

export function StockAction({ action, ...controls }: DialogControls & { action: ProductAction }) {
  const item = action.item;
  const path = `/admin/shop/products/${item.id}`;
  const [{ count, issue }, setPreview] = useState({ count: 0, issue: "" });
  function preview(raw: string) {
    const { codes, issue } = inspectCodes(raw);
    setPreview({ count: codes.length, issue });
  }
  // 同个弹窗的重试复用请求号，防止响应丢失时重复扣减计划库存。
  const [key] = useState(
    () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"),
  );
  if (action.kind === "release") {
    return (
      <ShopDialog
        {...controls}
        title="提前补货"
        action="确认补货"
        submit={async (data) => {
          const quantity = Number(data.get("quantity"));
          await api.post(path + "/release", { quantity, key });
          return `已从计划库存释放 ${quantity} 件`;
        }}
      >
        <p className="break-words font-semibold">{item.name}</p>
        <p className="text-sm text-muted">
          计划库存 {item.planned} 件，排队 {item.queueSize} 人。系统会先给排队选手留货，剩余部分转入现货。
        </p>
        <FormField label="本次补货件数">
          <Input
            name="quantity"
            type="number"
            min={1}
            max={item.planned}
            required
            defaultValue={Math.min(item.planned, item.batchSize || 1)}
          />
        </FormField>
      </ShopDialog>
    );
  }
  return (
    <ShopDialog
      {...controls}
      title="导入兑换码"
      action="确认导入"
      disabled={!count || !!issue}
      submit={async (data) => {
        const { codes, issue } = inspectCodes(field(data, "codes"));
        if (issue || !codes.length) throw new Error(issue || "请填写兑换码。");
        const { added } = await api.post<{ added: number }>(path + "/codes", { codes });
        return `已导入 ${added} 个兑换码`;
      }}
    >
      <p className="break-words font-semibold">{item.name}</p>
      <p className="text-sm text-muted">
        每行一个，空行会跳过。请核对卡种，导入后后台不再显示明码。已入库的码重复提交时，整批都不会入库。
      </p>
      {demoShop && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-warning">本机演示，请勿粘贴真实兑换码</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={count > 0}
            onClick={(e) => {
              const field = e.currentTarget.form?.elements.namedItem("codes");
              if (!(field instanceof HTMLTextAreaElement) || field.value.trim()) return;
              field.value = Array.from({ length: 3 }, () => `DEMO-${item.id}-${shopRequestId()}`).join("\n");
              preview(field.value);
            }}
          >
            生成 3 个测试码
          </Button>
        </div>
      )}
      <FormField label="兑换码" hint={`已填写 ${count} 个，每批最多 1,000 个`}>
        <Textarea
          name="codes"
          className="min-h-44 font-mono"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={!!issue}
          required
          onChange={(e) => preview(e.currentTarget.value)}
        />
      </FormField>
      {issue ? (
        <p className="text-sm text-warning" role="alert">
          {issue}
        </p>
      ) : (
        <p className="break-words text-sm text-ink" role="status">
          当前现货 {item.stock} 份{count > 0 && `，本次将为「${item.name}」补充 ${count} 份`}。
        </p>
      )}
    </ShopDialog>
  );
}

interface Shipping {
  recipient: string;
  phone: string;
  address: string;
}

export function OrderEditor({ action, ...controls }: DialogControls & { action: OrderAction }) {
  const order = action.item;
  const path = `/admin/shop/orders/${order.id}`;
  const claimId = action.kind === "ship" ? action.claimId : order.shippingClaim?.claimId;
  const eligible = action.kind === "ship" && !!claimId && canShip(order);
  // 地址只在处理这笔发货时读取，关窗即从查询缓存移除。
  const shipping = useQuery({
    queryKey: ["admin", "shop", "shipping", order.id, claimId],
    queryFn: () => api.get<Shipping>(path + "/shipping"),
    enabled: eligible,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
  });
  const summary = (
    <div className="space-y-1">
      <p className="break-words font-semibold">{order.name}</p>
      <p className="text-sm text-muted">
        {delivery[order.fulfillment]} · {order.price.toLocaleString()} EP
      </p>
      <OrderSponsor order={order} />
      <p className="break-all font-mono text-xs text-muted">{order.id}</p>
    </div>
  );
  if (action.kind === "returnClaim") {
    return (
      <ShopDialog
        {...controls}
        title="放回订单"
        action="确认放回"
        danger
        submit={async (data) => {
          await api.post(path + "/release", { claimId, unshipped: data.has("unshipped") });
          return "已放回订单，其他管理员可以领取";
        }}
      >
        {summary}
        <p className="text-sm leading-relaxed text-warning">
          放回后由其他管理员重新领取，不退款。若已交给仓库或赞助商处理，请先核对并撤回发货委托。
        </p>
        <label className="flex items-start gap-2 text-sm leading-relaxed">
          <input type="checkbox" name="unshipped" required className="mt-1 size-4 shrink-0" />
          已确认尚未寄出，且没有人在代为发货。
        </label>
      </ShopDialog>
    );
  }
  if (action.kind === "takeover") {
    return (
      <ShopDialog
        {...controls}
        title="核实接管"
        action="确认接管"
        submit={async (data) => {
          await api.post(path + "/takeover", {
            claimId,
            verified: data.has("verified"),
            reason: field(data, "reason"),
          });
          return "已接管订单，可继续发货";
        }}
      >
        {summary}
        <p className="text-sm leading-relaxed text-warning">
          原处理人{order.shippingClaim?.username && " @" + order.shippingClaim.username} 已失去权限。
          请先向发货方核实。已寄出的包裹只补录原运单，寄送状态不明时请勿接管或再次寄送。
        </p>
        <FormField label="接管原因" hint="原因将写入操作日志，请勿填写收件信息。">
          <Textarea name="reason" required maxLength={200} />
        </FormField>
        <label className="flex items-start gap-2 text-sm leading-relaxed">
          <input type="checkbox" name="verified" required className="mt-1 size-4 shrink-0" />
          已向发货方核实寄送状态，确认由我继续处理。
        </label>
      </ShopDialog>
    );
  }
  if (action.kind === "cancel") {
    return (
      <ShopDialog
        {...controls}
        title="取消未发货订单"
        action="取消并退回 EP"
        danger
        submit={async (data) => {
          await api.post(path + "/cancel", { claimId, reason: field(data, "reason") });
          return "已取消订单并退回 EP";
        }}
      >
        {summary}
        <p className="text-sm leading-relaxed text-warning">
          先确认包裹尚未寄出，且没有人在代为发货。确认后将退回选手的 {order.price.toLocaleString()}{" "}
          EP，释放库存并删除收货信息。
        </p>
        <FormField label="取消原因" hint="原因将写入操作日志，请勿填写地址、电话等隐私信息。">
          <Textarea name="reason" required maxLength={200} />
        </FormField>
      </ShopDialog>
    );
  }
  return (
    <ShopDialog
      {...controls}
      title="办理发货"
      action="确认已寄出"
      disabled={!eligible || !shipping.isSuccess || shipping.isFetching}
      submit={async (data) => {
        await api.post(path + "/ship", {
          claimId,
          carrier: field(data, "carrier"),
          tracking: field(data, "tracking"),
        });
        return "已记录发货信息";
      }}
    >
      {summary}
      <p className="text-xs leading-relaxed text-muted">
        已由你领取，关闭窗口后仍可继续。需要交接时，请先确认尚未寄出，再从订单列表放回。
      </p>
      {!eligible ? null : shipping.isError ? (
        <ErrorBlock
          title="未能读取收货信息"
          message={shipping.error.message}
          onRetry={() => void shipping.refetch()}
        />
      ) : !shipping.data || shipping.isFetching ? (
        <SkeletonRows rows={2} />
      ) : (
        <address className="space-y-1 break-words border-l-2 border-flare bg-panel-2 px-3 py-2 text-sm not-italic">
          <p>
            {shipping.data.recipient}　{shipping.data.phone}
          </p>
          <p>{shipping.data.address}</p>
        </address>
      )}
      <FormField label="快递公司">
        <Input name="carrier" required maxLength={64} autoComplete="off" />
      </FormField>
      <FormField label="运单号">
        <Input name="tracking" required maxLength={80} autoComplete="off" spellCheck={false} />
      </FormField>
      <label className="flex items-start gap-2 text-sm leading-relaxed">
        <input type="checkbox" required className="mt-1 size-4 shrink-0" />
        {order.fulfillment === "sponsor" ? "已核对下单时的赞助商，确认由该赞助商寄出。" : "已核对并寄出。"}
        确认后将删除收货信息，并通知选手查看物流。
      </label>
    </ShopDialog>
  );
}
