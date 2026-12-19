import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * 路由级错误边界（波 P12）。
 *
 * 懒加载页面在渲染期抛错（React #310 这类 hook 顺序问题、脏数据解引用）时，
 * 默认行为是整棵树卸载 → 黑屏。包在 Suspense 外层，把崩溃接成一张
 * 「页面加载失败」卡片，给队长 / 工作人员一个刷新与回首页的出口。
 *
 * 路由切换时 key 由调用方挂在 location 上重置；这里也监听 resetKey 变化自愈。
 */
interface RouteErrorBoundaryProps {
  children: ReactNode;
  /** 变化时清掉错误态（路由切换即重置）。 */
  resetKey?: string;
}

interface RouteErrorBoundaryState {
  error: Error | null;
}

export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): RouteErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[RouteErrorBoundary]", error, info.componentStack);
  }

  componentDidUpdate(prev: RouteErrorBoundaryProps): void {
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col items-start gap-4 px-4 py-16 sm:px-6">
        <p className="font-mono text-[12px] tracking-[0.2em] text-muted">RENDER / ERROR</p>
        <h1 className="font-display text-2xl text-ink">页面加载失败</h1>
        <p className="text-sm leading-relaxed text-muted">
          这个页面渲染时出了问题（多半是发版后浏览器还拿着旧资源）。刷新一次通常就好；
          再不行就回首页重新进来。
        </p>
        <pre className="w-full overflow-x-auto border border-line bg-panel-2/40 px-3 py-2 text-xs leading-relaxed text-muted">
          {error.message}
        </pre>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="border border-ion/50 bg-ion/10 px-4 py-2 text-sm text-ion transition-colors hover:bg-ion/20"
            onClick={() => window.location.reload()}
          >
            刷新页面
          </button>
          <a
            href="/"
            className="border border-line px-4 py-2 text-sm text-muted transition-colors hover:text-ink"
          >
            回首页
          </a>
        </div>
      </div>
    );
  }
}