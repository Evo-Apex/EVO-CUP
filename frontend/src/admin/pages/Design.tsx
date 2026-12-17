import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Grid3x3, Loader2, Lock, Palette, Save, ShieldOff } from "lucide-react";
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
 * 设计设置：默认主题 / 主题×角色矩阵 / EVO 分站。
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
  /** 主题×角色矩阵：皮肤 → 允许的角色键列表；缺键 = 全员开放。 */
  roleAccess: Record<string, string[]>;
}

/** 矩阵列：与后端 model.Roles() 同一份口径，顺序按权限从高到低。 */
const MATRIX_ROLES = [
  { key: "admin", label: "超管" },
  { key: "maintainer", label: "维护员" },
  { key: "organizer", label: "组织者" },
  { key: "captain", label: "队长" },
  { key: "player", label: "玩家" },
] as const;

const ALL_ROLE_KEYS = MATRIX_ROLES.map((item) => item.key) as string[];

const THEME_QUERY_KEY = ["admin", "settings", "theme"] as const;

const EMPTY: ThemeSettingsPayload = {
  defaultSkin: "",
  disabledSkins: [],
  evoDomains: [],
  evoLock: false,
  roleAccess: {},
};

function isSkin(value: string): value is Skin {
  return ALL_SKINS.some((item) => item.value === value);
}

/** 读路径归一：缺键的皮肤按「全员勾选」起步（与后端「缺键=开放」同语义）。 */
function normalizeRoleAccess(raw: Record<string, string[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const item of ALL_SKINS) {
    const allowed = raw?.[item.value];
    out[item.value] = allowed ? allowed.filter((role) => ALL_ROLE_KEYS.includes(role)) : [...ALL_ROLE_KEYS];
  }
  return out;
}

export default function DesignPage() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: THEME_QUERY_KEY,
    queryFn: () => api.get<ThemeSettingsPayload>("/admin/settings/theme"),
  });

  const [defaultSkin, setDefaultSkin] = useState<Skin>("evo");
  const [disabled, setDisabled] = useState<Skin[]>([]);
  const [roleAccess, setRoleAccess] = useState<Record<string, string[]>>({});
  const [domainsText, setDomainsText] = useState("");
  const [evoLock, setEvoLock] = useState(false);

  // 回包落表单：默认主题空串按 evo 起步（与前端存储回落同一口径）。
  useEffect(() => {
    const data = query.data;
    if (!data) return;
    setDefaultSkin(isSkin(data.defaultSkin) ? data.defaultSkin : "evo");
    setDisabled(data.disabledSkins.filter(isSkin));
    setRoleAccess(normalizeRoleAccess(data.roleAccess));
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

  const toggleRole = (skin: Skin, role: string) => {
    setRoleAccess((prev) => {
      const list = prev[skin] ?? [...ALL_ROLE_KEYS];
      const next = list.includes(role) ? list.filter((item) => item !== role) : [...list, role];
      return { ...prev, [skin]: next };
    });
  };

  const save = () => {
    mutation.mutate({
      defaultSkin,
      disabledSkins: disabled,
      roleAccess,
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
            <PanelHead title="主题 × 角色矩阵" hint="skin access" icon={Grid3x3} />
            <div className="space-y-2 px-4 py-3">
              <Meta>
                哪些角色能用哪套皮肤，和权限矩阵同一张脸：默认主题恒对全员开放，其余按行勾选；
                被收走的皮肤从切换器消失，已选中的弹回默认主题。未登录访客只走首访默认主题，不受矩阵约束。
              </Meta>
              <div className="min-w-0 overflow-x-auto border border-line">
                <div
                  className="grid min-w-[420px]"
                  style={{ gridTemplateColumns: `96px repeat(${MATRIX_ROLES.length}, minmax(52px, 1fr))` }}
                >
                  <div className="border-b border-line bg-panel-2 px-2 py-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                    皮肤
                  </div>
                  {MATRIX_ROLES.map((role) => (
                    <div
                      key={role.key}
                      className="border-b border-l border-line bg-panel-2 px-1 py-1.5 text-center font-mono text-[10px] uppercase tracking-[0.1em] text-muted"
                    >
                      {role.label}
                    </div>
                  ))}
                  {ALL_SKINS.map((item) => {
                    const isDefault = defaultSkin === item.value;
                    const list = roleAccess[item.value] ?? ALL_ROLE_KEYS;
                    return (
                      <div key={item.value} className="contents">
                        <div className="flex items-center gap-1 border-b border-line px-2 py-2">
                          <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink">{item.value}</span>
                          {isDefault ? <span className="font-mono text-[9px] text-muted">默认</span> : null}
                        </div>
                        {MATRIX_ROLES.map((role) => {
                          const checked = isDefault || list.includes(role.key);
                          return (
                            <label
                              key={role.key}
                              className={cn(
                                "flex items-center justify-center border-b border-l border-line px-1 py-2",
                                isDefault ? "cursor-not-allowed opacity-60" : "cursor-pointer transition-colors hover:bg-panel-2",
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={isDefault}
                                onChange={() => toggleRole(item.value, role.key)}
                                className="h-3.5 w-3.5 accent-[var(--accent)]"
                                aria-label={`${item.value} × ${role.label}`}
                              />
                            </label>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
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