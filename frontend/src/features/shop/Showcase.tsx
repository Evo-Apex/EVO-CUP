import { useEffect, useRef, useState } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { ArrowUpRight, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import {
  AnimatePresence,
  motion,
  useInView,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";
import { TiltCard } from "@/components/fx/TiltCard";
import { BrandMark, Price, ProductImage, stockText, WishButton } from "./elements";
import { shortName, type Storefront } from "./data";
import type { ShopBrand, ShopCampaign, ShopProduct } from "./types";
import { brandBeacon } from "./beacon";

const slideNumber = (i: number) => String(i + 1).padStart(2, "0");
type Slide = { id: string; product?: ShopProduct; brand: ShopBrand; banner?: ShopCampaign };
const draw = [0.15, 0.75, 0.22, 1] as const;

function slidesFor(s: Storefront): Slide[] {
  if (s.campaigns.length)
    return s.campaigns.flatMap((banner) => {
      const brand = s.brands.find((b) => b.id === banner.brandId);
      const product = s.products.find((p) => p.id === banner.productId);
      if (!brand || (banner.productId && !product)) return [];
      return [{ id: banner.id, brand, product, banner }];
    });
  return s.products
    .filter((p) => p.featured)
    .flatMap((product) => {
      const brand = s.brands.find((b) => b.id === product.brandId);
      return brand ? [{ id: product.id, brand, product }] : [];
    });
}

function StoryAction({ banner, target }: { banner?: ShopCampaign; target: LinkProps }) {
  // 波 P113：附加按钮（如「专属下载」）——后台开启后与主按钮并排；
  // 链接留空跳关联商品/品牌，填了跳外部。
  const cta = banner?.ctaEnabled && banner.ctaText ? banner.ctaText : "";
  const ctaHref = banner && cta ? (banner.ctaUrl || null) : null;
  if (banner?.linkUrl || ctaHref)
    return (
      <>
        {banner?.linkUrl ? (
          <a className="store-btn white" href={banner.linkUrl} target="_blank" rel="noopener noreferrer">
            前往官网 <ArrowUpRight size={19} />
          </a>
        ) : null}
        {cta ? (
          ctaHref ? (
            <a className="store-btn white" href={ctaHref} target="_blank" rel="noopener noreferrer">
              {cta} <ArrowUpRight size={19} />
            </a>
          ) : (
            <Link className="store-btn white" {...target}>
              {cta} <ArrowUpRight size={19} />
            </Link>
          )
        ) : null}
      </>
    );
  return (
    <Link className="store-btn white" {...target}>
      {banner && !banner.productId ? "了解品牌" : "查看详情"} <ArrowUpRight size={19} />
    </Link>
  );
}

export function Showcase({
  s,
  selected,
  setSelected,
}: {
  s: Storefront;
  selected?: string;
  setSelected: (v: string) => void;
}) {
  const root = useRef<HTMLElement>(null);
  const onScreen = useInView(root);

  const slides = slidesFor(s);

  const [direction, setDirection] = useState(1);
  // 波 P108：轮播默认自动播放（原来初始 false 要点播放键才动）；
  // 进度条 stage-meter 删除，hover 暂停沿用 pointerEnter/Leave。
  const [playing, setPlaying] = useState(true);
  const [hover, setHover] = useState(false);
  const reduce = useReducedMotion();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const x = useMotionValue(0),
    y = useMotionValue(0);
  const horizontal = useSpring(x, { stiffness: 95, damping: 21 }),
    vertical = useSpring(y, { stiffness: 95, damping: 21 });
  const backdropX = useTransform(horizontal, (n) => n * -0.56),
    backdropY = useTransform(vertical, (n) => n * -0.56);
  const index = Math.max(
    0,
    slides.findIndex((i) => i.id === selected),
  );
  const slide = slides[index];
  const count = slides.length;
  const play = playing && onScreen && !hover && !reduce && count > 1;
  function next(delta: number) {
    if (count < 2) return;
    const id = slides[(index + delta + count) % count].id;
    setDirection(Math.sign(delta));
    setSelected(id);
  }
  useEffect(() => {
    if (!play) return;
    const timeout = window.setInterval(() => {
      if (!document.hidden) next(1);
    }, 7600);
    return () => window.clearInterval(timeout);
  }, [play, index, count, slides[(index + 1) % count]?.id]);

  // 波 P109：品牌 slide（无商品的宣传位）每次亮相计一次曝光点击。
  const slideBrand = slide && !slide.product ? slide.brand.id : undefined;
  useEffect(() => {
    if (slideBrand) brandBeacon(slideBrand, "click");
  }, [slideBrand]);

  if (!slide) return null;
  const { brand, product, banner } = slide;
  const title = banner?.title || product?.name || brand.name;
  const subtitle = banner?.subtitle || product?.subtitle;
  const art = banner?.imageUrl || (!product ? brand.coverUrl : undefined);
  const logoUrl = "/store/brands/" + brand.id;
  const target = {
    to: product ? "/store/products/" + product.id : logoUrl,
    state: { origin: "showcase", featured: slide.id },
  };
  const units = Array.from(title).reduce((n, c) => n + (/[^\x00-\x7F]/.test(c) ? 1.8 : 1), 0);
  return (
    <section
      ref={root}
      className="shop-hero"
      data-id={!art ? product?.id : undefined}
      data-active={onScreen}
      data-layout={product ? "product" : "brand"}
      aria-label="本期推荐"
      aria-roledescription="轮播图"
      onPointerMove={(e) => {
        if (reduce || e.pointerType !== "mouse" || e.currentTarget.offsetWidth < 720) return;
        const b = e.currentTarget.getBoundingClientRect();
        x.set(((e.clientX - b.left) / b.width - 0.5) * 26);
        y.set(((e.clientY - b.top) / b.height - 0.5) * 16);
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setHover(true);
      }}
      onPointerLeave={() => {
        x.set(0);
        y.set(0);
        setHover(false);
      }}
      onTouchStart={(e) => {
        const t = e.touches[0];
        touch.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchCancel={() => (touch.current = null)}
      onTouchEnd={(e) => {
        const from = touch.current;
        touch.current = null;
        if (!from || !count) return;
        const { clientX, clientY } = e.changedTouches[0];
        const travel = from.x - clientX;
        if (Math.abs(travel) > 64 && Math.abs(travel) > Math.abs(clientY - from.y) * 1.5) next(Math.sign(travel));
      }}
    >
      <motion.div aria-hidden className="shop-stage" style={{ x: backdropX, y: backdropY }}>
        {art && <img key={art} src={art} alt="" className="stage-background" referrerPolicy="no-referrer" />}
        <span className="stage-halo" />
      </motion.div>
      <div className="stage-copy" aria-live={play ? "off" : "polite"}>
        <motion.div
          key={slide.id}
          className="stage-caption"
          initial={reduce ? false : { opacity: 0, x: direction * 22 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.48, ease: draw }}
        >
          <Link className="stage-brand" to={logoUrl}>
            <BrandMark brand={brand} />
            <span />
            {product?.displayTier === "limited" ? "限定企划" : product ? "本期推荐" : "品牌合作"}
          </Link>
          <h2 className={units > 9 ? "long-name" : units > 6 ? "mid-name" : ""}>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
          {product && (
            <motion.div
              className="stage-price"
              initial={reduce ? false : { y: 8, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ duration: 0.35, ease: draw, delay: 0.12 }}
            >
              <Price value={product.price} size={29} />
              <span>{stockText(product)}</span>
            </motion.div>
          )}
        </motion.div>
        <div className="shop-actions">
          <StoryAction target={target} banner={banner} />
          {product && <WishButton s={s} item={product} hero />}
        </div>
      </div>
      {product && (
        <Link
          className="stage-visual"
          aria-label={"查看 " + shortName(product)}
          {...target}
          tabIndex={banner?.linkUrl ? 0 : -1}
        >
          <AnimatePresence initial={false} custom={direction}>
            <motion.div
              key={slide.id}
              className="stage-object"
              custom={direction}
              variants={{
                from: (dir: number) => ({ opacity: 0, x: dir * 68, rotate: 7 }),
                center: { opacity: 1, x: 0, rotate: 0 },
                to: (dir: number) => ({ opacity: 0, x: dir * -75, rotate: -5 }),
              }}
              initial="from"
              animate="center"
              exit="to"
              transition={{ duration: reduce ? 0 : 0.62, ease: draw }}
            >
              <motion.div className="stage-drift" style={{ x: horizontal, y: vertical }}>
                <TiltCard max={5} className="stage-tilt">
                  <ProductImage src={product.imageUrl} eager layoutId={"showcase-" + product.id} />
                </TiltCard>
              </motion.div>
            </motion.div>
          </AnimatePresence>
        </Link>
      )}
      {count > 1 && (
        <div className="stage-controls">
          {!reduce && (
            <button
              className="slide-play"
              aria-label={playing ? "暂停轮播" : "自动轮播"}
              aria-pressed={playing}
              onClick={() => {
                setHover(false);
                setPlaying(!playing);
              }}
            >
              {playing ? <Pause size={14} /> : <Play size={14} />}
            </button>
          )}
          <div className="stage-index">
            <strong>{slideNumber(index)}</strong>
            <span>/</span>
            {slideNumber(count - 1)}
          </div>
          <button aria-label="上一件推荐商品" onClick={() => next(-1)}>
            <ChevronLeft size={20} />
          </button>
          <button aria-label="下一件推荐商品" onClick={() => next(1)}>
            <ChevronRight size={20} />
          </button>
        </div>
      )}
    </section>
  );
}
