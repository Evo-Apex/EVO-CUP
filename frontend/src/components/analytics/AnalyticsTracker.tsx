import { useEffect } from "react";
import { useLocation } from "react-router-dom";

function sessionId(): string {
  const key = "apexnexus.analytics.sid";
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;
  const created = crypto.randomUUID?.() ?? `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  window.localStorage.setItem(key, created);
  return created;
}

/** 轻量 PV 采集：路由变化时上报 path/referrer，后台看板消费。 */
export function AnalyticsTracker() {
  const location = useLocation();

  useEffect(() => {
    const payload = JSON.stringify({
      path: location.pathname + location.search,
      // v33 · C4：无 referrer 就发空串，不再塞字面量 "direct"。
      // "direct" 进的是 referrer 列，来源榜按原文分组时它就冒充来源霸榜；
      // 真正的「直接访问」由后端 classifySource 按空 host 判进 direct 桶。
      referrer: document.referrer || "",
      sessionId: sessionId(),
    });
    const url = "/api/analytics/track";
    if (navigator.sendBeacon) {
      navigator.sendBeacon(url, new Blob([payload], { type: "application/json" }));
      return;
    }
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => undefined);
  }, [location.pathname, location.search]);

  return null;
}
