import type { CSSProperties } from "react";

import { legendIconUrl } from "@/lib/legends";
import { cn } from "@/lib/utils";

/**
 * 传奇小头像：原图是黑色剪影，直接放在深色底上看不见。
 * 和 Evo 面板同一个做法：图标当遮罩，颜色跟随文字（currentColor），深浅主题都看得清。
 * 只是装饰（名字就在旁边），读屏软件跳过；没有图标时留出同样大小的空位，名字上下对齐。
 */
export function LegendIcon({ icon, className }: { icon?: string | null; className?: string }) {
  if (!icon) {
    return <span aria-hidden className={cn("inline-block shrink-0", className)} />;
  }
  const mask = `url("${legendIconUrl(icon)}") center / contain no-repeat`;
  const style: CSSProperties = { WebkitMask: mask, mask };
  return <span aria-hidden className={cn("inline-block shrink-0 bg-current", className)} style={style} />;
}
