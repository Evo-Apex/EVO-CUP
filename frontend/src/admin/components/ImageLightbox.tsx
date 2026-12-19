import { Dialog } from "@/components/ui/dialog";

/**
 * 截图灯箱：战队档案与报名审核弹窗共用的大图查看层。
 *
 * 缩略图点开后在这里看原图，再点图片本身新窗口打开（审核低段位赛时
 * 段位截图要看清小字，灯箱里再放大一层更稳）。
 */
export function ImageLightbox({ url, onClose }: { url: string | null; onClose: () => void }) {
  return (
    <Dialog
      open={Boolean(url)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="报名截图"
      className="max-w-3xl"
    >
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className="block">
          <img
            src={url}
            alt="报名截图大图"
            className="max-h-[70vh] w-full bg-void/60 object-contain"
          />
          <p className="mt-2 text-center font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            点击图片新窗口打开原图
          </p>
        </a>
      ) : null}
    </Dialog>
  );
}