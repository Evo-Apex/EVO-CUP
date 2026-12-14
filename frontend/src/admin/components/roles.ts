/**
 * 后台角色字典（与后端 v11 的 5 个角色一一对应）。
 *
 * 放在 admin 内部而不是 lib/types.ts：公共 UserRole 仍是 player|admin 的旧并集，
 * 这里用宽松 string 入参兜住后端新增值，避免改公共类型牵连前台页面。
 */
export type AdminRole = "admin" | "maintainer" | "organizer" | "captain" | "player";

export const ADMIN_ROLES = ["admin", "maintainer", "organizer", "captain", "player"] as const;

export const ROLE_LABELS: Record<AdminRole, string> = {
  admin: "超级管理员",
  maintainer: "管理维护员",
  organizer: "主播或爱好者",
  captain: "战队队长",
  player: "玩家",
};

/** 列表里的 mono 小字英文标识，和接口取值对齐。 */
export const ROLE_CODES: Record<AdminRole, string> = {
  admin: "admin",
  maintainer: "maintainer",
  organizer: "organizer",
  captain: "captain",
  player: "player",
};

export const ROLE_HINTS: Record<AdminRole, string> = {
  admin: "全部后台权限，含改角色与删用户",
  maintainer: "可维护内容与赛事，不能改角色、不能删用户",
  organizer: "主播或爱好者，可提交办赛申请，不进后台",
  captain: "战队队长，管本队报名与成员",
  player: "普通玩家",
};

export type RoleTone = "ember" | "ion" | "flare" | "success" | "muted";

export const ROLE_TONES: Record<AdminRole, RoleTone> = {
  admin: "ember",
  maintainer: "ion",
  organizer: "flare",
  captain: "success",
  player: "muted",
};

/** 能进后台的角色：超级管理员 + 管理维护员。 */
export const STAFF_ROLES: readonly AdminRole[] = ["admin", "maintainer"];

/** 把后端/缓存里的任意值归一成 5 个角色之一，未知值按玩家处理。 */
export function normalizeRole(raw: unknown): AdminRole {
  const value = String(raw ?? "").trim().toLowerCase();
  return (ADMIN_ROLES as readonly string[]).includes(value) ? (value as AdminRole) : "player";
}

export function roleLabel(raw: unknown): string {
  return ROLE_LABELS[normalizeRole(raw)];
}

export function roleHint(raw: unknown): string {
  return ROLE_HINTS[normalizeRole(raw)];
}

/** 能否进入后台。 */
export function isStaffRole(raw: unknown): boolean {
  return STAFF_ROLES.includes(normalizeRole(raw));
}

/** 能否修改用户角色 / 删除用户：仅超级管理员。 */
export function isSuperAdmin(raw: unknown): boolean {
  return normalizeRole(raw) === "admin";
}
