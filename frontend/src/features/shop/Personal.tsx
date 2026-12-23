import { useEffect, useState } from "react";
import { useShopMutation } from "./write";
import { ArrowRight, ArrowUpRight, ChevronDown, Package, Truck } from "lucide-react";
import type { EPEntry } from "./types";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { awaiting, dateOf, ep, missed, statusText, useWallet, type Storefront } from "./data";
import { Cards } from "./Catalog";
import { EPCoin3D } from "./coin";
import { EPNumber } from "./Balance";
import type { ExchangeTarget } from "./Exchange";
import { OrderCode } from "./OrderCode";
import { Empty, Price, ProductImage } from "./elements";
import { entryEP, rankBands } from "./rules";

export function Wishlist({ s }: { s: Storefront }) {
  const items = s.wishes.flatMap((id) => s.products.filter((p) => p.id === id));
  const hidden = s.wishes.filter((id) => !s.products.some((p) => p.id === id));
  return (
    <>
      <h2 className="store-title">
        我的心愿单 <small>{s.wishes.length}</small>
      </h2>
      {items.length > 0 && <Cards s={s} items={items} wishlist />}
      {hidden.map((id) => (
        <div key={id} className="order-row">
          <span>已下架的商品 · {id}</span>
          <button className="store-btn line" onClick={() => s.toggle(id)}>
            移出心愿单
          </button>
        </div>
      ))}
      {!s.wishes.length && <Empty title="还没有收藏的商品" hint="点击商品上的心形按钮，随时查看还差多少 EP。" />}
    </>
  );
}

export function Orders({ s, act }: { s: Storefront; act: (target: ExchangeTarget) => void }) {
  const { state, pathname } = useLocation();
  const navigate = useNavigate();
  const reservations = pathname === "/store/reservations";
  const [filterName, setFilterName] = useState("全部");
  const kind = reservations ? "预约中" : filterName;
  const choose = (k: string) => {
    setFilterName(k === "预约中" ? "全部" : k);
    if (reservations !== (k === "预约中"))
      navigate(k === "预约中" ? "/store/reservations" : "/store/orders", { replace: true });
  };
  const filter = (value: string) =>
    s.orders.filter(
      (o) =>
        value === "全部" ||
        (value === "预约中"
          ? awaiting(o)
          : value === "待发货"
            ? o.status === "pending"
            : value === "已发货"
              ? o.status === "shipped"
              : value === "已完成"
                ? o.status === "completed"
                : o.status === "cancelled" || o.status === "expired"),
    );
  const orders = filter(kind);
  const frame = useShopMutation({
    mutationFn: (productId: string) => api.put("/shop/frame", { productId }),
    onSuccess: async () => {
      await s.refresh();
      toast.success("已更新头像框");
    },
    onError: (e) => toast.error(e.message),
  });
  useEffect(() => {
    if (!state?.order) return;
    document.getElementById("order-" + state.order)?.scrollIntoView({ block: "center" });
  }, [state?.order]);
  return (
    <>
      <h2 className="store-title">
        {reservations ? "我的预约" : "我的订单"} <small>{reservations ? orders.length : s.orders.length}</small>
      </h2>
      <div className="store-categories order-nav">
        {["全部", "预约中", "待发货", "已发货", "已完成", "已取消"].map((k) => (
          <button key={k} aria-pressed={k === kind} onClick={() => choose(k)}>
            {k}
            {k === "预约中" && filter(k).length ? " · " + filter(k).length : ""}
          </button>
        ))}
      </div>
      {orders.map((o) => {
        const equipped = o.productId === s.me.data?.equippedFrameId;
        const expired = missed(o);
        const item = s.products.find((p) => p.id === o.productId);
        const batch = o.status === "queued" && item?.batchSize ? Math.ceil(o.position / item.batchSize) : 0;
        return (
          <article className="order-row" key={o.id} id={"order-" + o.id}>
            <div className="order-preview">
              <ProductImage src={o.imageUrl} />
            </div>
            <div className="order-main">
              <div className="order-name">
                {item ? (
                  <Link to={"/store/products/" + o.productId} state={{ origin: "order" }}>
                    <strong>{o.name}</strong>
                  </Link>
                ) : (
                  <strong>{o.name}</strong>
                )}
                <span>{expired ? "确认截止，等待解冻" : statusText[o.status]}</span>
              </div>
              <small>
                {dateOf(o.createdAt, true)} · 订单号 {o.id}
              </small>
              {expired && <p>确认时间已过，系统正在处理 {ep(o.price)} EP 的解冻。</p>}
              {!expired && awaiting(o) && (
                <p>
                  {o.status === "ready" && o.expiresAt
                    ? "请在 " + dateOf(o.expiresAt, true) + " 前确认兑换"
                    : "当前排在第 " + o.position + " 位"}{" "}
                  · 已冻结 {ep(o.price)} EP
                </p>
              )}
              {batch > 0 && item?.nextReleaseAt && (
                <p>
                  前方 {o.position - 1} 人，预计第 {batch} 批获得资格。下一批补货时间为 {dateOf(item.nextReleaseAt)}
                  。
                </p>
              )}
              {o.status === "pending" && (
                <p>
                  <Package size={15} />
                  等待{o.fulfillment === "sponsor" ? o.brandName || "赞助商" : "平台"}发货
                </p>
              )}
              {o.tracking && (
                <p>
                  <Truck size={15} />
                  {o.carrier} · {o.tracking}
                </p>
              )}
              {o.status === "expired" && <p>确认超时，冻结的 EP 已退回。</p>}
              {o.status === "cancelled" && <p>相关 EP 已退回可用余额。</p>}
              {o.kind === "code" && <OrderCode order={o} />}
            </div>
            <div className="order-action">
              <Price value={o.price} />
              <div className="shop-actions">
                {!expired && o.status === "ready" && (
                  <button className="store-btn blue" onClick={() => act({ action: "confirm", item: o })}>
                    确认兑换
                  </button>
                )}
                {!expired && awaiting(o) && (
                  <button className="store-btn line" onClick={() => act({ action: "cancel", item: o })}>
                    取消预约
                  </button>
                )}
                {o.status === "shipped" && (
                  <button className="store-btn blue" onClick={() => act({ action: "complete", item: o })}>
                    确认收货
                  </button>
                )}
                {o.kind === "cosmetic" && o.status === "completed" && (
                  <button
                    className="store-btn line"
                    disabled={frame.isPending}
                    onClick={() => frame.mutate(equipped ? "" : o.productId)}
                  >
                    {equipped ? "卸下头像框" : "佩戴头像框"}
                  </button>
                )}
              </div>
            </div>
          </article>
        );
      })}
      {!orders.length && (
        <Empty
          title={kind === "全部" ? "还没有订单" : "暂无此类订单"}
          hint="预约进度、物流信息和兑换码会显示在这里。"
        />
      )}
    </>
  );
}

const kinds: Record<string, string> = {
  settlement: "参赛奖励",
  correction: "赛果更正",
  manual: "人工调整",
  demo: "演示余额",
  shop_redeem: "商品兑换",
  shop_refund: "订单退款",
  shop_reserve: "预约冻结",
  shop_release: "预约解冻",
};

function EntryAmount({ entry }: { entry: EPEntry }) {
  const delta = entry.kind === "shop_redeem" ? entry.availableDelta + entry.frozenDelta : entry.availableDelta;
  return (
    <b data-plus={delta > 0}>
      {delta > 0 ? "+" : ""}
      {ep(delta)} EP
    </b>
  );
}

function EPGuide() {
  return (
    <section className="shop-guide" id="rules">
      <h2>如何获得 EP？</h2>
      <p>参加标有 EP 奖励的赛事，管理员核实赛果后发放。EP 永久有效，仅限本人兑换，与 ELO 和赛事积分分开计算。</p>
      <div className="guide-rule">
        <strong>（{entryEP} EP 参赛奖励 ＋ 排名奖励）× 赛事倍率 × 个人出场比例</strong>
        <p>
          常规赛、金属杯默认 1 倍，赛点制训练赛默认 1.5
          倍。特殊赛事以公布规则为准。按实际出场局数占比计算，最后四舍五入。
        </p>
      </div>
      <div className="guide-ranks">
        {rankBands.map(({ rank, bonus }) => (
          <div key={rank}>
            <small>第 {rank} 名</small>
            <strong>+{bonus} EP</strong>
          </div>
        ))}
      </div>
      <p>例如赛点制训练赛共 8 局，冠军队员上场 6 局，可获得 (40 + 80) × 1.5 × 6/8 = 135 EP。</p>
      <Link className="detail-link" to="/tournaments">
        查看近期赛事 <ArrowRight size={16} />
      </Link>
    </section>
  );
}

export function Wallet({ s }: { s: Storefront }) {
  const [offset, setOffset] = useState(0);
  const history = useWallet(offset);
  const w = history.data;
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#rules") document.getElementById("rules")?.scrollIntoView();
  }, [hash, !!w]);
  return (
    <>
      {w ? (
        <section className="ep-sheet">
          <div className="ep-data">
            <h2>可用余额</h2>
            <strong>
              <EPNumber value={w.available} /> <span>EP</span>
            </strong>
            <div>
              {[
                ["预约冻结", w.frozen],
                ["累计净获得", w.earned],
                ["累计净消费", w.spent],
              ].map(([label, v]) => (
                <div key={label}>
                  <span>{label}</span>
                  <strong>{ep(+v)} EP</strong>
                </div>
              ))}
            </div>
          </div>
          <div className="ep-coin">
            <EPCoin3D size={220} />
          </div>
        </section>
      ) : s.user ? (
        history.error ? (
          <Empty title={history.error.message} retry={() => void history.refetch()} />
        ) : (
          <p className="store-loading" role="status">
            正在加载余额…
          </p>
        )
      ) : (
        <Empty title="我的 EP" hint="登录查看可用余额、预约冻结与每笔收支。">
          <button className="store-btn blue" onClick={s.login}>
            登录查看
          </button>
        </Empty>
      )}
      {w && (
        <>
          <div className="store-row">
            <h2 className="store-title">
              收支明细 <small>{w.total}</small>
            </h2>
            <a className="detail-link" href="#rules">
              EP 获取规则 <ChevronDown size={16} />
            </a>
          </div>
          {history.isPending && <p role="status">加载明细…</p>}
          {history.error && <Empty title={history.error.message} retry={() => void history.refetch()} />}
          {history.data?.items.map((e) => (
            <details className="ep-entry" key={e.id}>
              <summary>
                <strong>{kinds[e.kind] || "EP 变更"}</strong>
                <span>{e.reason}</span>
                <time>{dateOf(e.createdAt, true)}</time>
                <EntryAmount entry={e} />
                <ChevronDown size={16} />
              </summary>
              <div>
                可用 {ep(e.availableBefore)} → {ep(e.availableAfter)} EP　冻结 {ep(e.frozenBefore)} →{" "}
                {ep(e.frozenAfter)} EP
                {e.kind === "shop_redeem" && e.frozenDelta < 0 && <p>从预约冻结中扣除，可用余额保持不变。</p>}
                <p>流水号 {e.id}</p>
                {e.kind.startsWith("shop_") && (
                  <Link className="detail-link" to="/store/orders" state={{ order: e.reference }}>
                    关联订单 <ArrowUpRight size={14} />
                  </Link>
                )}
                {["settlement", "correction"].includes(e.kind) && (
                  <Link className="detail-link" to={"/tournaments/" + e.reference}>
                    关联赛事 <ArrowUpRight size={14} />
                  </Link>
                )}
              </div>
            </details>
          ))}
          {!w.total && <p>待赛事结算后，可在此查看 EP 奖励。</p>}
          {w.total > 20 && (
            <div className="shop-actions my-4">
              <button className="store-btn line" onClick={() => setOffset(offset - 20)} disabled={!offset}>
                上一页
              </button>
              <button
                className="store-btn line"
                onClick={() => setOffset(offset + 20)}
                disabled={offset + 20 >= w.total}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
      <EPGuide />
    </>
  );
}
