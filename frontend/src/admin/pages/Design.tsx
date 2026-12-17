import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Lock, Palette, Save, ShieldOff } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/form";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ALL_SKINS, type Skin } from "@/store/preferences";

import {
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
  PanelHead,
  SkeletonRows,
} from "../components/AdminKit";

/**
 * 设计设置：默认主题 / 屏蔽主题 / EVO 分站。
 *
 * 权限键 theme.manage（权限矩阵「站点」组）：导航入口与接口闸门同一把锁，
 * 没给的角色侧栏看不见、手输 URL 被 gate 弹回；维护员默认不在清单里，
 * 想给谁换皮在权限矩阵里单独勾。
 */

interface ThemeSettingsPayload {
  defaultSkin: string;
  disabledSkins: string[];
  evoDomains: string[];
  evoLock: boolean;
}

const THEME_QUERY_KEY = ["admin", "settings", "theme"] as const;

const EMPTY: ThemeSettingsPayload = { defaultSkin: "", disabledSkins: [], evoDomains: [], evoLock: false };

function isSkin(value: string): value is Skin {
  return ALL_SKINS.some((item) => item.value === value);
}

export default function DesignPage() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: THEME_QUERY_KEY,
    queryFn: () => api.get<ThemeSettingsPayload>("/admin/settings/theme"),
  });

  const [defaultSkin, setDefaultSkin] = useState<Skin>("evo");
  const [disabled, setDisabled] = useState<Skin[]>([]);
  const [domainsText, setDomainsText] = useState("");
  const [evoLock, setEvoLock] = useState(false);

  // 回包落表单：默认主题空串按 evo 起步（与前端存储回落同一口径）。
  useEffect(() => {
    const data = query.data;
    if (!data) return;
    setDefaultSkin(isSkin(data.defaultSkin) ? data.defaultSkin : "evo");
    setDisabled(data.disabledSkins.filter(isSkin));
    setDomainsText(data.evoDomains.join("\n"));
    setEvoLock(data.evoLock);
  }, [query.data]);

  const mutation = useMutation({
    mutationFn: (body: Partial<ThemeSettingsPayload> & { evoDomains: string[] }) =>
      api.patch<ThemeSettingsPayload>("/admin/settings/theme", body),
    onSuccess: (data) => {
      queryClient.setQueryData(THEME_QUERY_KEY, data);
      toast.success("设计设置已保存");
    },
    onError: (err) => {
      toast.error(err instanceof ApiError ? err.message : "保存设计设置失败");
    },
  });

  const pickDefault = (skin: Skin) => {
    setDefaultSkin(skin);
    // 默认主题不能同时被屏蔽：选新的顺手把它从屏蔽里摘掉（服务端也挡一层）。
    setDisabled((prev) => prev.filter((item) => item !== skin));
  };

  const toggleDisabled = (skin: Skin) => {
    setDisabled((prev) => (prev.includes(skin) ? prev.filter((item) => item !== skin) : [...prev, skin]));
  };

  const save = () => {
    mutation.mutate({
      defaultSkin,
      disabledSkins: disabled,
      evoDomains: domainsText
        .split(/[\n,]+/)
        .map((item) => item.trim())
        .filter(Boolean),
      evoLock,
    });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / design"
        title="设计设置"
        description="默认主题决定首访用户的门面；屏蔽主题把皮肤从切换器里收走；EVO 分站决定哪些域名首开即 EVO。"
        actions={
          <Button onClick={save} disabled={mutation.isPending || query.isLoading} type="button">
            {mutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            保存
          </Button>
        }
      />

      {query.isLoading ? (
        <Panel>
          <SkeletonRows rows={4} />
        </Panel>
      ) : query.isError ? (
        <ErrorBlock
          title="设计设置读取失败"
          message={query.error instanceof ApiError ? query.error.message : String(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          <Panel className="lg:col-span-7">
            <PanelHead title="默认主题" hint="first-visit skin" icon={Palette} />
            <div className="space-y-2 px-4 py-3">
              {ALL_SKINS.map((item) => {
                const active = defaultSkin === item.value;
                const blocked = disabled.includes(item.value);
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => pickDefault(item.value)}
                    className={cn(
                      "flex w-full items-center gap-3 border px-3 py-2.5 text-left transition-colors",
                      active
                        ? "border-ember/60 bg-ember/[0.08] text-ink"
                        : "border-line text-muted hover:border-ember/40 hover:text-ink",
                    )}
                  >
                    <span
                      className={cn(
                        "grid h-4 w-4 shrink-0 place-items-center border",
                        active ? "border-ember bg-ember/20" : "border-line",
                      )}
                    >
                      {active ? <span className="h-1.5 w-1.5 bg-ember" /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-ink">{item.label}</span>
                      <span className="block font-mono text-[11px] text-muted">{item.hint}</span>
                    </span>
                    {blocked ? (
                      <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                        <ShieldOff className="h-3 w-3" />
                        已屏蔽
                      </span>
                    ) : null}
                  </button>
                );
              })}
              <Meta>
                只作用于「本地没选过皮肤」的首访用户；已经自己选过皮肤的人保留选择，除非选中的那套被屏蔽。
              </Meta>
            </div>
          </Panel>

          <Panel className="lg:col-span-5">
            <PanelHead title="屏蔽主题" hint="hidden skins" icon={ShieldOff} />
            <div className="space-y-2 px-4 py-3">
              {ALL_SKINS.map((item) => {
                const checked = disabled.includes(item.value);
                const isDefault = defaultSkin === item.value;
                return (
                  <label
                    key={item.value}
                    className={cn(
                      "flex items-center gap-3 border px-3 py-2.5 transition-colors",
                      checked ? "border-ember/40 bg-panel-2" : "border-line",
                      isDefault && !checked ? "opacity-60" : "cursor-pointer hover:border-ember/40",
                      isDefault ? "cursor-not-allowed" : "",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isDefault}
                      onChange={() => toggleDisabled(item.value)}
                      className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-ink">{item.label}</span>
                      <span className="block font-mono text-[11px] text-muted">
                        {isDefault ? "默认主题 · 不可屏蔽" : item.value}
                      </span>
                    </span>
                  </label>
                );
              })}
              <Meta>
                被屏蔽的皮肤从切换器消失；本地已选中的会被换到默认主题。全部屏蔽时切换器为空，首访落默认主题。
              </Meta>
            </div>
          </Panel>

          <Panel className="lg:col-span-12">
            <PanelHead title="EVO 分站" hint="evo domains / lock" icon={Lock} />
            <div className="space-y-3 px-4 py-3">
              <div>
                <Label>域名清单</Label>
                <Textarea
                  rows={4}
                  value={domainsText}
                  onChange={(event) => setDomainsText(event.target.value)}
                  placeholder={"evo.apexcup.xyz\n*.cup.example"}
                  className="mt-1.5 font-mono text-[12px]"
                />
                <Meta>
                  每行一个（也认逗号分隔）；支持精确 / *.前缀 / 后缀.* 三种写法，最多 50 条。命中即视为 EVO 分站。
                </Meta>
              </div>
              <label className="flex cursor-pointer items-center gap-3 border border-line px-3 py-2.5 transition-colors hover:border-ember/40">
                <input
                  type="checkbox"
                  checked={evoLock}
                  onChange={(event) => setEvoLock(event.target.checked)}
                  className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-ink">锁定 EVO 皮肤</span>
                  <span className="block font-mono text-[11px] text-muted">
                    开启后命中分站的玩家只能使用 evo 皮肤，切不回去；关闭则分站只决定首开默认。
                  </span>
                </span>
              </label>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}