import { toast } from "sonner";

/**
 * 复制文本：优先 Clipboard API，非安全上下文（http 内网调试）回退到 textarea + execCommand。
 * 统一在这里出 toast，调用方只关心成功与否。
 */
export async function copyText(text: string, successMessage = "已复制到剪贴板"): Promise<boolean> {
  if (!text.trim()) {
    toast.error("没有可复制的内容");
    return false;
  }

  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      toast.success(successMessage);
      return true;
    }
  } catch {
    /* 走下面的兜底 */
  }

  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "true");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    if (ok) {
      toast.success(successMessage);
      return true;
    }
  } catch {
    /* 落到统一失败提示 */
  }

  toast.error("复制失败，请手动选中文本复制");
  return false;
}

/** 把字符串存成文件下载；主要用于 videoconfig.txt。 */
export function downloadText(filename: string, content: string, mime = "text/plain;charset=utf-8") {
  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success(`已下载 ${filename}`);
  } catch {
    toast.error("下载失败，请改用复制");
  }
}
