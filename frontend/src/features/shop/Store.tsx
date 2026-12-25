import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useMatch, useNavigate, useNavigationType } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import {
  ArrowLeft,
  ChevronDown,
  CircleHelp,
  Coins,
  Heart,
  Package,
  RefreshCcw,
  ShieldCheck,
  ShoppingBag,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { Seo } from "@/components/Seo";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import type { AuthResult } from "@/lib/types";
import { demoShop, missed, useStorefront, type Storefront } from "./data";
import { Price, Empty } from "./elements";
import { CatalogView, BrandPage } from "./Catalog";
import { Showcase } from "./Showcase";
import { AdSlot } from "./AdSlot";
import { Details } from "./Details";
import { Exchange, type ExchangeTarget } from "./Exchange";
import { Orders, Wallet, Wishlist } from "./Personal";
import "./shop.css";
import "./personal.css";
import "./responsive.css";
import "./exhibit.css";

function DemoControl({ s }: { s: Storefront }) {
  const navigate = useNavigate();
  const location = useLocation();
  const started = useRef(false);
  const [open, setOpen] = useState(false);
  const select = useMutation({
    networkMode: "always",
    retry: false,
    gcTime: 0,
    mutationFn: (login: string) => api.post<AuthResult>("/auth/login", { login, password: "apexnexus2026" }),
    onSuccess: ({ token, user }) => {
      setOpen(false);
      useAuthStore.getState().setAuth(token, user);
      const params = new URLSearchParams(location.search);
      if (!params.has("demo")) toast.success(user.role === "admin" ? "已切换为演示管理员" : "已切换为演示选手");
      params.delete("demo");
      navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true });
    },
    onError: (e) => toast.error(e.message),
  });
  useEffect(() => {
    if (started.current || !demoShop || s.user || new URLSearchParams(location.search).get("demo") !== "player")
      return;
    started.current = true;
    select.mutate("wraith_king");
  }, [location.search, s.user, select.mutate]);
  return (
    <div
      className="store-demo"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button aria-expanded={open} className="demo-toggle" onClick={() => setOpen(!open)}>
        本地演示 <ChevronDown size={13} />
      </button>
      {open && (
        <div className="store-demo-actions">
          <strong>仅供本机体验</strong>
          <p>商品价格、库存和赛果均为演示数据。订单不会实际发货，测试码无法激活。</p>
          {[
            ["wraith_king", "演示选手"],
            ["referee", "演示管理员"],
          ].map(([id, label]) => (
            <button
              key={id}
              disabled={select.isPending || s.user?.username === id}
              onClick={() => select.mutate(id)}
            >
              {id === "referee" ? <ShieldCheck size={16} /> : <UserRound size={16} />}
              {s.user?.username === id ? "当前 · " : "切换到"}
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function AccountLinks({ s }: { s: Storefront }) {
  const inQueue = !!useMatch("/store/reservations");
  return (
    <nav className="store-links" aria-label="我的商城">
      {s.wallet.data?.canManageEP && (
        <Link className="store-manage" to="/admin/ep">
          <Coins />
          EP 结算
        </Link>
      )}
      {s.me.data?.canManage && (
        <Link className="store-manage" to="/admin/shop">
          <ShoppingBag />
          商城管理
        </Link>
      )}
      <NavLink to="/store/wishlist">
        <Heart />
        心愿单{s.wishes.length > 0 && <span>{s.wishes.length}</span>}
      </NavLink>
      <NavLink to="/store/orders" className={({ isActive }) => (isActive || inQueue ? "active" : "")}>
        <Package />
        我的订单{s.orders.some((o) => o.status === "ready" && !missed(o)) && <span>待确认</span>}
      </NavLink>
      <NavLink to="/store/ep">
        {s.wallet.data ? (
          <>
            <span className="store-ep-link">我的 EP</span>
            <span className="store-ep-number">
              <Price value={s.wallet.data.available} size={18} />
            </span>
          </>
        ) : (
          <>
            <CircleHelp />
            EP 规则
          </>
        )}
      </NavLink>
    </nav>
  );
}

function StoreView() {
  const s = useStorefront();
  const location = useLocation();
  const navigate = useNavigate();
  const navType = useNavigationType();
  const [target, act] = useState<ExchangeTarget>();
  const [featured, setFeatured] = useState<string>();
  const path = location.pathname.replace(/\/+$/, "");
  const home = path === "/store";
  const productID = useMatch("/store/products/:id")?.params.id;
  const brandID = useMatch("/store/brands/:id")?.params.id;
  const item = s.products.find((i) => i.id === productID);
  const brand = s.brands.find((b) => b.id === brandID);
  const personal = ["/store/wishlist", "/store/orders", "/store/reservations", "/store/ep"].includes(path);
  const title =
    item?.name ||
    brand?.name ||
    (
      {
        "/store/wishlist": "心愿单",
        "/store/orders": "我的订单",
        "/store/reservations": "我的预约",
        "/store/ep": "我的 EP",
      } as Record<string, string>
    )[path] ||
    "EP 商城";
  useLayoutEffect(() => {
    act(undefined);
    if (!location.hash && navType !== "POP") window.scrollTo({ top: 0, behavior: "instant" });
  }, [path]);
  const gated = personal && path !== "/store/ep";
  const content = () => {
    if (gated && !s.user)
      return (
        <Empty title={"登录查看" + title} hint="使用 EvoCup 参赛账号登录。">
          <button className="store-btn blue" onClick={s.login}>
            登录
          </button>
        </Empty>
      );
    if (path === "/store/ep") return <Wallet s={s} />;
    if (gated && s.me.error) return <Empty title={s.me.error.message} retry={() => void s.me.refetch()} />;
    if (gated && s.me.isPending)
      return (
        <p className="store-loading" role="status">
          正在加载个人数据…
        </p>
      );
    if (path === "/store/orders" || path === "/store/reservations") return <Orders s={s} act={act} />;
    if (s.catalog.error && !s.catalog.data)
      return <Empty title="暂时无法加载商城" hint={s.catalog.error.message} retry={() => void s.refresh()} />;
    if (s.catalog.isPending) return <div role="status" aria-label="正在加载商城" className="store-skeleton" />;
    if (path === "/store/wishlist") return <Wishlist s={s} />;
    if (home)
      return s.products.length || s.campaigns.length ? (
        <>
          <Showcase s={s} selected={featured} setSelected={setFeatured} />
          {/* 波 P111：商城顶部小广告——轮播与商品网格之间。 */}
          <AdSlot position="store_top" />
          {s.products.length > 0 && <CatalogView s={s} />}
        </>
      ) : (
        <>
          <Empty title="暂无上架商品" hint="EP 会一直保留，可以先参加赛事积攒积分。">
            <Link className="store-btn blue" to="/tournaments">
              查看赛事
            </Link>
          </Empty>
        </>
      );
    if (brand) return <BrandPage key={brand.id} brand={brand} s={s} />;
    if (item) return <Details key={item.id} item={item} act={act} s={s} />;
    return <Empty title={productID ? "商品已下架或不存在" : "未找到这个页面"} />;
  };
  return (
    <MotionConfig reducedMotion="user">
      <Seo
        title={title}
        brand="evo-cup"
        description={item?.subtitle || brand?.description || "用参赛获得的 EP 兑换社区赛奖品。"}
        noIndex={personal || demoShop}
      />
      <div className="store">
        <div className="store-bar">
          <div className="store-branding">
            {!home && (
              <button
                className="store-return"
                aria-label="返回商城"
                onClick={() => (location.state?.origin ? navigate(-1) : navigate("/store"))}
              >
                <ArrowLeft size={19} />
              </button>
            )}
            <h1>
              <Link to="/store">EP 商城</Link>
            </h1>
            {demoShop && <DemoControl s={s} />}
          </div>
          <AccountLinks s={s} />
        </div>
        {((s.user && (s.wallet.isError || s.me.isError)) || (s.catalog.isError && s.catalog.data)) && (
          <button className="shop-alert" onClick={() => void s.refresh()}>
            部分数据刷新失败，点击重试 <RefreshCcw size={16} />
          </button>
        )}
        {content()}
        {/* 波 P111：站点页脚小广告——内容区之后。 */}
        <div className="px-1 pb-6">
          <AdSlot position="footer" />
        </div>
        {target && <Exchange s={s} target={target} close={() => act(undefined)} />}
      </div>
    </MotionConfig>
  );
}

export default function Store() {
  const id = useAuthStore((s) => s.user?.id);
  return <StoreView key={id || "guest"} />;
}
