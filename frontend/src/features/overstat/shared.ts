import type { OverstatAccountView } from "@/lib/types";

/** Overstat 选手主页的网址。 */
export function overstatProfileUrl(item: Pick<OverstatAccountView, "overstatId" | "name">): string {
  const slug = item.name ? `${item.overstatId}.${encodeURIComponent(item.name)}` : item.overstatId;
  return `https://overstat.gg/player/${slug}`;
}

/** 这个编号在网站导入过的比赛里的记录，看得出填没填对。 */
export function overstatMatchText(item: Pick<OverstatAccountView, "events" | "games" | "lastEvent">): string {
  if (item.events === 0) return "还没有比赛记录";
  const events = item.events === 1 ? item.lastEvent : `${item.lastEvent} 等 ${item.events} 场`;
  return `${events}，${item.games} 局`;
}
