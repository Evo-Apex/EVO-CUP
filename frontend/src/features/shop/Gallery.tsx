import { useState } from "react";
import { useLocation } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronLeft, ChevronRight, Expand } from "lucide-react";
import { TiltCard } from "@/components/fx/TiltCard";
import { ProductImage, shortTier } from "./elements";
import { Modal } from "./Modal";
import type { ShopProduct } from "./types";

export function Gallery({ item }: { item: ShopProduct }) {
  const [current, setCurrent] = useState(0);
  const [expanded, expand] = useState(false);
  const reduced = useReducedMotion();
  const origin = useLocation().state?.origin;
  const images = Array.from(new Set([item.imageUrl, ...(item.gallery ?? [])].filter(Boolean)));
  const position = current < images.length ? current : 0;
  const photo = images[position];
  const alt = item.name + (images.length > 1 ? " · 第 " + (position + 1) + " 张" : "");
  const next = (n: number) => setCurrent((position + n + images.length) % images.length);
  const tier = shortTier[item.displayTier];
  const thumbs = images.length > 1 && (
    <div className="gallery-thumbs" aria-label="切换商品图片">
      {images.map((src, i) => (
        <button
          type="button"
          key={src}
          aria-pressed={position === i}
          aria-label={"查看第 " + (i + 1) + " 张商品图"}
          onClick={() => setCurrent(i)}
        >
          <ProductImage src={src} />
        </button>
      ))}
    </div>
  );
  return (
    <div className="store-gallery">
      <div
        className="store-detail-art"
        data-product={item.id}
        data-tier={item.displayTier}
        data-extra={position > 0}
      >
        {!!tier && <span className="gallery-tier">{tier}</span>}
        <AnimatePresence initial={false}>
          <motion.div
            key={photo}
            className="gallery-slide"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.28 }}
          >
            <TiltCard max={position ? 0 : 5} className="store-tilt">
              <ProductImage
                src={photo}
                alt={alt}
                layoutId={!position ? (origin === "showcase" ? "showcase-" : "grid-") + item.id : undefined}
                eager
              />
            </TiltCard>
          </motion.div>
        </AnimatePresence>
        {photo && (
          <button type="button" className="gallery-open" aria-label="放大商品图" onClick={() => expand(true)}>
            <Expand size={20} />
          </button>
        )}
      </div>
      {thumbs}
      {expanded && (
        <Modal title={item.name} close={() => expand(false)} className="gallery-modal">
          <div
            className="gallery-viewer"
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") next(-1);
              if (e.key === "ArrowRight") next(1);
            }}
          >
            <div className="gallery-large">
              <ProductImage key={photo} src={photo} alt={alt} eager />
              {images.length > 1 && (
                <>
                  <button type="button" aria-label="上一张商品图" onClick={() => next(-1)}>
                    <ChevronLeft />
                  </button>
                  <button type="button" aria-label="下一张商品图" onClick={() => next(1)}>
                    <ChevronRight />
                  </button>
                </>
              )}
            </div>
            {thumbs}
          </div>
        </Modal>
      )}
    </div>
  );
}
