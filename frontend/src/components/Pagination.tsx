import { cn } from "@/lib/utils";

/**
 * 波 P103：列表分页条——招募大厅/战队/广场/新闻共用。
 *
 * 契约：page 是 1-based；total 是后端回的真总数（不是本页条数）；
 * onChange 回传新页码（调用方换算 offset = (page-1)*pageSize）。
 *
 * 页码算法：首页 + 末页 + 当前 ±2，中间省略号；总页数 ≤7 全显。
 * total=0 时整条不渲染（空列表不挂分页）。
 */
export function Pagination({
  page,
  total,
  pageSize,
  onChange,
  totalLabel,
  className,
}: {
  page: number;
  total: number;
  pageSize: number;
  onChange: (page: number) => void;
  totalLabel?: string;
  className?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= 0 || pages <= 1) {
    return total > 0 && totalLabel ? (
      <div className={cn("flex items-center border border-line bg-panel px-3 py-2 text-xs text-muted", className)}>
        {totalLabel}
      </div>
    ) : null;
  }

  // 页码窗口：1 + [page-2, page+2] + pages，去重排序，断档处插 null（省略号）。
  const window = new Set<number>([1, pages]);
  for (let p = page - 2; p <= page + 2; p += 1) {
    if (p >= 1 && p <= pages) window.add(p);
  }
  const items = [...window].sort((a, b) => a - b);
  const slots: (number | null)[] = [];
  for (const p of items) {
    if (slots.length > 0 && p - (slots[slots.length - 1] ?? 0) > 1) slots.push(null);
    slots.push(p);
  }

  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 border border-line bg-panel px-3 py-2", className)}>
      <span className="text-xs text-muted">
        {totalLabel ?? `共 ${total} 条`} · 第 {page} / {pages} 页
      </span>
      <div className="flex items-center gap-1">
        <PageBtn disabled={page <= 1} onClick={() => onChange(page - 1)} label="上一页">
          ‹
        </PageBtn>
        {slots.map((p, i) =>
          p === null ? (
            <span key={`gap-${i}`} className="px-1 text-xs text-muted">
              …
            </span>
          ) : (
            <PageBtn key={p} active={p === page} onClick={() => onChange(p)} label={`第 ${p} 页`}>
              {p}
            </PageBtn>
          ),
        )}
        <PageBtn disabled={page >= pages} onClick={() => onChange(page + 1)} label="下一页">
          ›
        </PageBtn>
      </div>
    </div>
  );
}

function PageBtn({
  children,
  active,
  disabled,
  onClick,
  label,
}: {
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-current={active ? "page" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "h-7 min-w-7 border px-1.5 font-mono text-xs tabular-nums transition-colors",
        active
          ? "border-ember/50 bg-ember/15 text-ember"
          : "border-line bg-void/40 text-muted hover:border-ember/40 hover:text-ink",
        disabled && "cursor-not-allowed opacity-40 hover:border-line hover:text-muted",
      )}
    >
      {children}
    </button>
  );
}