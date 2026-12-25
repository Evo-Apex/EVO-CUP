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

/**
 * 波 P111：广告曝光 beacon——POST /api/shop/ads/:id/view，服务层查广告
 * 归属品牌后计入同一张 shop_brand_stat_dailies（品牌方看品牌总量）。
 */
export function adBeacon(adId: string | undefined, kind: "view" | "click") {
  if (!adId) return;
  void fetch("/api/shop/ads/" + encodeURIComponent(adId) + "/view", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind }),
    keepalive: true,
  }).catch(() => {});
}