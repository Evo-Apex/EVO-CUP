import JSZip from "jszip";
import type { TeamView } from "@/lib/types";

/**
 * 波 P110.5：战队队徽一键导出（后台管理页 /admin/teams）。
 *
 * Papa 要求：战队页多选 + 一键导出所有，格式直接为战队 Tag 缩写大写。
 * logoUrl（同源 /assets/teams/*.svg）→ Image → canvas 512×512 方形画布
 * （透明底、SVG 等比缩放铺满）→ toBlob PNG → zip 内文件名 = TAG 大写
 * （非法字符换 _、重名加序号）→ 单个 team-logos-YYYYMMDD.zip 下载。
 * 波 P110.5c：没设队徽的队直接跳过（占位卡是噪音），toast 报跳过清单。
 */

const SIZE = 512;

/** TAG → 文件名：大写 + 非法字符消毒；空 TAG 退队名，再退 id 前缀；重名加 -2/-3。 */
export function logoFileName(team: TeamView, taken: Set<string>): string {
  const raw = (team.tag || team.name || team.id.slice(0, 6)).trim().toUpperCase();
  const base = raw.replace(/[\\/:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "") || "TEAM";
  let name = base + ".png";
  let i = 2;
  while (taken.has(name.toLowerCase())) name = base + "-" + i++ + ".png";
  taken.add(name.toLowerCase());
  return name;
}

function loadLogo(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("队徽加载失败"));
    img.src = src;
  });
}

/** 等比缩放铺满（contain 变体取 min）——SVG 矢量队徽不变形。 */
function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement) {
  const w0 = img.naturalWidth || SIZE;
  const h0 = img.naturalHeight || SIZE;
  const ratio = Math.min(SIZE / w0, SIZE / h0);
  const w = w0 * ratio;
  const h = h0 * ratio;
  ctx.drawImage(img, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
}

export interface LogoExportResult {
  /** zip 文件名。 */
  zip: string;
  /** 成功导出的队徽数。 */
  count: number;
  /** 没设队徽 / 加载失败被跳过的队（tag 列表，toast 提示用）。 */
  skipped: string[];
}

/**
 * 导出入口：逐队画 canvas → zip → a[download]。
 * onProgress 给批量条/按钮做「导出中 N/M」进度。
 * 没设队徽的队跳过不进 zip（波 P110.5c），加载失败同样跳过。
 */
export async function exportTeamLogos(
  teams: TeamView[],
  onProgress?: (done: number, total: number) => void,
): Promise<LogoExportResult> {
  const zip = new JSZip();
  const taken = new Set<string>();
  const skipped: string[] = [];
  let added = 0;
  let done = 0;
  for (const team of teams) {
    done += 1;
    onProgress?.(done, teams.length);
    // 没设队徽 → 直接跳过，不画占位卡。
    if (!team.logoUrl) {
      skipped.push(team.tag || team.name);
      continue;
    }
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      skipped.push(team.tag || team.name);
      continue;
    }
    try {
      const img = await loadLogo(team.logoUrl);
      drawCover(ctx, img);
    } catch {
      skipped.push(team.tag || team.name);
      continue;
    }
    const name = logoFileName(team, taken);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (blob) {
      zip.file(name, blob);
      added += 1;
    }
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const zipBlob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "team-logos-" + stamp + ".zip";
  a.click();
  URL.revokeObjectURL(url);
  return { zip: a.download, count: added, skipped };
}