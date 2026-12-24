// 波 P75：utils.ts 单测——cn（clsx + tailwind-merge）与 initials。
import { describe, expect, it } from "vitest";
import { cn, initials } from "./utils";

describe("cn", () => {
  it("基础拼接 + 条件类", () => {
    expect(cn("a", "b")).toBe("a b");
    expect(cn("a", false && "b", "c")).toBe("a c");
    expect(cn("p-2", { "text-red": true, "text-blue": false })).toBe("p-2 text-red");
  });

  it("tailwind-merge 去重：后写的覆盖先写的", () => {
    expect(cn("p-2", "p-4")).toBe("p-4");
    expect(cn("text-sm font-bold", "text-base")).toBe("font-bold text-base");
  });

  it("数组与嵌套", () => {
    expect(cn(["a", "b"], "c")).toBe("a b c");
    expect(cn(undefined, null, "x")).toBe("x");
  });
});

describe("initials", () => {
  it("取前两位大写", () => {
    expect(initials("ytmour")).toBe("YT");
    expect(initials("沐星")).toBe("沐星");
    expect(initials("ab")).toBe("AB");
    expect(initials("abc")).toBe("AB");
  });

  it("trim + 空名兜底 AX", () => {
    expect(initials("  yt  ")).toBe("YT");
    expect(initials("")).toBe("AX");
    expect(initials("   ")).toBe("AX");
  });
});