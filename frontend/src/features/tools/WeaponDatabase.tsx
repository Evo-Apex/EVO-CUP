import { useMemo, useState } from "react";
import { Search, Swords } from "lucide-react";

import { EmptyState } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/form";

import {
  STATIC_REFERENCE_NOTE,
  WEAPONS,
  WEAPON_CATEGORY_FILTERS,
  WEAPON_CATEGORY_LABELS,
  type Weapon,
  type WeaponCategory,
  type WeaponTier,
} from "./data";
import { Chip, CopyButton, MiniStat, StaticNote, ToolPanel } from "./shared";

type SortKey = "dps" | "damage" | "rate" | "mag" | "name";

const SORTS: { value: SortKey; label: string }[] = [
  { value: "dps", label: "估算 DPS" },
  { value: "damage", label: "单发伤害" },
  { value: "rate", label: "射速" },
  { value: "mag", label: "弹匣" },
  { value: "name", label: "名称" },
];

const TIER_TONE: Record<WeaponTier, "ember" | "flare" | "muted"> = {
  S: "ember",
  A: "flare",
  B: "muted",
};

function dpsOf(weapon: Weapon) {
  return Math.round((weapon.damage * weapon.fireRate) / 60);
}

function summaryOf(weapon: Weapon) {
  const mag = weapon.mag === 0 ? "过热机制" : `${weapon.mag} 发`;
  return `${weapon.name}｜${WEAPON_CATEGORY_LABELS[weapon.category]}｜${weapon.ammo}弹药｜伤害 ${weapon.damage}｜射速 ${weapon.fireRate} rpm｜弹匣 ${mag}｜${weapon.verdict}`;
}

const WEAPON_ICONS: Record<string, string> = {
  r301: "r301",
  flatline: "flatline",
  hemlok: "hemlok",
  havoc: "havoc",
  r99: "r99",
  alternator: "alternator",
  prowler: "prowler",
  devotion: "devotion",
  spitfire: "spitfire",
  wingman: "wingman",
  re45: "re45",
  peacekeeper: "peacekeeper",
  eva8: "eva8",
  mastiff: "mastiff",
  longbow: "longbow",
  kraber: "kraber",
  g7: "g7scout",
  tripletake: "tripletake",
  mozambique: "mozambique",
  p2020: "p2020",
};

function weaponIcon(weapon: { id: string; category: string }): string {
  const known = WEAPON_ICONS[weapon.id];
  if (known) return `/assets/weapons/${known}.webp`;
  const fallback = ["ar", "smg", "lmg", "shotgun", "pistol"].includes(weapon.category)
    ? weapon.category
    : "sniper";
  return `/assets/weapons/${fallback}.webp`;
}
export function WeaponDatabase() {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<WeaponCategory | "all">("all");
  const [sort, setSort] = useState<SortKey>("dps");

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const items = WEAPONS.filter((weapon) => {
      if (category !== "all" && weapon.category !== category) return false;
      if (!keyword) return true;
      const haystack = [
        weapon.name,
        weapon.ammo,
        WEAPON_CATEGORY_LABELS[weapon.category],
        weapon.verdict,
        weapon.note ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });

    return [...items].sort((a, b) => {
      switch (sort) {
        case "name":
          return a.name.localeCompare(b.name, "zh-Hans-CN");
        case "damage":
          return b.damage - a.damage;
        case "rate":
          return b.fireRate - a.fireRate;
        case "mag":
          return b.mag - a.mag;
        default:
          return dpsOf(b) - dpsOf(a);
      }
    });
  }, [category, query, sort]);

  return (
    <div className="space-y-4">
      <StaticNote>
        {STATIC_REFERENCE_NOTE} 伤害按躯干命中计，DPS 是「单发伤害 × 射速 ÷ 60」的粗算值，不含弹道下坠、
        伤害衰减与配件加成。
      </StaticNote>

      <ToolPanel
        eyebrow="WEAPON DATA"
        title="武器数据库"
        hint="20 把常用枪的弹药、伤害、射速、弹匣与一句话评价；搜索框同时匹配名称、弹药与类型。"
        actions={
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
            <Swords className="h-3.5 w-3.5 text-ember" />
            {filtered.length} / {WEAPONS.length}
          </span>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-col gap-2 border border-line/70 bg-void/40 p-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索名称 / 弹药 / 类型，例如「能量」「狙击」「Volt」"
                aria-label="搜索武器"
                className="pl-8"
              />
            </div>
            <div className="flex items-center gap-2">
              <Select
                value={sort}
                onChange={(event) => setSort(event.target.value as SortKey)}
                aria-label="排序方式"
                className="w-36"
              >
                {SORTS.map((item) => (
                  <option key={item.value} value={item.value}>
                    按{item.label}
                  </option>
                ))}
              </Select>
              <Badge tone="muted" className="hidden shrink-0 sm:inline-flex">
                静态参考
              </Badge>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {WEAPON_CATEGORY_FILTERS.map((item) => (
              <Chip
                key={item.value}
                active={category === item.value}
                onClick={() => setCategory(item.value)}
              >
                {item.label}
              </Chip>
            ))}
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              icon={<Search className="h-6 w-6" />}
              title="没有匹配的武器"
              description="换个关键词，或把类型筛选切回「全部」。"
            />
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {filtered.map((weapon) => (
                <article
                  key={weapon.id}
                  className="flex flex-col border border-line/70 bg-panel-2/30 p-3.5 transition-colors hover:border-ember/50"
                >
                  <header className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <img
                        src={weaponIcon(weapon)}
                        alt=""
                        loading="lazy"
                        className="mb-2 h-10 w-24 object-contain object-left opacity-90"
                      />
                      <h3 className="font-display text-base font-semibold leading-tight text-ink">
                        {weapon.name}
                      </h3>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <Badge tone="muted">{WEAPON_CATEGORY_LABELS[weapon.category]}</Badge>
                        <Badge tone={TIER_TONE[weapon.tier]}>{weapon.tier} 档</Badge>
                        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                          {weapon.ammo}弹药
                        </span>
                      </div>
                    </div>
                    <CopyButton
                      value={summaryOf(weapon)}
                      size="icon"
                      variant="ghost"
                      iconOnly
                      label={`复制 ${weapon.name} 数据`}
                      successMessage={`${weapon.name} 数据已复制`}
                    />
                  </header>

                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <MiniStat label="伤害" value={`≈${weapon.damage}`} tone="ember" />
                    <MiniStat label="爆头" value={`≈${weapon.headshot}`} />
                    <MiniStat label="射速" value={`≈${weapon.fireRate}`} suffix="rpm" />
                    <MiniStat
                      label="弹匣"
                      value={weapon.mag === 0 ? "过热" : weapon.mag}
                      suffix={weapon.mag === 0 ? undefined : "发"}
                    />
                  </div>

                  <p className="mt-3 flex-1 text-[11px] leading-relaxed text-ink/90">{weapon.verdict}</p>

                  {weapon.note ? (
                    <p className="mt-2 border-l border-ember/40 pl-2 text-[10px] leading-relaxed text-muted">
                      {weapon.note}
                    </p>
                  ) : null}

                  <footer className="mt-3 flex items-center justify-between border-t border-line/60 pt-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                    <span>
                      {weapon.category === "shotgun" ? "整发伤害" : `DPS ≈ ${dpsOf(weapon)}`}
                    </span>
                    <span>{weapon.pellet ? `${weapon.pellet} 弹丸` : "单发"}</span>
                  </footer>
                </article>
              ))}
            </div>
          )}
        </div>
      </ToolPanel>
    </div>
  );
}
