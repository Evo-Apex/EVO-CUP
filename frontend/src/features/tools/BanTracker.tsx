import { useMemo, useState } from "react";
import { AlertTriangle, ExternalLink, ShieldAlert, ShieldCheck, X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/form";

import { buildAppealDraft, buildSearchQuery } from "./builders";
import {
  APPEAL_STEPS,
  BAN_NOTICES,
  COMMUNITY_LINKS,
  OFFICIAL_LINKS,
  STATIC_REFERENCE_NOTE,
  type BanNotice,
} from "./data";
import { CodeBlock, CopyButton, LinkRow, StaticNote, SubHeading, ToolPanel } from "./shared";

const TAG_TONE: Record<BanNotice["tag"], "ember" | "ion" | "flare" | "muted"> = {
  反作弊: "ion",
  封禁: "ember",
  误封复核: "flare",
  政策: "muted",
};

const EA_ID_PATTERN = /^[A-Za-z0-9._-]{3,32}$/;

const OFFICIAL_ENTRIES = [
  {
    title: "EA 帮助中心 · 工单入口",
    desc: "搜索「Banned / 封禁」后选择账号问题，提交工单是唯一官方申诉通道。",
    href: OFFICIAL_LINKS.eaHelp,
  },
  {
    title: "EA 服务状态",
    desc: "先排除服务器故障：掉线、无法登录不等于被封。",
    href: OFFICIAL_LINKS.serviceStatus,
  },
  {
    title: "Apex 官方公告",
    desc: "反作弊与封禁政策的一手来源，赛季清扫通常在这里发布。",
    href: OFFICIAL_LINKS.apexNews,
  },
  {
    title: "EA 用户协议",
    desc: "处罚判定的依据；账号共享、代练、外挂条款都在这里。",
    href: OFFICIAL_LINKS.userAgreement,
  },
  {
    title: "官方 X · PlayApex",
    desc: "临时维护、批量处理与紧急公告的同步渠道。",
    href: OFFICIAL_LINKS.playApex,
  },
];

const COMMUNITY_ENTRIES = [
  {
    title: "Reddit · r/apexlegends",
    desc: "社区误封与申诉经验汇总，只能当线索，不能当结论。",
    href: COMMUNITY_LINKS.reddit,
  },
  {
    title: "Apex Legends Status",
    desc: "第三方状态站，可交叉核对服务器是否异常。",
    href: COMMUNITY_LINKS.apexStatus,
  },
  {
    title: "Apex Tracker",
    desc: "第三方战绩站，用来核对对局记录与账号活动时间线。",
    href: COMMUNITY_LINKS.tracker,
  },
];

export function BanTracker() {
  const [eaId, setEaId] = useState("");

  const trimmed = eaId.trim();
  const valid = EA_ID_PATTERN.test(trimmed);
  const invalid = trimmed.length > 0 && !valid;

  const draft = useMemo(() => buildAppealDraft(trimmed), [trimmed]);
  const searchQuery = useMemo(() => buildSearchQuery(trimmed), [trimmed]);

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ink">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
        <p>
          <span className="font-display font-semibold uppercase tracking-[0.14em] text-ember">非官方查询</span>
          ：本站不查询、不抓取、也不缓存任何账号状态，只根据你填的 EA ID 生成官方入口与工单草稿。
          封禁是否成立、如何处理，一律以 EA 官方回复为准。
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
        {/* ---------------- 左：ID + 入口 + 步骤 ---------------- */}
        <ToolPanel
          eyebrow="BAN TRACKER"
          title="封禁追踪"
          hint="输入 EA ID 生成工单草稿；官方入口是通用链接，不携带你的 ID（EA 没有公开的带参查询地址）。"
          actions={
            <Badge tone="muted" className="h-6">
              静态工具
            </Badge>
          }
        >
          <div className="space-y-4">
            <div>
              <Label htmlFor="tools-ea-id">EA ID / 账号名</Label>
              <div className="flex items-center gap-1.5">
                <Input
                  id="tools-ea-id"
                  value={eaId}
                  onChange={(event) => setEaId(event.target.value.slice(0, 32))}
                  placeholder="例如：Nexus_Wraith"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={invalid}
                  className={invalid ? "border-ember/70" : undefined}
                />
                {eaId ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setEaId("")}
                    aria-label="清空 EA ID"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                ) : null}
              </div>
              <p className="mt-1 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                {valid ? (
                  <span className="text-emerald-400 [[data-mode=light]_&]:text-emerald-700">
                    已载入 · 可生成草稿
                  </span>
                ) : invalid ? (
                  <span className="text-ember">3–32 位，仅字母 / 数字 / . _ -</span>
                ) : (
                  "仅本地使用，不会上传"
                )}
              </p>
            </div>

            {valid ? (
              <div className="border border-ember/40 bg-ember/[0.06] p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-ember">
                      已生成申诉材料
                    </div>
                    <p className="mt-0.5 break-all font-display text-sm font-semibold text-ink">{trimmed}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CopyButton
                      value={draft}
                      label="复制工单草稿"
                      successMessage="工单草稿已复制，去 EA 帮助中心粘贴"
                      variant="primary"
                      size="sm"
                    />
                    <CopyButton
                      value={searchQuery}
                      label="复制检索词"
                      successMessage="检索词已复制，可直接粘进 EA 帮助中心搜索框"
                      variant="secondary"
                      size="sm"
                    />
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <a
                    href={OFFICIAL_LINKS.eaHelp}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 border border-ember/50 bg-ember/10 px-3 font-display text-[12px] font-semibold uppercase tracking-[0.16em] text-ember transition-colors hover:bg-ember/20"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    EA 帮助中心 · 提交工单
                  </a>
                  <a
                    href={OFFICIAL_LINKS.serviceStatus}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 border border-line bg-transparent px-3 font-display text-[12px] font-semibold uppercase tracking-[0.16em] text-ink transition-colors hover:border-ember/60 hover:text-ember"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    官方服务状态
                  </a>
                </div>
                <p className="mt-2 text-[13px] leading-relaxed text-muted">
                  两个官方入口都是通用链接，不携带你的 EA ID —— EA 没有公开的带参查询地址；ID 只填进上面的工单草稿与检索词。
                </p>
              </div>
            ) : (
              <div className="border border-dashed border-line/80 bg-void/40 px-3 py-4 text-center">
                <p className="font-display text-sm text-ink">输入 EA ID 后生成申诉材料</p>
                <p className="mt-1 text-[13px] leading-relaxed text-muted">
                  会产出：填好 ID 的工单草稿、可直接搜索的检索词，以及两个官方申诉入口。
                </p>
              </div>
            )}

            <CodeBlock
              value={draft}
              filename="appeal-draft.txt"
              maxHeight="max-h-56"
              copyLabel="复制"
              caption={
                valid
                  ? "草稿已填入 EA ID；其余带尖括号的字段请按实际情况替换后再提交。"
                  : "把 EA ID 填进上方输入框，草稿会自动带上你的 ID。"
              }
            />

            <div>
              <SubHeading hint="按顺序走，别跳步">申诉步骤</SubHeading>
              <ol className="space-y-1.5">
                {APPEAL_STEPS.map((step, index) => (
                  <li
                    key={step.title}
                    className="flex items-start gap-2.5 border border-line/70 bg-void/40 px-3 py-2"
                  >
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border border-ember/40 bg-ember/10 font-mono text-[12px] text-ember">
                      {index + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="font-display text-xs font-semibold text-ink">{step.title}</div>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{step.desc}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>

            <div>
              <SubHeading hint="官方">官方入口</SubHeading>
              <div className="grid gap-1.5">
                {OFFICIAL_ENTRIES.map((entry) => (
                  <LinkRow
                    key={entry.href}
                    title={entry.title}
                    desc={entry.desc}
                    href={entry.href}
                    badge={<Badge tone="success">官方</Badge>}
                  />
                ))}
              </div>
            </div>

            <div>
              <SubHeading hint="交叉核对用">第三方参考</SubHeading>
              <div className="grid gap-1.5">
                {COMMUNITY_ENTRIES.map((entry) => (
                  <LinkRow
                    key={entry.href}
                    title={entry.title}
                    desc={entry.desc}
                    href={entry.href}
                    badge={<Badge tone="muted">非官方</Badge>}
                  />
                ))}
              </div>
            </div>

            <StaticNote>
              任何「付费代申诉」「内部解封」「包解封」都是骗局；官方不会通过私信或第三方收费处理封禁。
            </StaticNote>
          </div>
        </ToolPanel>

        {/* ---------------- 右：公告时间线 ---------------- */}
        <ToolPanel
          eyebrow="TIMELINE"
          title="社区封禁公告（静态）"
          hint="下面条目是静态整理的示例时间线，用来演示公告流；不是实时抓取，也不对应真实公告编号。"
          actions={
            <span className="inline-flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
              <ShieldAlert className="h-3.5 w-3.5 text-ember" />
              {BAN_NOTICES.length} 条
            </span>
          }
        >
          <ul className="space-y-2">
            {BAN_NOTICES.map((notice) => (
              <li
                key={notice.id}
                className="border border-line/70 bg-void/40 p-3 transition-colors hover:border-ember/40"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <time className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                    {notice.date}
                  </time>
                  <Badge tone={TAG_TONE[notice.tag]}>{notice.tag}</Badge>
                  <Badge tone="muted">示例</Badge>
                  {notice.official ? null : <Badge tone="flare">社区</Badge>}
                </div>
                <h3 className="mt-1.5 font-display text-sm font-semibold text-ink">{notice.title}</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-muted">{notice.summary}</p>
                <a
                  href={notice.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.14em] text-muted transition-colors hover:text-ember"
                >
                  <ShieldCheck className="h-3 w-3" />
                  来源：{notice.sourceName}
                  <ExternalLink className="h-3 w-3" />
                </a>
              </li>
            ))}
          </ul>

          <div className="mt-3 border border-line/70 bg-panel-2/50 px-3 py-2 text-[12px] leading-relaxed text-muted">
            {STATIC_REFERENCE_NOTE}
          </div>
        </ToolPanel>
      </div>
    </div>
  );
}
