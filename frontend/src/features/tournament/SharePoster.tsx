import { useRef, useState } from "react";
import { Download, Loader2, Share2 } from "lucide-react";
import { toPng } from "html-to-image";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { formatLabel } from "@/lib/format";
import { brandById } from "@/lib/brand";
import type { StandingRow, TournamentView } from "@/lib/types";

const POSTER_WIDTH = 1080;
const POSTER_HEIGHT = 1350;
const POSTER_SCALE = 0.5;

function PosterStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="relative border border-white/10 bg-white/[0.04] px-6 py-5">
      <div className="font-mono text-[16px] uppercase tracking-[0.34em] text-[#8b93a7]">{label}</div>
      <div className="mt-3 font-display text-[64px] font-bold leading-none tabular-nums text-white">
        {value}
      </div>
    </div>
  );
}

export function SharePoster({
  tournament,
  row,
}: {
  tournament: TournamentView;
  row?: StandingRow | null;
}) {
  const posterRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const registration = tournament.myRegistration ?? null;
  const shareUrl =
    typeof window !== "undefined" && window.location.href
      ? window.location.href
      : `https://apexnexus.local/tournaments/${tournament.slug || tournament.id}`;

  const teamName = registration?.team?.name ?? "未报名战队";
  const teamTag = registration?.team?.tag ?? "—";
  const rankText = registration && registration.rank > 0 ? `#${registration.rank}` : "—";
  const pointsText = registration ? String(registration.totalPoints) : "0";
  const killsText = row ? String(row.totalKills) : "—";

  const handleDownload = async () => {
    const node = posterRef.current;
    if (!node) {
      toast.error("海报尚未渲染完成，请稍后重试");
      return;
    }
    setPending(true);
    try {
      const dataUrl = await toPng(node, {
        cacheBust: true,
        width: POSTER_WIDTH,
        height: POSTER_HEIGHT,
        pixelRatio: 1,
        backgroundColor: "#06070a",
      });
      const link = document.createElement("a");
      link.download = `evo-cup-${tournament.slug || tournament.id}-poster-${Date.now()}.png`;
      link.href = dataUrl;
      link.click();
      toast.success("战绩海报已生成，正在下载");
    } catch (error) {
      toast.error((error as Error).message || "海报生成失败，请重试");
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <div className="flex flex-col items-end gap-1">
        <Button
          variant="secondary"
          size="sm"
          disabled={!registration}
          title={
            registration
              ? "生成 1080×1350 战绩海报"
              : "需要以队长身份报名并有报名记录后才能生成海报"
          }
          onClick={() => setOpen(true)}
        >
          <Share2 className="h-3.5 w-3.5" />
          分享海报
        </Button>
        {!registration ? (
          <span className="font-mono text-[11px] tracking-[0.14em] text-muted">
            尚无报名记录
          </span>
        ) : null}
      </div>

      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="战绩海报"
        description="1080 × 1350 竖版，适合发到群聊与社交平台。"
        className="max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              关闭
            </Button>
            <Button disabled={pending || !registration} onClick={() => void handleDownload()}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              生成海报
            </Button>
          </>
        }
      >
        {registration ? (
          <div className="space-y-3">
            <div
              className="mx-auto overflow-hidden border border-line/80 bg-black/40"
              style={{ width: POSTER_WIDTH * POSTER_SCALE, height: POSTER_HEIGHT * POSTER_SCALE }}
            >
              <div
                style={{
                  transform: `scale(${POSTER_SCALE})`,
                  transformOrigin: "top left",
                  width: POSTER_WIDTH,
                  height: POSTER_HEIGHT,
                }}
              >
                <div
                  ref={posterRef}
                  style={{ width: POSTER_WIDTH, height: POSTER_HEIGHT }}
                  className="relative overflow-hidden bg-[#06070a] font-sans text-white"
                >
                  <div className="hud-grid absolute inset-0 opacity-[0.16]" />
                  <div className="absolute -right-56 -top-56 h-[760px] w-[760px] rounded-full bg-[radial-gradient(circle,rgba(255,46,67,0.42),transparent_66%)]" />
                  <div className="absolute -bottom-72 -left-56 h-[820px] w-[820px] rounded-full bg-[radial-gradient(circle,rgba(255,122,24,0.26),transparent_66%)]" />
                  <div className="absolute inset-x-0 top-0 h-2 bg-gradient-to-r from-ember via-flare to-ember" />
                  <div className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-ember/70 via-transparent to-ion/40" />

                  <div className="relative flex h-full flex-col justify-between p-14">
                    <div className="flex items-start justify-between gap-8">
                      <div>
                        <div className="font-display text-[44px] font-bold uppercase leading-none tracking-[0.26em] text-white">
                          EVO<span className="text-ember">CUP</span>
                        </div>
                        <div className="mt-3 font-mono text-[15px] uppercase tracking-[0.4em] text-[#8b93a7]">
                          community ops · 赛事战绩
                        </div>
                      </div>
                      <div className="text-right font-mono text-[15px] uppercase tracking-[0.28em] text-[#8b93a7]">
                        {tournament.slug ? tournament.slug.toUpperCase() : "TOURNAMENT"}
                        <div className="mt-2 text-[13px] text-ember">{formatLabel(tournament.format)}</div>
                      </div>
                    </div>

                    <div className="space-y-9">
                      <div>
                        <div className="font-mono text-[17px] uppercase tracking-[0.36em] text-ember">
                          ● {formatLabel(tournament.format)}
                        </div>
                        <h2 className="mt-4 max-w-[860px] font-display text-[72px] font-bold uppercase leading-[0.94] tracking-[0.02em] text-white">
                          {tournament.title}
                        </h2>
                        <div className="mt-6 h-[3px] w-44 bg-gradient-to-r from-ember to-transparent" />
                      </div>

                      <div>
                        <div className="font-mono text-[16px] uppercase tracking-[0.34em] text-[#8b93a7]">
                          我的战队
                        </div>
                        <div className="mt-3 flex flex-wrap items-end gap-6">
                          <span className="font-display text-[92px] font-bold uppercase leading-none tracking-[0.01em] text-white">
                            {teamName}
                          </span>
                          <span className="pb-3 font-mono text-[38px] font-bold uppercase leading-none tracking-[0.16em] text-ember">
                            {teamTag}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-5">
                        <PosterStat label="当前排名" value={rankText} />
                        <PosterStat label="总积分" value={pointsText} />
                        <PosterStat label="总击杀" value={killsText} />
                      </div>
                    </div>

                    <div className="flex items-end justify-between gap-8 border-t border-white/10 pt-8">
                      <div className="max-w-[600px]">
                        <p className="text-[22px] font-medium leading-snug text-white">
                          扫码查看实时积分榜与对局战绩
                        </p>
                        <p className="mt-4 font-mono text-[14px] leading-relaxed tracking-[0.18em] text-[#5b6377]">
                          {brandById(tournament.brand).name} · ALGS SCORING ENGINE
                          <br />
                          社区驱动的非官方粉丝赛事平台
                        </p>
                      </div>
                      <div className="bg-white p-4">
                        <QRCodeSVG
                          value={shareUrl}
                          size={200}
                          level="M"
                          bgColor="#ffffff"
                          fgColor="#06070a"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-center gap-2">
              <Badge tone="ion">1080 × 1350</Badge>
              <Badge tone="muted">实时数据快照</Badge>
            </div>
          </div>
        ) : (
          <div className="border border-line/70 bg-black/25 px-4 py-6 text-center">
            <p className="text-sm leading-relaxed text-muted">
              无法生成海报：需要先用队长账号为战队报名本赛事。
            </p>
            <Button variant="secondary" size="sm" className="mt-4" onClick={() => setOpen(false)}>
              我知道了
            </Button>
          </div>
        )}
      </Dialog>
    </>
  );
}

export default SharePoster;
