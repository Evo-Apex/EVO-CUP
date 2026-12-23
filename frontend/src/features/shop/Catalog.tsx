import { useLayoutEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowUpRight, ChevronDown, SlidersHorizontal, X } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { TiltCard } from "@/components/fx/TiltCard";
import { BrandMark, Empty, Price, ProductImage, ProductProgress, stockText, WishButton } from "./elements";
import { dateOf, shortName, type Storefront } from "./data";
import type { ShopBrand, ShopProduct } from "./types";

const details = (p: ShopProduct) => "/store/products/" + p.id;

export function Cards({
  s,
  items,
  wishlist = false,
  pair = false,
}: {
  s: Storefront;
  items: ShopProduct[];
  wishlist?: boolean;
  pair?: boolean;
}) {
  const reduce = useReducedMotion();
  return (
    <div className={pair ? "store-grid store-pair" : "store-grid"}>
      {items.map((item) => {
        const brand = s.brands.find((b) => b.id === item.brandId);
        return (
          <motion.article
            key={item.id}
            layout={reduce ? false : "position"}
            transition={{ duration: 0.24 }}
            className="store-item"
          >
            <Link
              to={details(item)}
              state={{ origin: "grid", wishlist }}
              className="store-item-link"
              aria-label={"查看 " + shortName(item)}
            >
              <div
                className="store-surface"
                data-product={item.id}
                data-kind={item.kind}
                data-tier={item.displayTier}
                onPointerMove={(event) => {
                  if (reduce || event.pointerType !== "mouse") return;
                  const { left, top } = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.style.setProperty("--x", event.clientX - left + "px");
                  event.currentTarget.style.setProperty("--y", event.clientY - top + "px");
                }}
              >
                <span className="stock-flag" data-available={item.stock > 0}>
                  {stockText(item)}
                </span>
                <TiltCard className="store-tilt" max={4}>
                  <ProductImage src={item.imageUrl} layoutId={"grid-" + item.id} />
                </TiltCard>
              </div>
              <div className="store-meta">
                <span className="store-make">{brand?.name}</span>
                <h3>
                  {item.name} <span>{item.subtitle}</span>
                </h3>
                <div className="store-row">
                  <Price value={item.price} />
                  <ArrowUpRight className="item-arrow" size={19} />
                </div>
                {wishlist && s.wallet.data && (
                  <ProductProgress item={item} balance={s.wallet.data.available} wished />
                )}
              </div>
            </Link>
            <WishButton s={s} item={item} />
          </motion.article>
        );
      })}
    </div>
  );
}

const ranges = [
  ["全部价格", 0, Infinity],
  ["500 EP 以下", 0, 499],
  ["500 – 1,999 EP", 500, 1999],
  ["2,000 – 3,599 EP", 2000, 3599],
  ["3,600 EP 及以上", 3600, Infinity],
] as const;
const sorts = ["推荐排序", "最新上架", "价格从低到高", "价格从高到低", "兑换热度"];
export function CatalogView({ s, brand }: { s: Storefront; brand?: ShopBrand }) {
  const [urlParams, setURLParams] = useSearchParams();
  const [params, setParams] = useState(urlParams);
  // 立即更新受控表单，地址栏跳转可能在下一帧才生效。浏览器前进、后退时从 URL 恢复。
  useLayoutEffect(() => setParams(urlParams), [urlParams]);
  const apply = (values: URLSearchParams) => {
    setParams(values);
    setURLParams(values, { replace: true, preventScrollReset: true });
  };
  const [open, setOpen] = useState(false);
  const change = (key: string, value: string | boolean | number) => {
    const updated = new URLSearchParams(params);
    if (value) updated.set(key, value === true ? "1" : String(value));
    else updated.delete(key);
    apply(updated);
  };
  const index = (name: string, length: number) => {
    const n = Number(params.get(name));
    return Number.isInteger(n) && n >= 0 && n < length ? n : 0;
  };
  const affordable = !!s.user && params.get("affordable") === "1";
  const available = params.get("available") === "1";
  const price = index("price", ranges.length),
    sort = index("sort", sorts.length);
  const maker = brand ? "" : s.brands.find((b) => b.id === params.get("brand"))?.id || "";
  const categories = Array.from(new Set(s.products.map((p) => p.category)));
  const kind = params.get("kind") || "";
  const current = !brand && categories.includes(kind) ? kind : "";
  const wallet = s.wallet.data;
  const filterCount = [!!price, !!maker, affordable, available].filter(Boolean).length;
  const clear = () => apply(new URLSearchParams());
  const view = s.products.filter(
    (p) =>
      (!brand || p.brandId === brand.id) &&
      (!maker || p.brandId === maker) &&
      (!current || p.category === current) &&
      (!available || p.stock > 0) &&
      (!affordable || (wallet && wallet.available >= p.price)) &&
      p.price >= ranges[price][1] &&
      p.price <= ranges[price][2],
  );
  if (sort === 1) view.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  if (sort === 2) view.sort((a, b) => a.price - b.price);
  if (sort === 3) view.sort((a, b) => b.price - a.price);
  if (sort === 4) view.sort((a, b) => b.redeemed - a.redeemed);
  return (
    <>
      <div className="store-toolbar" id="catalog">
        {brand ? (
          <h2>品牌商品</h2>
        ) : (
          <nav className="store-categories" aria-label="商品分类">
            {["", ...categories].map((c) => (
              <button type="button" key={c} aria-pressed={current === c} onClick={() => change("kind", c)}>
                {c || "全部商品"}
              </button>
            ))}
          </nav>
        )}
        <div className="store-filters">
          <button className="catalog-filter" aria-expanded={open} onClick={() => setOpen(!open)}>
            <SlidersHorizontal size={16} />
            <span>筛选{filterCount > 0 ? " (" + filterCount + ")" : ""}</span>
          </button>
          <label className="catalog-sort">
            <select aria-label="商品排序" value={sort} onChange={(e) => change("sort", +e.target.value)}>
              {sorts.map((v, i) => (
                <option key={v} value={i}>
                  {v}
                </option>
              ))}
            </select>
            <ChevronDown size={15} />
          </label>
        </div>
      </div>
      {open && (
        <div className="store-filterbar">
          {!brand && (
            <label>
              品牌
              <select value={maker} onChange={(e) => change("brand", e.target.value)}>
                <option value="">全部品牌</option>
                {s.brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            价格
            <select value={price} onChange={(e) => change("price", +e.target.value)}>
              {ranges.map(([name], i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={available} onChange={(e) => change("available", e.target.checked)} />
            仅看现货
          </label>
          {wallet && (
            <label>
              <input
                type="checkbox"
                checked={affordable}
                onChange={(e) => change("affordable", e.target.checked)}
              />
              EP 足够
            </label>
          )}
          <button onClick={clear}>清空筛选</button>
          <button className="filter-close" aria-label="收起筛选" onClick={() => setOpen(false)}>
            <X size={18} />
          </button>
        </div>
      )}
      {view.length ? (
        <Cards s={s} items={view} pair={!!brand && s.products.filter((p) => p.brandId === brand.id).length <= 2} />
      ) : (
        <Empty title="暂无符合条件的商品">
          <button className="store-btn line" onClick={clear}>
            查看全部商品
          </button>
        </Empty>
      )}
    </>
  );
}

export function Partners({ s }: { s: Storefront }) {
  if (!s.brands.length) return null;
  return (
    <section className="store-partners">
      <h2>{s.brands.length > 1 ? "合作品牌" : "品牌专区"}</h2>
      <div className="partners-row">
        {s.brands.map((b) => (
          <Link key={b.id} to={"/store/brands/" + b.id}>
            <BrandMark brand={b} />
            <ArrowUpRight size={16} />
          </Link>
        ))}
      </div>
    </section>
  );
}

export function BrandPage({ s, brand }: { s: Storefront; brand: ShopBrand }) {
  return (
    <>
      <section className="brand-panel">
        {brand.coverUrl && <img className="brand-cover" alt="" src={brand.coverUrl} referrerPolicy="no-referrer" />}
        <h2>
          <BrandMark brand={brand} />
        </h2>
        <p>{brand.description}</p>
        {(brand.website || brand.storeUrl) && (
          <div className="shop-actions">
            {brand.website && (
              <a className="store-btn white" target="_blank" rel="noopener noreferrer" href={brand.website}>
                访问官网 <ArrowUpRight size={17} />
              </a>
            )}
            {brand.storeUrl && (
              <a className="store-btn line" target="_blank" rel="noopener noreferrer" href={brand.storeUrl}>
                官方旗舰店 <ArrowUpRight size={17} />
              </a>
            )}
          </div>
        )}
      </section>
      {s.products.some((p) => p.brandId === brand.id) && <CatalogView s={s} brand={brand} />}
      {!!brand.events?.length && (
        <section className="brand-events">
          <h2 className="store-title">品牌赞助赛事</h2>
          {brand.events.map((event) => (
            <Link key={event.id} to={"/tournaments/" + encodeURIComponent(event.slug || event.id)}>
              <time dateTime={event.startsAt}>{dateOf(event.startsAt, true)}</time>
              <strong>{event.title}</strong>
              <ArrowUpRight size={18} />
            </Link>
          ))}
        </section>
      )}
    </>
  );
}
