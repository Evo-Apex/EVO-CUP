// 波 P93：chunkLoader 单测——node 环境 stub window/sessionStorage/location。
// 覆盖：成功直通 / 首次失败打标记+reload / 有标记不再 reload（死循环门）/ 无 window 不炸。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHUNK_RELOAD_KEY, chunkLoader } from "./lazy-page";

type FakeWin = {
  sessionStorage: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void };
  location: { reload: () => void };
};

function stubWindow(hasMarker: boolean): FakeWin {
  const win: FakeWin = {
    sessionStorage: {
      getItem: (k) => (k === CHUNK_RELOAD_KEY && hasMarker ? "1" : null),
      setItem: vi.fn(),
    },
    location: { reload: vi.fn() },
  };
  (globalThis as { window?: unknown }).window = win;
  return win;
}

const originalWindow = (globalThis as { window?: unknown }).window;

beforeEach(() => {
  delete (globalThis as { window?: unknown }).window;
});
afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = originalWindow;
});

describe("chunkLoader 成功直通", () => {
  it("loader 正常时原样透出模块", async () => {
    const mod = { default: () => null };
    const load = chunkLoader(() => Promise.resolve(mod));
    await expect(load()).resolves.toBe(mod);
  });
});

describe("chunk 404 首次失败", () => {
  it("打 sessionStorage 标记 + 整页 reload + 抛原错误", async () => {
    const win = stubWindow(false);
    const boom = new Error("Failed to fetch dynamically imported module");
    const load = chunkLoader(() => Promise.reject(boom));
    await expect(load()).rejects.toBe(boom);
    expect(win.sessionStorage.setItem).toHaveBeenCalledWith(CHUNK_RELOAD_KEY, "1");
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });
});

describe("死循环门", () => {
  it("已有标记还失败：不再打标记也不 reload，直接抛", async () => {
    const win = stubWindow(true);
    const boom = new Error("still broken");
    const load = chunkLoader(() => Promise.reject(boom));
    await expect(load()).rejects.toBe(boom);
    expect(win.sessionStorage.setItem).not.toHaveBeenCalled();
    expect(win.location.reload).not.toHaveBeenCalled();
  });
});

describe("无 window（SSR / node）", () => {
  it("失败直接抛，不碰 sessionStorage 也不炸", async () => {
    const boom = new Error("chunk gone");
    const load = chunkLoader(() => Promise.reject(boom));
    await expect(load()).rejects.toBe(boom);
  });
});

describe("键名契约", () => {
  it("CHUNK_RELOAD_KEY 是 apexnexus-chunk-reloaded", () => {
    expect(CHUNK_RELOAD_KEY).toBe("apexnexus-chunk-reloaded");
  });
});