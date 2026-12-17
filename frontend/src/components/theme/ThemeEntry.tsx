import { useEffect } from "react";
import { Navigate, useLocation } from "react-router-dom";

import { usePreferencesStore, markSkinPicked, type Skin } from "@/store/preferences";

/**
 * 主题分发入口：
 * /evo        → 切到 EVO 皮肤并回到首页
 * /evo/tools  → 切到 EVO 皮肤并跳到 /tools
 * 选择会写入本地偏好，后续浏览保持该皮肤。
 */
export function ThemeEntry({ skin }: { skin: Skin }) {
  const location = useLocation();
  const setSkin = usePreferencesStore((state) => state.setSkin);

  useEffect(() => {
    setSkin(skin);
    // 路由入口也是用户意图：从 /evo/* 进来就标记「选过」，默认主题不再接管。
    markSkinPicked();
  }, [skin, setSkin]);

  const rest = location.pathname.replace(/^\/(evo|ember|apex)\/?/, "");
  return <Navigate to={rest ? `/${rest}${location.search}` : "/"} replace />;
}
