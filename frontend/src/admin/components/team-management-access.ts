import { createContext } from "react";

/**
 * 战队管理权限 context：AdminApp 的 shell 层持有值（canManageTeams），
 * Tournaments 页消费它决定「战队管理」tab 是否出现。
 *
 * 为什么单独一个文件：波 P34 起 Tournaments 是 lazy 页，context 对象若
 * 定义在 Tournaments.tsx 里会被打进子 chunk——shell 的 Provider 与页面
 * 消费者的 createContext 调用必须落在同一个共享 chunk，否则两层各自
 * 实例化，Provider 的值到不了页面。
 */
export const TeamManagementAccess = createContext(false);