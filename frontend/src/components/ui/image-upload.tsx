import { ImageOff, Loader2, UploadCloud } from "lucide-react";
import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";

import { Label } from "@/components/ui/form";
import { compressForUpload, exceedsLimit } from "@/lib/image-compress";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

/**
 * 头像 / 队徽上传控件。
 *
 * 为什么不复用 lib/api：api.request 会给所有带 body 的请求强制设置
 * `Content-Type: application/json`，而 multipart 必须让浏览器自己补 boundary，
 * 所以这里单独用 fetch 发一次，其余错误处理口径（Bearer token、错误信息）保持一致。
 */

/**
 * 选择器白名单（波 P44 扩面）：HEIC（iPhone 截图默认格式）/ WebP / AVIF
 * 都列进来——浏览器能解码的就能选，上传前过一遍 canvas 压缩转 JPEG，
 * 后端魔数闸只认 JPEG/PNG/WebP，压缩层就是那道翻译。
 */
const ACCEPTED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/heic",
  "image/heif",
] as const;
/** 原始文件上限：HEIC/AVIF 截图动辄 5-8MB，压缩后再过 2MB 闸。 */
const MAX_RAW_BYTES = 12 * 1024 * 1024;

export interface ImageUploadProps {
  value?: string;
  onChange: (url: string) => void;
  // 审核材料单独成目录：上赛季排位图与历史段位图分开存，后台按目录归档。
  kind: "avatar" | "team-logo" | "news-cover" | "rank-proof" | "history-rank";
  label?: string;
  hint?: string;
  disabled?: boolean;
  className?: string;
}

const KIND_LABELS: Record<ImageUploadProps["kind"], string> = {
  avatar: "头像",
  "team-logo": "队徽",
  "news-cover": "资讯封面",
  "rank-proof": "上赛季排位图",
  "history-rank": "历史段位图",
};

const KIND_HINTS: Record<ImageUploadProps["kind"], string> = {
  avatar: "建议 1:1 正方形，会展示在战队阵容与选手卡片上",
  "team-logo": "建议 1:1 或横向构图，会展示在战队档案与排行榜上",
  "news-cover": "建议 16:9 横向构图，作为资讯封面",
  "rank-proof": "截取上赛季排位结算页，赛事组审核用",
  "history-rank": "截取历史段位总览页，赛事组审核用",
};

/**
 * 从上传响应里取出图片地址。
 *
 * 后端约定是 `{ data: { url } }`（upload.Result）；这里额外兼容直接返回字符串
 * 或平铺 `url` 的写法，后端联调阶段换封装时前端不至于白屏。
 */
function extractUrl(payload: unknown): string {
  if (typeof payload === "string") return payload.trim();
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  const nested = record.data;
  const candidates: unknown[] = [];
  if (nested && typeof nested === "object") {
    const data = nested as Record<string, unknown>;
    candidates.push(data.url, data.fileUrl, data.path);
  }
  candidates.push(record.url, record.fileUrl, typeof nested === "string" ? nested : undefined);
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

/** multipart 上传；失败时抛出的 message 直接给用户看，所以每条都要说人话。 */
async function uploadImage(
  file: File | Blob,
  kind: ImageUploadProps["kind"],
  token: string | null,
): Promise<string> {
  const body = new FormData();
  // 字段名固定为 file：后端 handler 按这个 key 取文件，改这里等于改接口契约。
  body.append("file", file);

  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  // 不要手动设 Content-Type：浏览器会带上 multipart 的 boundary。

  let response: Response;
  try {
    response = await fetch(`/api/uploads?kind=${encodeURIComponent(kind)}`, {
      method: "POST",
      headers,
      body,
    });
  } catch {
    throw new Error("无法连接上传服务，请检查网络后重试");
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    // 后端上传路由还没上线时是 404；反向代理未配置时可能是 405 / 501。
    // 这些都不是「用户传错了」，单独给一句可理解的提示，别把 HTML 错误页甩给用户。
    if (response.status === 404 || response.status === 405 || response.status === 501) {
      throw new Error(`上传服务未就绪（HTTP ${response.status}），请稍后再试`);
    }
    if (response.status === 413) {
      throw new Error("图片超过服务端大小上限（2MB），请压缩后重试");
    }
    const message = (payload as { error?: { message?: string } } | null)?.error?.message;
    throw new Error(message || `上传失败（HTTP ${response.status}）`);
  }

  const url = extractUrl(payload);
  if (!url) throw new Error("上传成功但服务端没有返回图片地址");
  return url;
}

export function ImageUpload({
  value,
  onChange,
  kind,
  label,
  hint,
  disabled = false,
  className,
}: ImageUploadProps) {
  const token = useAuthStore((state) => state.token);
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  // 上传期间的本地预览：等服务端返回 URL 会有一段空窗，先用 object URL 顶上。
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 展示用的 label 可能带「（可留空）」这类说明；alt / 读屏文案只用语义名。
  const displayLabel = label && label.trim() ? label.trim() : KIND_LABELS[kind];
  const kindName = KIND_LABELS[kind];
  const current = typeof value === "string" ? value.trim() : "";
  const preview = localPreview ?? current;
  const busy = uploading || disabled;

  // object URL 不释放会一直占着文件内存，组件卸载 / 换图时必须回收。
  useEffect(() => {
    if (!localPreview) return;
    return () => URL.revokeObjectURL(localPreview);
  }, [localPreview]);

  const fail = (message: string) => {
    setError(message);
    toast.error(message);
  };

  /** 预校验失败：除了提示，还要清空 input，否则再选同一个文件不会触发 change。 */
  const reject = (message: string) => {
    fail(message);
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleFile = async (file: File | null | undefined) => {
    if (!file || busy) return;
    setError(null);

    const mime = file.type.toLowerCase();
    // 少数系统在拖拽时给不出 MIME，此时退回扩展名判断；真正的格式校验仍由后端解码兜底。
    const typeOk =
      ACCEPTED_TYPES.includes(mime as (typeof ACCEPTED_TYPES)[number]) ||
      (mime === "" && /\.(jpe?g|png|webp|avif|heic|heif)$/i.test(file.name));
    if (!typeOk) {
      reject("仅支持 JPG / PNG / WebP / AVIF / HEIC 格式的图片");
      return;
    }
    if (file.size > MAX_RAW_BYTES) {
      reject("图片过大（超过 12MB），请先压缩");
      return;
    }
    if (!token) {
      reject("登录状态已失效，请重新登录后再上传");
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    setLocalPreview(objectUrl);
    setUploading(true);
    try {
      // 波 P44：先过客户端压缩（HEIC/AVIF/大截图 → JPEG），
      // 压完仍超 2MB 才报错；压缩失败退回原图由后端魔数闸兜底。
      const prepared = await compressForUpload(file, kind);
      if (exceedsLimit(prepared.file)) {
        throw new Error("压缩后仍超过 2MB，请换一张图或手动压缩");
      }
      const url = await uploadImage(prepared.file, kind, token);
      onChange(url);
      toast.success(prepared.compressed ? `${kindName}已上传（已自动压缩）` : `${kindName}已上传`);
    } catch (cause) {
      // 失败保留原值：丢掉本地预览，控件会回到 value（可能是旧图），表单不被清空。
      fail(cause instanceof Error && cause.message ? cause.message : "上传失败，请稍后重试");
    } finally {
      setUploading(false);
      setLocalPreview(null);
      // 清空 input：连续选同一张图也要能再次触发 change。
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const openPicker = () => {
    if (busy) return;
    inputRef.current?.click();
  };

  const onDragOver = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (busy) return;
    setDragging(true);
  };

  const onDragLeave = () => setDragging(false);

  const onDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    void handleFile(event.dataTransfer.files?.[0] ?? null);
  };

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Label htmlFor={inputId}>{displayLabel}</Label>

      <div className="flex items-start gap-3">
        {/* 预览本身就是触发区：点击 / Enter / Space 都能打开文件选择器 */}
        <button
          type="button"
          onClick={openPicker}
          disabled={busy}
          aria-label={preview ? `更换${kindName}` : `上传${kindName}`}
          aria-describedby={hintId}
          aria-busy={uploading}
          onDragOver={onDragOver}
          onDragEnter={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={cn(
            "clip-notch-sm relative flex shrink-0 items-center justify-center overflow-hidden border bg-void/60 text-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40 disabled:cursor-not-allowed disabled:opacity-60",
            kind === "avatar" ? "h-20 w-20" : "h-20 w-24",
            dragging ? "border-ember bg-ember/10" : "border-line hover:border-ember/50",
          )}
        >
          {preview ? (
            <img src={preview} alt={`${kindName}预览`} className="h-full w-full object-cover" />
          ) : (
            <span className="flex flex-col items-center gap-1">
              <UploadCloud className="h-5 w-5" aria-hidden />
              <span className="font-mono text-[11px] tracking-[0.14em]">上传</span>
            </span>
          )}

          {/* 上传中盖一层遮罩 + 进度条，避免用户以为点击没反应 */}
          {uploading ? (
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-void/80 text-ink">
              <Loader2 className="h-4 w-4 animate-spin text-ember" aria-hidden />
              <span className="font-mono text-[11px] tracking-[0.14em]">上传中</span>
            </span>
          ) : null}
        </button>

        <div className="min-w-0 flex-1">
          <p className="text-[12px] leading-relaxed text-muted">
            点击或拖拽 JPG / PNG / WebP / AVIF / HEIC 到左侧，自动压缩，单张不超过 2MB。
          </p>
          <p
            id={hintId}
            className="mt-1 font-mono text-[11px] uppercase leading-relaxed tracking-[0.14em] text-muted/60"
          >
            {hint ?? KIND_HINTS[kind]}
          </p>

          {uploading ? (
            <div
              className="mt-2 h-1 w-full overflow-hidden bg-line/60"
              role="progressbar"
              aria-label={`${kindName}上传进度`}
              aria-valuetext="上传中"
            >
              <div className="h-full w-2/5 animate-pulse bg-gradient-to-r from-ember to-flare" />
            </div>
          ) : null}

          {error ? (
            <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-relaxed text-warning">
              <ImageOff className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
              <span>{error}</span>
            </p>
          ) : null}
        </div>
      </div>

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={ACCEPTED_TYPES.join(",")}
        className="sr-only"
        // 不占 Tab 位：可见的预览按钮已经是完整键盘入口，双入口会让 Tab 顺序变怪。
        tabIndex={-1}
        disabled={busy}
        onChange={(event) => {
          void handleFile(event.target.files?.[0] ?? null);
        }}
      />
    </div>
  );
}

export default ImageUpload;
