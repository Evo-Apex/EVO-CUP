/**
 * 公告正文的 Markdown 渲染器（波 O）：后台编辑器的预览与用户端弹窗共用一份。
 *
 * 为什么不开 rehype-raw：公告正文是管理员手写 + 粘贴的，开了 raw HTML 等于
 * 把弹窗变成 XSS 洞；react-markdown 默认（不认 raw HTML）加 remark-gfm
 * 已经覆盖标题 / 粗斜体 / 列表 / 表格 / 代码块 / 任务清单 / 链接 / 分割线，
 * 图片走自有的放大层（复用审核面板的 ScreenshotZoom），不引第二个 lightbox。
 *
 * 图片点击放大：MarkdownBody 自己持有 zoom 态，一张公告里贴几张图都各点各的。
 */
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Components } from "react-markdown";

import { ScreenshotZoom } from "@/admin/components/PlayerVerificationPanel";
import type { ShotPreview } from "@/admin/components/PlayerVerificationPanel";

/** 段落级标签的统一皮肤：公告是读的东西，排版跟着正文走、不抢戏。 */
const CLS = {
  h1: "mt-4 mb-2 text-lg font-semibold text-ink first:mt-0",
  h2: "mt-4 mb-2 text-base font-semibold text-ink first:mt-0",
  h3: "mt-3 mb-1.5 text-sm font-semibold text-ink first:mt-0",
  h4: "mt-3 mb-1 mb-1.5 text-sm font-semibold text-ink first:mt-0",
  p: "my-2 text-sm leading-6 text-ink first:mt-0 last:mb-0",
  ul: "my-2 list-disc space-y-1 pl-5 text-sm leading-6 text-ink",
  ol: "my-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-ink",
  li: "text-sm leading-6 text-ink",
  blockquote: "my-2 border-l-2 border-flare/40 pl-3 text-sm leading-6 text-muted",
  hr: "my-4 border-border",
  a: "text-flare underline underline-offset-2",
  code: "rounded bg-ink/5 px-1 py-0.5 font-mono text-[12px]",
  pre: "my-2 overflow-x-auto rounded-lg bg-ink/5 p-3 text-[12px] leading-5",
  table: "my-3 w-full overflow-x-auto text-left text-sm",
  th: "border-b border-border px-2 py-1.5 font-semibold text-ink",
  td: "border-b border-border/60 px-2 py-1.5 align-top text-ink/90",
};

const components: Components = {
  h1: ({ children }) => <h1 className={CLS.h1}>{children}</h1>,
  h2: ({ children }) => <h2 className={CLS.h2}>{children}</h2>,
  h3: ({ children }) => <h3 className={CLS.h3}>{children}</h3>,
  h4: ({ children }) => <h4 className={CLS.h4}>{children}</h4>,
  p: ({ children }) => <p className={CLS.p}>{children}</p>,
  ul: ({ children }) => <ul className={CLS.ul}>{children}</ul>,
  ol: ({ children }) => <ol className={CLS.ol}>{children}</ol>,
  li: ({ children, ...rest }) => <li className={CLS.li} {...rest}>{children}</li>,
  blockquote: ({ children }) => <blockquote className={CLS.blockquote}>{children}</blockquote>,
  hr: () => <hr className={CLS.hr} />,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener" className={CLS.a}>
      {children}
    </a>
  ),
  code: ({ children, className, ...rest }) => {
    // 代码块里的 code 不套行内底色：pre 已经有自己的容器底色。
    if (className) return <code className={className} {...rest}>{children}</code>;
    return <code className={CLS.code}>{children}</code>;
  },
  pre: ({ children }) => <pre className={CLS.pre}>{children}</pre>,
  table: ({ children }) => <table className={CLS.table}>{children}</table>,
  thead: ({ children }) => <thead>{children}</thead>,
  th: ({ children }) => <th className={CLS.th}>{children}</th>,
  td: ({ children }) => <td className={CLS.td}>{children}</td>,
  // 任务清单的 checkbox 只读：公告里的勾选是排版不是控件。
  input: ({ checked, ...rest }) => (
    <input type="checkbox" checked={checked === true} readOnly className="mr-1.5 align-middle accent-flare" {...rest} />
  ),
};

/** 带 zoom 注入的 components：img 的点击放大闭包要拿 setZoom，每次渲染新建一次。 */
function componentsFor(setZoom: (shot: ShotPreview) => void): Components {
  return {
    ...components,
    img: ({ src, alt }) => {
      const url = String(src ?? "").trim();
      if (!url) return null;
      return (
        <button
          type="button"
          className="my-2 block max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-border"
          onClick={() => setZoom({ src: url, title: String(alt ?? "").trim() || "公告贴图" })}
        >
          <img src={url} alt={String(alt ?? "")} loading="lazy" className="max-h-80 w-auto max-w-full object-contain" />
        </button>
      );
    },
  };
}

export function MarkdownBody({ source, className }: { source: string; className?: string }) {
  const [zoom, setZoom] = useState<ShotPreview | null>(null);
  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={componentsFor(setZoom)}>
        {source}
      </ReactMarkdown>
      <ScreenshotZoom image={zoom} onClose={() => setZoom(null)} />
    </div>
  );
}