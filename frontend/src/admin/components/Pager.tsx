import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";

import { Meta } from "./AdminKit";

/**
 * 后台列表分页条：用户 / 战队这类会越养越多的页面共用。
 *
 * 纯客户端分页：两页的列表本来就一次拉全（后端 limit 上限 200），
 * 分页只切渲染窗口，不再发请求；筛选一变父组件把 page 重置回 1。
 */
export function Pager({
  total,
  page,
  pageSize,
  onPage,
  onPageSize,
  sizes = [25, 50, 100, 200],
}: {
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  sizes?: number[];
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
      <Meta>
        共 <span className="text-ink">{total}</span> 条 · 显示 {from}–{to}
      </Meta>
      <div className="flex items-center gap-2">
        <Select
          aria-label="每页条数"
          value={String(pageSize)}
          onChange={(event) => {
            onPageSize(Number(event.target.value));
            onPage(1);
          }}
          className="h-7 w-auto py-0 text-[12px]"
        >
          {sizes.map((size) => (
            <option key={size} value={size}>
              {size} 条/页
            </option>
          ))}
        </Select>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={page <= 1}
            onClick={() => onPage(1)}
            aria-label="第一页"
            title="第一页"
          >
            <ChevronsLeft className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={page <= 1}
            onClick={() => onPage(page - 1)}
            aria-label="上一页"
            title="上一页"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="min-w-14 text-center font-mono text-[12px] tabular-nums text-muted">
            {page} / {pages}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={page >= pages}
            onClick={() => onPage(page + 1)}
            aria-label="下一页"
            title="下一页"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={page >= pages}
            onClick={() => onPage(pages)}
            aria-label="最后一页"
            title="最后一页"
          >
            <ChevronsRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}