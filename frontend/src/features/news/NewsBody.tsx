import { useMemo } from "react";

import { cn } from "@/lib/utils";

/**
 * 把正文按空行拆成段落块：
 * - 连续空行（\n\n+）视为段落分隔
 * - 段内的单换行保留下来，交给 whitespace-pre-line 渲染
 * 因此编辑在后台怎么写，前台就怎么断行，不会把空行吞掉。
 */
export function splitNewsBody(body: string): string[] {
  return (body ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

export interface NewsBodyProps {
  body: string;
  className?: string;
}

/** 资讯正文：段落节奏统一，首段略重，其余保持沉稳的阅读密度。 */
export function NewsBody({ body, className }: NewsBodyProps) {
  const blocks = useMemo(() => splitNewsBody(body), [body]);

  if (blocks.length === 0) return null;

  return (
    <div className={cn("space-y-4", className)}>
      {blocks.map((block, index) => (
        <p
          key={index}
          className={cn(
            "whitespace-pre-line text-[13.5px] leading-[1.95] tracking-[0.01em]",
            index === 0 ? "text-ink/90" : "text-ink/80",
          )}
        >
          {block}
        </p>
      ))}
    </div>
  );
}

export default NewsBody;
