import { lazy, type ComponentType } from "react";

/**
 * 代码分割页组件：懒加载 + chunk 失败自愈重载。
 *
 * 为什么统一一个工具：vite 每次发版都换 hash，用户挂在旧页面上点导航
 * 拉到 404 chunk 是常态——失败时打一次 sessionStorage 标记再整页 reload，
 * 拿到新 index.html 就自愈；有标记还失败说明真坏了，不再死循环。
 *
 * App.tsx 的 AdminApp 壳与各后台子页共用这一份。
 *
 * 波 P93：catch 逻辑提取成 chunkLoader（可单测——node 环境 stub window），
 * lazyPage 只是它的 lazy() 包装。
 */
export const CHUNK_RELOAD_KEY = "apexnexus-chunk-reloaded";

/**
 * 包一层「失败自愈」：chunk 404 时打一次 sessionStorage 标记再整页 reload，
 * 有标记还失败说明真坏了，直接抛给 Suspense 边界。
 */
export function chunkLoader(loader: () => Promise<{ default: ComponentType<any> }>) {
  return () =>
    loader().catch((err: unknown) => {
      if (typeof window !== "undefined" && !window.sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
        window.sessionStorage.setItem(CHUNK_RELOAD_KEY, "1");
        window.location.reload();
      }
      throw err;
    });
}

export function lazyPage(loader: () => Promise<{ default: ComponentType<any> }>) {
  return lazy(chunkLoader(loader));
}