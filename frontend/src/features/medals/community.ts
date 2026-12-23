export type CommunityKind = "green" | "mvp";
export type CommunityAward = { kind: CommunityKind; awardedAt: string };
export const communityKey = (id: string) => ["community-medals", id] as const;
