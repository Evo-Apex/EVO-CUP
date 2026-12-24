/**
 * 上传前客户端压缩（波 P44）。
 *
 * 为什么放客户端而不是服务端：后端上传白名单只有 JPEG/PNG（魔数 + 标准
 * 注册表解码），而用户手里的图来源杂——iPhone 截图默认 HEIC、Android
 * 相机 AVIF、微信保存的超大 PNG。这些格式要么后端解不开（HEIC/AVIF 没有
 * 纯 Go 解码器），要么直接撞 2MB 上限。浏览器是它们最好的解码器：
 * createImageBitmap 能解浏览器支持的一切格式，canvas 再压回 JPEG——
 * 后端契约一行不用改。
 *
 * 口径：
 *   - 小图（≤ SKIP_COMPRESS_BYTES）原样上传，不值得动 canvas；
 *   - 长边超过 MAX_DIMENSION[kind] 才缩，质量 0.85 肉眼几乎无损；
 *   - 压完比原图还大就退回原图（小图标压 JPEG 反而膨胀）；
 *   - 浏览器解不开（老 Windows Chrome 的 HEIC）→ 退回原图直传，
 *     后端魔数闸兜底给一句人话错误。
 */

/** 与后端 UploadMaxBytes 一致：压缩后仍超 2MB 才该报错。 */
const MAX_BYTES = 2 * 1024 * 1024;

/** 小于这个值原样上传：动 canvas 重编码反而可能变大、还费一次解码。 */
const SKIP_COMPRESS_BYTES = 400 * 1024;

/** 各 kind 的长边上限。审核图要能看清结算数字，给得最宽。 */
const MAX_DIMENSION: Record<string, number> = {
  avatar: 1024,
  "team-logo": 1024,
  "news-cover": 1920,
  "rank-proof": 2560,
  "history-rank": 2560,
};

const JPEG_QUALITY = 0.85;

export interface CompressResult {
  file: File | Blob;
  /** 是否真的重编码过（前端提示用）。 */
  compressed: boolean;
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality);
  });
}

/**
 * 把任意浏览器可解码的图压成 JPEG。
 * 解不开 / 压完更大 / 出错时返回原文件，由调用方决定是否还能过闸。
 */
export async function compressForUpload(
  file: File,
  kind: string,
): Promise<CompressResult> {
  if (file.size <= SKIP_COMPRESS_BYTES) {
    return { file, compressed: false };
  }

  let bitmap: ImageBitmap;
  try {
    // from-image：尊重 EXIF 方向，iPhone 竖拍截图不会躺平。
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return { file, compressed: false };
  }

  try {
    const maxDim = MAX_DIMENSION[kind] ?? 1920;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { file, compressed: false };
    ctx.drawImage(bitmap, 0, 0, width, height);

    const blob = await canvasToBlob(canvas, JPEG_QUALITY);
    if (!blob || blob.type !== "image/jpeg") return { file, compressed: false };
    // 压完更大就退回原图（原图可能是压得很狠的 JPEG/WebP）。
    if (blob.size >= file.size) return { file, compressed: false };

    const base = file.name.replace(/\.[^.]+$/, "") || "upload";
    return { file: new File([blob], `${base}.jpg`, { type: "image/jpeg" }), compressed: true };
  } finally {
    bitmap.close();
  }
}

/** 压缩后仍然超限时的判定（给调用方一句人话错误）。 */
export function exceedsLimit(file: File | Blob): boolean {
  return file.size > MAX_BYTES;
}