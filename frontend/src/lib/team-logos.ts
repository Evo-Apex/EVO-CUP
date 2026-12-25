import JSZip from "jszip";
import type { TeamView } from "@/lib/types";

/**
 * 波 P110.5：战队队徽一键导出。
 *
 * Papa 要求：战队页多选 + 一键导出所有，格式直接为战队 Tag 缩写大写。
 * logoUrl（同源 /assets/teams/*.svg）→ Image → canvas 512×512 方形画布
 * （透明底、SVG 等比缩放铺满）→ toBlob PNG → zip 内文件名 = TAG 大写
 * （非法字符换 _、重名加序号）→ 单个 team-logos-YYYYMMDD.zip 下载。
 * 无徽标的队用 TAG 字母占位卡（深底白字），导出所有不漏队。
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

/** 无徽标占位卡：深底渐变 + TAG 前三字母白字——导出所有时没有空文件。 */
function drawPlaceholder(ctx: CanvasRenderingContext2D, team: TeamView) {
  const grad = ctx.createLinearGradient(0, 0, SIZE, SIZE);
  grad.addColorStop(0, "#17171f");
  grad.addColorStop(1, "#2a1620");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.fillStyle = "#e8e6f0";
  ctx.font = "700 190px ui-monospace, SFMono-Regular, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText((team.tag || team.name || "?").toUpperCase().slice(0, 3), SIZE / 2, SIZE / 2 + 8);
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
  /** 加载失败退占位卡的队（tag 列表，toast 提示用）。 */
  placeholder: string[];
}

/**
 * 导出入口：逐队画 canvas → zip → a[download]。
 * onProgress 给批量条/按钮做「导出中 N/M」进度。
 */
export async function exportTeamLogos(
  teams: TeamView[],
  onProgress?: (done: number, total: number) => void,
): Promise<LogoExportResult> {
  const zip = new JSZip();
  const taken = new Set<string>();
  const placeholder: string[] = [];
  let done = 0;
  for (const team of teams) {
    const name = logoFileName(team, taken);
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      let usedPlaceholder = false;
      if (team.logoUrl) {
        try {
          const img = await loadLogo(team.logoUrl);
          drawCover(ctx, img);
        } catch {
          drawPlaceholder(ctx, team);
          usedPlaceholder = true;
        }
      } else {
        drawPlaceholder(ctx, team);
        usedPlaceholder = true;
      }
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (blob) zip.file(name, blob);
      if (usedPlaceholder) placeholder.push(team.tag || team.name);
    }
    done += 1;
    onProgress?.(done, teams.length);
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const zipBlob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "team-logos-" + stamp + ".zip";
  a.click();
  URL.revokeObjectURL(url);
  return { zip: a.download, count: done, placeholder };
}