import { useEffect, useState, type CSSProperties } from "react";
import { useReducedMotion } from "motion/react";
import { SkipForward } from "lucide-react";
import { ProductImage } from "./elements";
import type { ShopOrder } from "./types";

// 一次性点亮商品，浏览器合成图层完成。控件立即可用，不阻塞订单查看。
export function Reveal({ order }: { order: ShopOrder }) {
  const reduced = useReducedMotion();
  const [done, finish] = useState(
    () => !!reduced || (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 2),
  );
  useEffect(() => {
    if (done) return;
    const timer = window.setTimeout(() => finish(true), 1700);
    return () => clearTimeout(timer);
  }, [done]);
  const running = !reduced && !done;
  return (
    <div className="redeemed" data-kind={order.kind} data-running={running}>
      <div className="reward-bloom" aria-hidden />
      <div className="reward-orbit" aria-hidden />
      {running &&
        Array.from({ length: 14 }, (_, i) => {
          const theta = i * 2.4;
          const d = 34 + (i % 5) * 4;
          const style = {
            "--dx": Math.sin(theta) * d + "%",
            "--dy": Math.cos(theta) * d + "%",
            "--beat": 0.23 + (i % 4) * 0.068 + "s",
          } as CSSProperties;
          return <i key={i} className="reward-spark" style={style} aria-hidden />;
        })}
      <div className="reward-object">
        <ProductImage src={order.imageUrl} alt={order.name} eager />
        {running && order.imageUrl && (
          <div
            className="reward-polish"
            aria-hidden
            style={{ maskImage: "url(" + JSON.stringify(order.imageUrl) + ")" }}
          >
            <span />
          </div>
        )}
      </div>
      <div className="reward-text" aria-hidden>
        {order.kind === "code" ? "CODE ISSUED" : order.kind === "cosmetic" ? "UNLOCKED" : "REDEEMED"}
      </div>
      {running && (
        <button type="button" className="reward-skip" onClick={() => finish(true)}>
          跳过动效 <SkipForward size={13} />
        </button>
      )}
    </div>
  );
}
