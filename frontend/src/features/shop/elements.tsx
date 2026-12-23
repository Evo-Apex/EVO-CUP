import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Check, Heart, Package, RefreshCcw } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { Link } from "react-router-dom";
import { useAuthStore } from "@/store/auth";
import { EPCoin } from "./coin";
import { canQueue, dateOf, ep, shortName, type Storefront } from "./data";
import type { ShopBrand, ShopProduct } from "./types";

export const shortTier = { standard: "", premium: "精选", flagship: "旗舰", limited: "限定" };

export function Price({ value, size = 23 }: { value: number; size?: number }) {
  return (
    <span className="store-price">
      <EPCoin size={size} />
      {ep(value)}
      <span>EP</span>
    </span>
  );
}

export function WishButton({
  item,
  s,
  hero = false,
  full = false,
}: {
  item: ShopProduct;
  s: Storefront;
  hero?: boolean;
  full?: boolean;
}) {
  const active = s.wishes.includes(item.id);
  const action = active ? "移出心愿单" : "加入心愿单";
  return (
    <button
      type="button"
      disabled={s.wishing}
      title={action}
      aria-label={shortName(item) + " · " + action}
      aria-pressed={active}
      className={"store-wish" + (hero ? " hero-wish" : "") + (full ? " full-wish" : "")}
      onClick={() => s.toggle(item.id)}
    >
      <motion.span
        key={String(active)}
        initial={active ? { scale: 0.7 } : false}
        animate={{ scale: 1 }}
        transition={{ type: "spring", stiffness: 400, damping: 14 }}
      >
        <Heart fill={active ? "currentColor" : "none"} size={20} strokeWidth={1.8} />
      </motion.span>
      {full && (active ? "已收藏" : "加入心愿单")}
    </button>
  );
}

export function BrandMark({ brand }: { brand: ShopBrand }) {
  const [failed, setFailed] = useState(false);
  if (brand.logoUrl && !failed)
    return (
      <img
        className="store-partner-img"
        src={brand.logoUrl}
        referrerPolicy="no-referrer"
        alt={brand.name}
        onError={() => setFailed(true)}
      />
    );
  const shapes: Record<string, ReactNode> = {
    vora: <path d="M0 4h9l8 15 8-15h8L19.5 29h-6L0 4ZM12 4h10l-5 9Z" />,
    axis: <path fillRule="evenodd" d="M16 1 33 30H24L16 15 8 30H0ZM16 20l5 10H11Z" />,
    flux: <path d="M10 4H34L29 11H5L10 4ZM6 14H27L22 21H1L6 14ZM5 24H20L15 31H0Z" />,
    "evo-cup": <path d="M2 2H31L27 9H10V13H25L21 20H10V24H20L16 31H2Z" />,
  };
  return (
    <span className="store-partner" data-name={brand.id}>
      {shapes[brand.id] && (
        <svg viewBox="0 0 34 34" width="26" height="26" fill="currentColor" aria-hidden>
          {shapes[brand.id]}
        </svg>
      )}
      {brand.name}
    </span>
  );
}

export function ProductImage({
  src,
  alt = "",
  eager = false,
  layoutId,
}: {
  src: string;
  alt?: string;
  eager?: boolean;
  layoutId?: string;
}) {
  const [broken, setBroken] = useState("");
  const reduce = useReducedMotion();
  if (!src || broken === src) return <Package className="store-fallback" size={65} aria-label="暂无商品图" />;
  return (
    <motion.img
      layoutId={!reduce ? layoutId : undefined}
      transition={{ duration: 0.45, ease: [0.16, 0.86, 0.26, 1] }}
      className="store-product"
      referrerPolicy="no-referrer"
      alt={alt}
      src={src}
      draggable={false}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : "auto"}
      onError={() => setBroken(src)}
    />
  );
}

export function stockText(p: ShopProduct) {
  if (p.stock > 0)
    return p.kind === "code"
      ? "即时发码"
      : p.kind === "cosmetic"
        ? "即时发放"
        : p.stock <= 5
          ? "仅剩 " + p.stock + " 件"
          : "有现货";
  if (canQueue(p)) return "可预约";
  if (p.planned && p.nextReleaseAt)
    return p.reservable ? "预约已满" : dateOf(p.nextReleaseAt).split(" ")[0] + " 补货";
  return "暂时缺货";
}

export function Empty({
  title,
  hint,
  retry,
  children,
}: {
  title: string;
  hint?: string;
  retry?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="store-empty" role="status">
      <h2>{title}</h2>
      {hint && <p>{hint}</p>}
      {children ??
        (retry ? (
          <button className="store-btn line" onClick={retry}>
            <RefreshCcw size={16} />
            重新加载
          </button>
        ) : (
          <Link to="/store" className="store-btn line">
            逛逛商城 <ArrowRight size={16} />
          </Link>
        ))}
    </div>
  );
}

export function ProductProgress({
  item,
  balance,
  wished = false,
}: {
  item: ShopProduct;
  balance: number;
  wished?: boolean;
}) {
  const reduced = useReducedMotion();
  const userId = useAuthStore((s) => s.user?.id);
  const left = Math.max(0, item.price - balance);
  const ratio = Math.min(1, balance / item.price);
  const [reached, setReached] = useState(false);
  const seen = useRef(false);
  useEffect(() => {
    if (!userId || !wished || left > 0 || seen.current) return;
    seen.current = true;
    try {
      const key = "evo.ep.goal." + userId + "." + item.id;
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      /* 拒绝使用本地存储时仍可查看本次达标。 */
    }
    setReached(true);
    const t = window.setTimeout(() => setReached(false), 2300);
    return () => window.clearTimeout(t);
  }, [item.id, wished, userId, left]);
  return (
    <div className="store-progress" data-achieved={reached && !reduced}>
      <div>
        <span>可用 {ep(balance)} EP</span>
        <strong>
          {left ? (
            "还差 " + ep(left) + " EP"
          ) : (
            <>
              <Check size={15} />
              已攒够 EP
            </>
          )}
        </strong>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={item.name + " 兑换进度"}
        aria-valuenow={Math.floor(ratio * 100)}
        aria-valuetext={Math.floor(ratio * 100) + "%，还差 " + left + " EP"}
      >
        <motion.div
          initial={reduced ? false : { scaleX: 0 }}
          animate={{ scaleX: ratio }}
          transition={{ duration: 0.68, ease: "easeOut" }}
        />
      </div>
      {wished && (
        <small aria-live="polite">
          {reached
            ? "已达到兑换所需积分"
            : ep(Math.min(item.price, balance)) +
              " / " +
              ep(item.price) +
              " EP · " +
              Math.floor(ratio * 1000) / 10 +
              "%"}
        </small>
      )}
    </div>
  );
}
