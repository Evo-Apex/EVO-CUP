import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function Modal({
  title,
  children,
  close,
  busy = false,
  className = "",
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  busy?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const was = document.body.style.overflow;
    el.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      el.close();
      document.body.style.overflow = was;
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={
        "m-auto w-[min(460px,94vw)] max-h-[90dvh] border border-line-strong bg-panel p-0 text-ink backdrop:bg-[rgba(2,7,16,.78)] " +
        className
      }
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="relative p-5 sm:p-7">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-bold">{title}</h2>
          <button
            type="button"
            className="-mr-2 grid h-10 w-10 place-items-center text-muted hover:text-ink"
            aria-label="关闭弹窗"
            disabled={busy}
            onClick={close}
          >
            <X size={21} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
