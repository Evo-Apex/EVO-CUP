import { useEffect, useState } from "react";
import { ArrowRight, ArrowUpRight, Bell, Clock3, PackageCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { Gallery } from "./Gallery";
import { AdSlot } from "./AdSlot";
import { awaiting, canQueue, dateOf, ep, missed, useDeadline, type Storefront } from "./data";
import { BrandMark, Price, ProductProgress, stockText, WishButton } from "./elements";
import type { ExchangeTarget } from "./Exchange";
import type { ShopProduct } from "./types";

function Countdown({ time, refresh }: { time: string; refresh: () => unknown }) {
  const [now, tick] = useState(Date.now);
  const remain = Math.max(0, Math.ceil((Date.parse(time) - now) / 1000));
  useEffect(() => {
    const end = Date.parse(time);
    let timer: number;
    const update = () => {
      const current = Date.now();
      tick(current);
      if (current >= end) {
        void refresh();
        return;
      }
      timer = window.setTimeout(update, Math.min(1000, end - current));
    };
    update();
    return () => window.clearTimeout(timer);
  }, [time, refresh]);
  const digits = [Math.floor(remain / 3600) % 24, Math.floor(remain / 60) % 60, remain % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  return (
    <div className="stock-timer">
      <div>
        <Clock3 size={15} />
        {dateOf(time)} 补货
      </div>
      {remain > 0 ? (
        <strong role="timer" aria-label={Math.floor(remain / 86400) + " 天 " + digits}>
          {Math.floor(remain / 86400)} 天{" "}
          <span aria-hidden="true">
            {digits.split("").map((d, i) => (
              <span key={i + d} className={d === ":" ? undefined : "stock-digit"}>
                {d}
              </span>
            ))}
          </span>
        </strong>
      ) : (
        <strong>正在核对库存</strong>
      )}
    </div>
  );
}

export function Details({ s, item, act }: { s: Storefront; item: ShopProduct; act: (t: ExchangeTarget) => void }) {
  const brand = s.brands.find((b) => b.id === item.brandId);
  const available = s.wallet.data?.available;
  const reservation = s.orders.find((o) => o.productId === item.id && awaiting(o));
  const prior = s.orders.find((o) => o.productId === item.id && o.paidAt && o.status !== "cancelled");
  const until = prior?.paidAt ? Date.parse(prior.paidAt) + item.limitDays * 86400000 : 0;
  useDeadline(until && until > Date.now() ? new Date(until).toISOString() : null);
  const owned = !!prior && item.kind === "cosmetic";
  const locked = owned || until > Date.now();
  const reserve = canQueue(item);
  const missing = !item.stock && !reserve;
  const poor = available !== undefined && available < item.price;
  const needLogin = !s.user;
  const action = reserve ? "reserve" : "redeem";
  const pending = !!s.user && (!s.me.data || !s.wallet.data);
  const caption = locked
    ? owned
      ? "已拥有"
      : "限兑期内"
    : missing
      ? stockText(item)
      : needLogin
        ? "登录后" + (reserve ? "预约" : "兑换")
        : pending
          ? "正在核对余额"
          : poor
            ? "EP 不足"
            : reserve
              ? "加入预约"
              : "立即兑换";
  return (
    <section className="store-detail">
      <Gallery item={item} />
      <div className="detail-copy">
        {brand && (
          <Link to={"/store/brands/" + brand.id} className="detail-brand">
            <BrandMark brand={brand} />
            <ArrowUpRight size={16} />
          </Link>
        )}
        <h2>{item.name}</h2>
        <h3>{item.subtitle}</h3>
        <div className="detail-offer">
          <Price value={item.price} size={29} />
          <span>{item.stock ? "剩余 " + item.stock + " 件" : stockText(item)}</span>
        </div>
        {available !== undefined && (
          <ProductProgress item={item} balance={available} wished={s.wishes.includes(item.id)} />
        )}
        {item.nextReleaseAt && item.planned > 0 && <Countdown time={item.nextReleaseAt} refresh={s.refresh} />}
        {item.nextReleaseAt && item.planned > 0 && !reservation && (
          <p>
            本批计划补货 {Math.min(item.batchSize, item.planned)} 件。
            {item.reservable && (
              <>
                已有 {item.queueSize} 人排队。{reserve && "预约时冻结对应 EP。"}
              </>
            )}
          </p>
        )}
        {locked && !owned && <p>下次可兑换时间为 {dateOf(new Date(until).toISOString(), true)}。</p>}
        <div className="shop-actions">
          {reservation ? (
            <Link className="store-btn blue" to="/store/reservations">
              {missed(reservation) ? "查看解冻进度" : reservation.status === "ready" ? "确认预约" : "查看排队进度"}{" "}
              <ArrowRight size={18} />
            </Link>
          ) : (
            <button
              className="store-btn blue"
              disabled={pending || locked || missing || poor}
              onClick={() => (needLogin ? s.login() : act({ action, item }))}
            >
              {caption}
              <ArrowRight size={18} />
            </button>
          )}
          <WishButton item={item} s={s} full />
        </div>
        {poor && !missing && !reservation && (
          <Link to="/tournaments" className="detail-link">
            还差 {ep(item.price - available!)} EP，查看近期赛事 <ArrowRight size={17} />
          </Link>
        )}
        {missing && !reservation && (
          <p className="inline-flex items-center gap-2">
            <Bell size={16} />
            {s.wishes.includes(item.id) ? "已收藏，补货后将收到站内通知" : "加入心愿单，补货后可收到站内通知"}
          </p>
        )}
        <div className="store-specs">
          <p>
            <PackageCheck size={17} />
            {
              {
                platform: "平台发货",
                sponsor: (brand?.name || "赞助商") + " 发货",
                auto: item.kind === "code" ? "自动发码" : "自动发放",
              }[item.fulfillment]
            }
            {!!item.limitDays && <span>每 {item.limitDays} 天限兑 1 件</span>}
          </p>
          {item.deliveryNote && <p>{item.deliveryNote}</p>}
          <h3>商品详情</h3>
          <p>{item.description || item.subtitle}</p>
          <div className="shop-actions">
            {(item.buyUrl || brand?.storeUrl) && (
              <a
                href={item.buyUrl || brand?.storeUrl}
                target="_blank"
                className="detail-link"
                rel="noopener noreferrer"
              >
                {item.buyUrl ? "查看官方购买渠道" : "品牌旗舰店"} <ArrowUpRight size={16} />
              </a>
            )}
            {brand?.website && (
              <a className="detail-link" target="_blank" rel="noreferrer" href={brand.website}>
                前往品牌官网 <ArrowUpRight size={16} />
              </a>
            )}
          </div>
        </div>
        {/* 波 P111：商品详情侧栏小广告——规格区之后。 */}
        <AdSlot position="product_detail" compact />
      </div>
      {item.detailUrl && (
        <img
          className="product-detail-image"
          src={item.detailUrl}
          referrerPolicy="no-referrer"
          alt={item.name + " 产品介绍"}
          loading="lazy"
        />
      )}
    </section>
  );
}
