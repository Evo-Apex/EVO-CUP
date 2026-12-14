import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 积分页专用面板容器。
 *
 * 靠 bg-panel 的明度差分层 + 细描边，不挂 .panel-sheen（三套皮肤对它各有覆盖），
 * 保证 apex / ember / evo 表现一致。
 *
 * 为什么单独一个文件：组别（精英 / 挑战 / 新秀）已经合并成一份总榜，
 * 原来放组别 tab、颜色与文案定义的 DivisionTabs.tsx 只剩这个容器还有用，
 * 留在那个文件名下会让后续维护者以为组别筛选还存在。
 */
export function Panel({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "clip-notch-sm relative border border-line/70 bg-panel/60 backdrop-blur-sm",
        className,
      )}
    >
      {children}
    </div>
  );
}

export default Panel;
