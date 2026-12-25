export interface ShopBrand {
  id: string;
  name: string;
  description: string;
  logoUrl: string;
  website: string;
  coverUrl: string;
  storeUrl: string;
  eventIds: string[];
  events: { id: string; title: string; startsAt: string; slug: string }[];
  startsAt?: string | null;
  endsAt?: string | null;
  /** 曝光统计（波 P109）：30 天窗口；daily 给 BrandHall 的 sparkline。 */
  stats?: { views: number; clicks: number; daily: { day: string; views: number; clicks: number }[] };
  active: boolean;
  sort: number;
  updatedAt?: string;
}

export interface ShopProduct {
  id: string;
  brandId: string;
  name: string;
  subtitle: string;
  description: string;
  imageUrl: string;
  gallery: string[];
  detailUrl: string;
  buyUrl: string;
  deliveryNote: string;
  displayTier: "standard" | "premium" | "flagship" | "limited";
  category: string;
  kind: "physical" | "code" | "cosmetic";
  fulfillment: "platform" | "sponsor" | "auto";
  price: number;
  stock: number;
  planned: number;
  batchSize: number;
  releaseDays: number;
  nextReleaseAt: string | null;
  reservable: boolean;
  maxQueue: number;
  confirmHours: number;
  limitDays: number;
  featured: boolean;
  active: boolean;
  sort: number;
  queueSize: number;
  wishCount: number;
  redeemed: number;
  createdAt: string;
  updatedAt: string;
}

export interface ShopOrder {
  id: string;
  requestId?: string;
  replayed?: boolean;
  userId: string;
  productId: string;
  brandId: string;
  brandName: string;
  name: string;
  imageUrl: string;
  kind: ShopProduct["kind"];
  fulfillment: ShopProduct["fulfillment"];
  price: number;
  reservation: boolean;
  confirmHours: number;
  status: "queued" | "ready" | "pending" | "shipped" | "completed" | "cancelled" | "expired";
  expiresAt: string | null;
  paidAt: string | null;
  carrier: string;
  tracking: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface ShopCampaign {
  id: string;
  brandId: string;
  productId: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  linkUrl: string;
  /** 波 P113：附加按钮——自定义名称 + 链接 + 是否显示（如「专属下载」）。 */
  ctaText: string;
  ctaUrl: string;
  ctaEnabled: boolean;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  sort: number;
  updatedAt?: string;
}
/** 波 P111：站点小广告——位置开放枚举，前端 AdSlot 按已知位置渲染。 */
export interface ShopAd {
  id: string;
  brandId: string;
  title: string;
  imageUrl: string;
  linkUrl: string;
  position: string;
  sort: number;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  updatedAt?: string;
}
export interface Catalog {
  brands: ShopBrand[];
  products: ShopProduct[];
  campaigns: ShopCampaign[];
  ads: ShopAd[];
}
export interface ShopMe {
  wishlist: string[];
  orders: ShopOrder[];
  canManage: boolean;
  equippedFrameId: string;
}

export interface EPEntry {
  id: string;
  userId: string;
  kind: string;
  reference: string;
  reason: string;
  actorId: string;
  availableDelta: number;
  frozenDelta: number;
  availableBefore: number;
  availableAfter: number;
  frozenBefore: number;
  frozenAfter: number;
  createdAt: string;
}

export interface EPWallet {
  userId: string;
  available: number;
  frozen: number;
  earned: number;
  spent: number;
  canManageEP: boolean;
  items: EPEntry[];
  total: number;
}

export interface EPPreview {
  tournamentId: string;
  defaultMultiplier: number;
  title: string;
  multiplier: number;
  played: number;
  revision: number;
  token: string;
  issues: string[];
  canConfirm: boolean;
  rows: {
    userId: string;
    name: string;
    teamId: string;
    teamName: string;
    rank: number;
    games: number;
    base: number;
    bonus: number;
    points: number;
    previous: number;
    delta: number;
  }[];
}
