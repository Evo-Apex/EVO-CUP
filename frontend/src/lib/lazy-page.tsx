import { lazy, type ComponentType } from "react";

/**
 * 代码分割页组件：懒加载 + chunk 失败自愈重载。
 *
 * 为什么统一一个工具：vite 每次发版都换 hash，用户挂在旧页面上点导航
 * 拉到 404 chunk 是常态——失败时打一次 sessionStorage 标记再整页 reload，
 * 拿到新 index.html 就自愈；有标记还失败说明真坏了，不再死循环。
 *
 * App.tsx 的 AdminApp 壳与各后台子页共用这一份。
 */
const CHUNK_RELOAD_KEY = "apexnexus-chunk-reloaded";

export function lazyPage(loader: () => Promise<{ default: ComponentType<any> }>) {
  return lazy(() =>
    loader().catch((err: unknown) => {
      if (typeof window !== "undefined" && !window.sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
        window.sessionStorage.setItem(CHUNK_RELOAD_KEY, "1");
        window.location.reload();
      }
      throw err;
    }),
  );
}