// 波 P92：queryClient 单测——默认值契约 + retry 决策函数 + retryDelay 指数退避。
// node 环境纯逻辑：createQueryClient 出来的 options 直接读、retry 函数直接调。
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { createQueryClient, queryClient, queryTimings } from "./queryClient";

describe("queryTimings 常量契约", () => {
  it("60s 保鲜 / 10min 缓存 / 重试 1 次", () => {
    expect(queryTimings.staleTime).toBe(60_000);
    expect(queryTimings.gcTime).toBe(600_000);
    expect(queryTimings.retry).toBe(1);
  });
});

describe("createQueryClient 默认值", () => {
  const qc = createQueryClient();
  const opts = qc.getDefaultOptions();

  it("queries 默认值与常量同源", () => {
    expect(opts.queries?.staleTime).toBe(queryTimings.staleTime);
    expect(opts.queries?.gcTime).toBe(queryTimings.gcTime);
  });

  it("切标签页 / 断网重连都不重取", () => {
    expect(opts.queries?.refetchOnWindowFocus).toBe(false);
    expect(opts.queries?.refetchOnReconnect).toBe(false);
  });

  it("mutations 不重试", () => {
    expect(opts.mutations?.retry).toBe(0);
  });
});

describe("retry 决策函数", () => {
  const retry = createQueryClient().getDefaultOptions().queries?.retry as (
    failureCount: number,
    error: unknown,
  ) => boolean;

  it("stale_session 是作废不是失败——不重试", () => {
    expect(retry(0, { code: "stale_session" })).toBe(false);
  });

  it("4xx 不重试（客户端错误，重试也是错）", () => {
    expect(retry(0, { status: 404 })).toBe(false);
    expect(retry(0, { status: 429 })).toBe(false);
  });

  it("5xx 第一次重试", () => {
    expect(retry(0, { status: 500 })).toBe(true);
  });

  it("5xx 第二次放弃（retry=1）", () => {
    expect(retry(1, { status: 502 })).toBe(false);
  });

  it("无 status 的网络错误也重试一次", () => {
    expect(retry(0, new TypeError("Failed to fetch"))).toBe(true);
  });
});

describe("retryDelay 指数退避", () => {
  const delay = createQueryClient().getDefaultOptions().queries?.retryDelay as (attempt: number) => number;

  it("1s → 2s → 4s → 8s 封顶", () => {
    expect(delay(0)).toBe(1_000);
    expect(delay(1)).toBe(2_000);
    expect(delay(2)).toBe(4_000);
    expect(delay(3)).toBe(8_000);
  });

  it("attempt 再大也不超过 8s", () => {
    expect(delay(10)).toBe(8_000);
  });
});

describe("单例", () => {
  it("模块级 queryClient 是 QueryClient 实例", () => {
    expect(queryClient).toBeInstanceOf(QueryClient);
  });
});