import { useEffect, useRef, useState } from "react";
import { Check, ClipboardCopy, Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import type { ShopOrder } from "./types";

export function OrderCode({ order }: { order: ShopOrder }) {
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    if (!secret && !busy) return;
    const hide = () => {
      request.current++;
      setSecret("");
      setBusy(false);
    };
    const onVisibility = () => {
      if (document.hidden) hide();
    };
    const timer = window.setTimeout(hide, 30000);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", hide);
    };
  }, [secret, busy]);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 3000);
    return () => window.clearTimeout(id);
  }, [copied]);
  if (order.kind !== "code" || order.status !== "completed") return null;
  const read = async (copy: boolean) => {
    if (busy || order.userId !== useAuthStore.getState().user?.id) return;
    if (!copy && secret) {
      setSecret("");
      return;
    }
    const current = ++request.current;
    setBusy(true);
    try {
      // 明码只留在本组件，禁止原始值进入列表、React Query 缓存和浏览器存储。
      const code = secret || (await api.get<{ code: string }>("/shop/orders/" + order.id + "/code")).code;
      if (request.current !== current || document.hidden || order.userId !== useAuthStore.getState().user?.id)
        return;
      if (!code) throw new Error("暂时没有可查看的兑换码");
      if (copy) {
        try {
          await navigator.clipboard.writeText(code);
          setCopied(true);
        } catch {
          toast.info("浏览器未允许复制。请点「查看」后手动复制。");
        }
      } else {
        setSecret(code);
      }
    } catch (error) {
      if (request.current === current) toast.error(error instanceof Error ? error.message : "无法读取兑换码");
    } finally {
      if (request.current === current) setBusy(false);
    }
  };
  return (
    <div className="shop-code">
      <span>{secret ? "30 秒后隐藏" : "已发码"}</span>
      <button
        type="button"
        disabled={busy}
        aria-label={secret ? "隐藏兑换码" : "查看兑换码"}
        onClick={() => void read(false)}
      >
        {secret ? <EyeOff size={17} /> : <Eye size={17} />} {secret ? "隐藏" : "查看"}
      </button>
      <button type="button" disabled={busy} aria-label="复制兑换码" onClick={() => void read(true)}>
        {copied ? <Check size={17} /> : <ClipboardCopy size={17} />} {copied ? "已复制" : "复制"}
      </button>
      {secret && <code>{secret}</code>}
    </div>
  );
}
