/**
 * 波 P109：品牌曝光 beacon。fire-and-forget——fetch keepalive，不等响应、
 * 失败不阻塞页面；后端 POST /api/shop/brands/:id/view 按 (brand_id, day)
 * upsert 日聚合 +1。kind 语义：view = 品牌详情页浏览，click = 轮播/商品卡
 * 品牌入口点击。匿名也计（品牌方看的就是自然流量）。
 */
export function brandBeacon(brandId: string | undefined, kind: "view" | "click") {
  if (!brandId) return;
  void fetch("/api/shop/brands/" + encodeURIComponent(brandId) + "/view", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind }),
    keepalive: true,
  }).catch(() => {});
}