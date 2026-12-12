/* -------------------------------------------------------------------------- */
/* 审计「敏感动作」口径（v33 · E-5）                                            */
/*                                                                            */
/* 前后端各留一份、清单必须一致：后端 auditActionSensitive（audit_summary.go）  */
/* 给 CSV 第 7 列与 sensitiveCount，前端这份给「敏感操作」chip 与行内高亮。      */
/* 两边漂移的结果是「页面标 5 条、导出文件 true 是 7 条」——没有任何报错，       */
/* 只有对不上数。后端 TestAuditActionSensitive 钉死了键集合，前端这份抄它。     */
/* -------------------------------------------------------------------------- */

/** 精确匹配的敏感动作集合（与后端 auditSensitiveActions 一一对应）。 */
export const SENSITIVE_ACTION_KEYS: readonly string[] = [
  "user.password",
  "user.delete",
  "user.suspend",
  "user.resume",
  "backup.restore",
  "settings.update",
  "tournaments.delete",
  "registration.bulk_action",
  "chat.mute",
];

/** 前缀匹配的敏感动作族：角色定义/覆盖、权限矩阵、主题换肤。 */
export const SENSITIVE_ACTION_PREFIXES: readonly string[] = ["role.", "permission.", "theme."];

/**
 * 判一个动作是否敏感：精确集合 → 前缀族 → user.update 且 detail 含 role。
 * user.update 单独看 detail 是为了不把「改了个简介」也算成敏感——
 * 只有动了角色字段的资料修改才改变别人的能力边界。
 */
export function auditActionSensitive(action: string, detail = ""): boolean {
  const value = String(action ?? "").trim().toLowerCase();
  if (!value) return false;
  if (SENSITIVE_ACTION_KEYS.includes(value)) return true;
  for (const prefix of SENSITIVE_ACTION_PREFIXES) {
    if (value.startsWith(prefix)) return true;
  }
  if (value === "user.update" && detail.toLowerCase().includes("role")) return true;
  return false;
}