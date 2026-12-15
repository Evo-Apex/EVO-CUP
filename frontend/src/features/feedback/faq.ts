/**
 * 反馈中心右侧的常见问题：都是社区赛真实卡点（房间码 / 报名截止 / 报名），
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
    answer: "房间码只对已确认参赛的队伍开放，开赛前 5 分钟解锁，不用签到。",
    tips: [
      "先在赛事页「我的报名」看状态：候补、待确认的队伍看不到房间码",
      "开赛前 5 分钟才解锁，之前点不出来是正常的",
      "到时间了还没有：房主可能还没填房间码，等裁判在群里通知，反复刷新不会提前出现",
    ],
  },
  {
    id: "registration-closed",
    question: "报名按钮没了",
    answer: "报名在开赛前 3 小时截止，截止后不能再报名。",
    tips: [
      "赛事页「赛事信息」里写着这场的报名截止时间",
      "截止后有空位也不能补报，只能报下一场",
      "已经报上的队伍不用签到，确认后开赛前 5 分钟看房间码",
    ],
  },
  {
    id: "registration",
    question: "报名失败",
    answer: "报名失败多是资格或资料问题，页面提示里通常已经写明了原因。",
    tips: [
      "队里不足 3 人、上场队员没选够 3～4 人、成员已在其他队伍报名，都会被拦下",
      "名额已满会自动进候补，这不是失败，等待递补通知即可",
      "没填联系 QQ 会被打回，补齐后重新提交",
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
