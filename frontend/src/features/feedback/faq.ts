/**
 * 反馈中心右侧的常见问题：都是社区赛真实卡点（房间码 / 签到 / 报名），
 * 同一份数据既喂折叠面板，也喂 Seo 的 FAQPage 结构化数据。
 */

export interface FaqEntry {
  id: string;
  question: string;
  /** 一句话定性原因。 */
  answer: string;
  /** 自查步骤，按顺序照做即可。 */
  tips: string[];
}

export const FEEDBACK_FAQ: FaqEntry[] = [
  {
    id: "room-code",
    question: "房间码看不到",
    answer: "房间码只对「已确认参赛且完成签到」的队伍开放，名单没锁定或房间还没开出来时，页面只会显示待公布。",
    tips: [
      "先在「我的战队」确认签到状态，未签到的队伍看不到任何房间码",
      "房间码一般在开赛前 15 分钟生成，队长或有权限的成员在赛事详情页可见",
      "签到已截止但名单还没锁定：等裁判在频道里同步，反复刷新不会提前出现",
    ],
  },
  {
    id: "checkin",
    question: "签到失败",
    answer: "签到只在赛前签到窗口内开放，并且要求队伍已确认参赛、主力人数凑够 3 人。",
    tips: [
      "按钮变灰说明窗口已关闭，属于正常现象，找当日裁判补签而不是重装浏览器",
      "提示「未确认参赛」意味着队伍还在候补队列，先去报名列表看状态",
      "队长退出或被替换后权限会转移，确认当前队伍里有人能点签到",
    ],
  },
  {
    id: "registration",
    question: "报名失败",
    answer: "报名失败多是资格或资料问题，页面提示里通常已经写明了原因。",
    tips: [
      "主力不足 3 人、成员已在其他队伍报名，都会被拦下",
      "名额已满会自动进候补，这不是失败，等待递补通知即可",
      "缺 QQ 或上赛季段位截图会被打回，补齐后重新提交",
      "同一账号重复报名同一赛事会被去重，换赛事或等下一届",
    ],
  },
];

/** FAQPage 结构化数据：给搜索引擎看的一版，和折叠面板内容保持一致。 */
export const FAQ_JSON_LD: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FEEDBACK_FAQ.map((entry) => ({
    "@type": "Question",
    name: entry.question,
    acceptedAnswer: {
      "@type": "Answer",
      text: `${entry.answer} ${entry.tips.join("；")}`,
    },
  })),
};
