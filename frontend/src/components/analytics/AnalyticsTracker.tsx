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
      referrer: document.referrer || "direct",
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
