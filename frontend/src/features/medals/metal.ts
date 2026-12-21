import { qk } from "@/lib/api";

export type MetalAward = { status: "exempt"; awardedAt: string };
export const metalKey = (id: string) => [...qk.player(id), "metal-medal"] as const;
