// 波 P87：image-compress 单测——exceedsLimit 闸口 + compressForUpload 回落链。
// node 环境没有 createImageBitmap，大图路径正好验「解不开退回原图」分支。
import { describe, expect, it } from "vitest";
import { compressForUpload, exceedsLimit } from "./image-compress";

const MB = 1024 * 1024;

function fakeFile(bytes: number, name = "shot.png"): File {
  return new File([new Uint8Array(bytes)], name);
}

describe("exceedsLimit（压缩后仍超限的闸口）", () => {
  it("2MB 整不超（严格大于才超）", () => {
    expect(exceedsLimit(fakeFile(2 * MB))).toBe(false);
  });

  it("差 1 字节超", () => {
    expect(exceedsLimit(fakeFile(2 * MB + 1))).toBe(true);
  });

  it("小图不超", () => {
    expect(exceedsLimit(fakeFile(400 * 1024))).toBe(false);
  });
});

describe("compressForUpload", () => {
  it("小图（≤400KB）原样放行，不动 canvas", async () => {
    const file = fakeFile(100 * 1024);
    const result = await compressForUpload(file, "avatar");
    expect(result.compressed).toBe(false);
    expect(result.file).toBe(file); // 同一引用——没碰过
  });

  it("node 无 createImageBitmap → 解不开退回原图", async () => {
    const file = fakeFile(1024 * 1024); // > 400KB 要压，但 node 解不了
    const result = await compressForUpload(file, "team-logo");
    expect(result.compressed).toBe(false);
    expect(result.file).toBe(file); // 回落原文件，后端魔数闸兜底
  });
});