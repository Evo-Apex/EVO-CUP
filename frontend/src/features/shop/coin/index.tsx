import { useEffect, useId, useRef, useState } from "react";
import { enamel, relief } from "./mark";
import { mountCoin } from "./turntable";

interface CoinProps {
  size?: number;
  className?: string;
}

const outline = relief.join(" ");
const inlay = enamel.join(" ");

/** 标价、余额旁的装饰图标，同时是低性能设备的立体币替代图。 */
export function EPCoin({ size = 20, className }: CoinProps) {
  const id = useId();
  const small = size < 40;
  const paint = (name: string) => `url(#${id}-${name})`;
  return (
    <svg
      width={size} height={size} viewBox="0 0 1024 1024"
      aria-hidden="true" focusable="false" className={className}
      style={{ flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={`${id}-rim`} x2="72%" y2="100%">
          <stop stopColor="#7894b2" />
          <stop offset=".21" stopColor="#fff" />
          <stop offset=".38" stopColor="#b2b8c4" />
          <stop offset=".55" stopColor="#768296" />
          <stop offset=".76" stopColor="#f4f6fc" />
          <stop offset="1" stopColor="#8d99af" />
        </linearGradient>
        {!small && (
          <>
            <radialGradient id={`${id}-face`} cx=".33" cy=".22" r=".74">
              <stop stopColor="#3d3e44" />
              <stop offset=".85" stopColor="#1a1b20" />
              <stop offset="1" stopColor="#0a0a0f" />
            </radialGradient>
            <linearGradient id={`${id}-metal`} x2="95%" y2="20%">
              <stop stopColor="#f9f9fa" />
              <stop offset=".24" stopColor="#bbbcc3" />
              <stop offset=".51" stopColor="#fbf9f7" />
              <stop offset=".87" stopColor="#acaeb5" />
              <stop offset="1" stopColor="#eef1f9" />
            </linearGradient>
            <linearGradient id={`${id}-blue`} x2="25%" y2="100%">
              <stop stopColor="#85d8ff" />
              <stop offset=".6" stopColor="#088fff" />
              <stop offset="1" stopColor="#0263e3" />
            </linearGradient>
          </>
        )}
      </defs>
      <circle cx="512" cy="512" r="500" fill={paint("rim")} stroke="#505c70" strokeWidth="16" />
      <circle cx="512" cy="512" r="426" fill={small ? "#161c27" : paint("face")} />
      {small ? (
        <g transform="translate(-24 -36) scale(1.07)">
          <polygon points={outline} fill="#fff" />
          <polygon points={inlay} fill="#45b7ff" />
        </g>
      ) : (
        <>
          <circle cx="512" cy="512" r="488" fill="none" stroke="#fff" strokeWidth="5" />
          <circle cx="512" cy="512" r="412" fill="none" stroke={paint("rim")} strokeWidth="9" />
          <path d="M500 70l24-39m-24 962 24-39M32 527l36-30m888 30 36-30" stroke="#262834" strokeWidth="10" />
          <polygon points={outline} transform="translate(8 17)" fill="#08090b" stroke="#08090b" strokeWidth="15" />
          <polygon points={outline} fill={paint("metal")} stroke="#fafafa" strokeWidth="8" />
          <polygon points={inlay} fill={paint("blue")} stroke="#e4e7ed" strokeWidth="6" />
        </>
      )}
    </svg>
  );
}

/** 商品详情、钱包和结算动画专用。就绪前和 WebGL 不可用时原位显示 SVG。 */
export function EPCoin3D({ size = 180, className }: CoinProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => mountCoin(canvas.current!, setReady), []);

  return (
    <button
      type="button" disabled={!ready}
      aria-label={ready ? "旋转 EP 硬币，支持拖动和左右方向键" : "EP 硬币"}
      title={ready ? "点击翻转，拖动旋转" : undefined}
      style={{ width: size, aspectRatio: "1", maxWidth: "100%", touchAction: "pan-y pinch-zoom" }}
      className={`relative inline-grid shrink-0 select-none place-items-center border-0 bg-transparent p-0 enabled:cursor-grab enabled:active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-ember ${className ?? ""}`}
    >
      {!ready && <EPCoin size={size} className="pointer-events-none absolute size-[94%]" />}
      <canvas ref={canvas} className="pointer-events-none absolute size-full" aria-hidden="true" />
    </button>
  );
}
