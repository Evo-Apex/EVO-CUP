import { useEffect, useState, type FormEvent } from "react";
import { forgetID, pendingID, trackID, uncertain, useShopMutation } from "./write";
import { Reveal } from "./Reveal";
import "./reveal.css";
import { ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import { OrderCode } from "./OrderCode";
import { api, ApiError } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { demoShop, ep, shopRequestId, statusText, dateOf, missed, type Storefront } from "./data";
import type { ShopOrder, ShopProduct } from "./types";
import { Modal } from "./Modal";
import { Price, ProductImage } from "./elements";

export type ExchangeTarget =
  | { action: "redeem" | "reserve"; item: ShopProduct }
  | { action: "confirm" | "cancel" | "complete"; item: ShopOrder };

const label = {
  redeem: "确认兑换",
  reserve: "确认预约",
  confirm: "确认兑换",
  cancel: "取消预约",
  complete: "确认收货",
};
const success = {
  redeem: "兑换成功",
  reserve: "已加入预约",
  confirm: "兑换成功",
  cancel: "已取消预约",
  complete: "已确认收货",
};

export function Exchange({ s, target, close }: { s: Storefront; target: ExchangeTarget; close: () => void }) {
  const { action, item } = target;
  const creating = action === "reserve" || action === "redeem";
  const scope = "order:" + s.user?.id + ":" + action + ":" + item.id;
  const [previous] = useState(() => (creating ? pendingID(scope) : undefined));
  const [key] = useState(() => previous || shopRequestId());
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [result, setResult] = useState<ShopOrder>();
  const shipping = (action === "redeem" || action === "confirm") && item.kind === "physical";
  const sponsor = item.fulfillment === "sponsor";
  const [brandName] = useState(() =>
    "brandName" in item ? item.brandName : s.brands.find((b) => b.id === item.brandId)?.name,
  );
  const fulfillment = { fulfillment: item.fulfillment, ...(sponsor ? { brandId: item.brandId, brandName } : {}) };
  const missingSponsor = sponsor && (!item.brandId || !brandName) && action !== "cancel" && action !== "complete";
  const expired = action === "confirm" && missed(target.item);
  const form = useShopMutation({
    mutationFn: (body: Record<string, FormDataEntryValue>) => {
      if (creating) trackID(scope, key);
      return action === "redeem" || action === "reserve"
        ? api.post<ShopOrder>("/shop/orders", {
            key,
            price: item.price,
            action,
            productId: item.id,
            ...fulfillment,
            confirmHours: action === "reserve" ? target.item.confirmHours : undefined,
            ...body,
          })
        : api.post<ShopOrder>(
            "/shop/orders/" + item.id + "/" + action,
            action === "confirm" ? { ...body, ...fulfillment } : body,
          );
    },
    onSuccess: (o) => {
      forgetID(scope, key);
      if (s.user?.id !== useAuthStore.getState().user?.id) return;
      setResult(o);
      void s.refresh();
    },
    onError: (error) => {
      if (uncertain(error)) setUnconfirmed(true);
      else if (!(error instanceof ApiError && error.code === "not_sent")) {
        forgetID(scope, key);
        setUnconfirmed(false);
      }
      void s.refresh();
    },
  });
  // 服务端可能已经完成交易。仅以原请求号或原订单的最终状态找回，不按品名猜测。
  useEffect(() => {
    if (result || form.isPending || (!unconfirmed && !previous)) return;
    const found = s.orders.find((o) =>
      creating
        ? o.requestId === key
        : o.id === item.id &&
          (action === "confirm"
            ? !!o.paidAt
            : action === "complete"
              ? o.status === "completed"
              : o.status === "cancelled"),
    );
    if (found) {
      forgetID(scope, key);
      setResult({ ...found, replayed: true });
    }
  }, [result, form.isPending, unconfirmed, previous, s.orders, creating, key, item.id, action, scope]);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (form.isPending || missingSponsor || expired) return;
    form.mutate(Object.fromEntries(new FormData(e.currentTarget)));
  }
  const amount = ep(item.price) + " EP";
  const balance = s.wallet.data?.available;
  const after =
    balance !== undefined
      ? balance + item.price * (action === "cancel" ? 1 : action === "redeem" || action === "reserve" ? -1 : 0)
      : undefined;
  if (result) {
    const paid = (action === "redeem" || action === "confirm") && !!result.paidAt && result.status !== "cancelled";
    const held = result.status === "ready" || result.status === "queued";
    const title = result.replayed
      ? "已找回原订单"
      : paid
        ? success.redeem
        : held
          ? success.reserve
          : action === "complete"
            ? success.complete
            : action === "cancel"
              ? success.cancel
              : statusText[result.status];
    return (
      <Modal title={title} close={close} className={"exchange-panel" + (paid ? " exchange-success" : "")}>
        <div className="exchange-done" role="status">
          {paid && !result.replayed ? (
            <Reveal order={result} />
          ) : (
            <div className="exchange-art">
              <ProductImage src={result.imageUrl} eager />
            </div>
          )}
          <strong>{result.name}</strong>
          {result.replayed ? (
            <p>
              {statusText[result.status]} · {ep(result.price)} EP。未重复扣款
              {shipping ? "，收件信息以首次提交为准" : ""}。
            </p>
          ) : (
            <p>
              {paid
                ? "已扣除 " + amount
                : result.status === "ready" && result.expiresAt
                  ? "已预留，请在 " + dateOf(result.expiresAt, true) + " 前确认"
                  : result.status === "queued"
                    ? "已冻结 " + amount + "，当前排在第 " + result.position + " 位"
                    : result.status === "cancelled" || result.status === "expired"
                      ? "已退回 " + amount
                      : "订单已完成"}
            </p>
          )}
          {result.status === "pending" && (
            <p>
              等待{result.fulfillment === "sponsor" ? result.brandName || "赞助商" : "平台"}
              发货，物流信息可在订单中查看。
            </p>
          )}
          <OrderCode order={result} />
          <div className="shop-actions">
            <Link to="/store/orders" state={{ order: result.id }} className="store-btn blue" onClick={close}>
              查看订单 <ArrowRight size={17} />
            </Link>
            <button type="button" className="store-btn line" onClick={close}>
              完成
            </button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={label[action]} close={close} busy={form.isPending} className="exchange-panel">
      <form onSubmit={submit}>
        <div className="checkout-item">
          <div>
            <ProductImage src={item.imageUrl} eager />
          </div>
          <div>
            <strong>
              {item.name} {"subtitle" in item && item.subtitle}
            </strong>
            <Price value={item.price} />
          </div>
        </div>
        {action === "reserve" && "confirmHours" in item && (
          <p>
            预约会冻结 {amount}，按顺序补货。收到通知后请在 {item.confirmHours} 小时内确认，取消或超时会自动解冻。
          </p>
        )}
        {action === "cancel" && <p>当前排队资格将释放，{amount} 将退回可用余额。重新预约需要从队尾排起。</p>}
        {action === "complete" && <p>请在收到并核对实物后确认。确认后订单将完成。</p>}
        {action === "confirm" && <p>从已冻结的 EP 中扣除 {amount}，不会重复扣减可用余额。</p>}
        {item.kind === "code" && (action === "redeem" || action === "confirm") && (
          <p>兑换码将立即发放至「我的订单」。发码后无法撤回。</p>
        )}
        {missingSponsor && (
          <p className="shop-alert" role="alert">
            无法核实发货方，请联系管理员或取消预约。
          </p>
        )}
        {action === "reserve" && sponsor && brandName && (
          <p>由 {brandName} 负责发货。预约成功后，在确认兑换时填写收货信息。</p>
        )}
        {expired && (
          <p className="shop-alert" role="alert">
            已超过确认时间，请返回订单查看解冻进度。
          </p>
        )}
        {shipping && !missingSponsor && !expired && (
          <div className="delivery">
            <p>
              {sponsor
                ? "此商品由 " + brandName + " 发货。确认后，收货信息将提供给该赞助商用于寄送。"
                : "此商品由平台发货。收货信息仅用于此次寄送。"}
            </p>
            {demoShop && <p>本机演示，请只用下方虚构地址，不会实际寄出。</p>}
            <label>
              收件人
              <input
                name="recipient"
                required
                readOnly={form.isPending || unconfirmed}
                autoComplete={demoShop ? "off" : "name"}
                defaultValue={demoShop ? "测试选手" : ""}
                maxLength={64}
              />
            </label>
            <label>
              联系电话
              <input
                name="phone"
                type="tel"
                required
                readOnly={form.isPending || unconfirmed}
                autoComplete={demoShop ? "off" : "tel"}
                defaultValue={demoShop ? "00000000000" : ""}
                minLength={6}
                maxLength={32}
              />
            </label>
            <label>
              收货地址
              <textarea
                name="address"
                rows={2}
                required
                readOnly={form.isPending || unconfirmed}
                autoComplete={demoShop ? "off" : "street-address"}
                placeholder="省市区、街道及门牌号"
                minLength={3}
                maxLength={300}
                defaultValue={demoShop ? "演示市测试区 · 虚构地址，请勿寄送" : ""}
              />
            </label>
          </div>
        )}
        {after !== undefined && action !== "complete" && (
          <div className="exchange-summary">
            <span>操作后可用</span>
            <strong>{ep(after)} EP</strong>
          </div>
        )}
        {unconfirmed ? (
          <p role="alert" className="shop-alert">
            未收到回执，正在核对订单。可用原信息重试，不会重复扣款。
            <Link className="underline" to="/store/orders" onClick={close}>
              查看订单
            </Link>
          </p>
        ) : form.error ? (
          <p role="alert" className="shop-alert">
            {form.error.message}
          </p>
        ) : previous ? (
          <p className="shop-alert">
            上次提交的结果尚未确认。将沿用原请求号，如果订单已生效，收件信息仍以首次提交为准。
          </p>
        ) : null}
        <div className="shop-actions">
          <button
            type="submit"
            className="store-btn blue"
            disabled={form.isPending || missingSponsor || expired || (after !== undefined && after < 0)}
          >
            {form.isPending ? "正在提交…" : unconfirmed ? "按原信息重试" : label[action]}
          </button>
          <button type="button" className="store-btn line" disabled={form.isPending} onClick={close}>
            {action === "cancel" ? "保留预约" : "返回"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
