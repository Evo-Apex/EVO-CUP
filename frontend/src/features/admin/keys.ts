import { qk } from "@/lib/api";

/**
 * 裁判台专用 query key。挂在 qk.tournament(id) 之下，
 * 因此 `invalidateQueries({ queryKey: qk.tournament(id) })`（前缀匹配）会连带刷新报名名单。
 */
export const adminKeys = {
  registrations: (tournamentId: string) =>
    [...qk.tournament(tournamentId), "registrations"] as const,
  roomCode: (tournamentId: string) => [...qk.tournament(tournamentId), "room-code"] as const,
};
