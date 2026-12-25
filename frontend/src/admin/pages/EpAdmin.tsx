import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowUpRight, Search } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { forgetID, pendingID, trackID, uncertain, useShopMutation } from "@/features/shop/write";
import { buttonVariants } from "@/components/ui/button";
import { AdminTabs, PageHeader } from "@/admin/components/AdminKit";
import { EpOperations } from "./EpOperations";
import { useAuthStore } from "@/store/auth";
import { Modal } from "@/features/shop/Modal";
import { dateOf, ep, shopRequestId } from "@/features/shop/data";
import type { EPPreview, EPWallet } from "@/features/shop/types";

type Contest = { id: string; slug: string; title: string; startsAt: string; revision: number };
const contestRef = (t: Contest) => dateOf(t.startsAt, true) + " · " + (t.slug || t.id);
type Player = { id: string; username: string; nickname?: string };
const input = "min-h-11 min-w-0 border border-line-strong bg-void px-3 py-2 text-sm text-ink";
const btn = "min-h-11 border border-line-strong px-4 text-sm font-semibold hover:bg-panel-2 disabled:opacity-50";
const primary = buttonVariants({ variant: "primary", className: "min-h-11 px-5" });
const signed = (n: number) => (n > 0 ? "+" : "") + ep(n);

function Grid({ cols, children }: { cols: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-left text-sm tabular-nums">
        <thead className="bg-panel-2 text-muted">
          <tr>
            {cols.map((c) => (
              <th key={c} className="p-3 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line [&_td]:px-3 [&_td]:py-3">{children}</tbody>
      </table>
    </div>
  );
}

function Settlement() {
  const query = useQueryClient();
  const manager = useAuthStore((s) => s.user?.id);
  const [selected, setSelected] = useState("");
  const [multiplier, setMultiplier] = useState("");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState<EPPreview>();
  const events = useQuery({
    queryKey: ["admin", "ep", "events", manager],
    queryFn: () => api.get<{ items: Contest[] }>("/admin/ep/tournaments"),
  });
  const list = events.data?.items;
  useEffect(() => {
    if (!selected && list?.length) setSelected(list[0].id);
  }, [selected, list]);
  const id = list?.some((t) => t.id === selected) ? selected : "";
  const reviewed = list?.find((t) => t.id === confirm?.tournamentId);
  const rateOK = !multiplier || (+multiplier >= 0.01 && +multiplier <= 100 && /^\d+(\.\d{1,2})?$/.test(multiplier));
  const preview = useQuery({
    queryKey: ["admin", "ep", "preview", manager, id, multiplier],
    queryFn: () =>
      api.get<EPPreview>(
        `/admin/ep/tournaments/${id}/preview${multiplier ? "?multiplier=" + Number(multiplier) : ""}`,
      ),
    enabled: !!id && rateOK,
    retry: false,
  });
  const p = preview.data;
  const custom = !!p && p.defaultMultiplier != null && p.multiplier !== p.defaultMultiplier;
  const reasonNeeded = !!p?.revision || custom;
  const submit = useShopMutation({
    mutationFn: (snapshot: EPPreview) =>
      api.post<EPPreview>(`/admin/ep/tournaments/${snapshot.tournamentId}/confirm`, {
        multiplier: snapshot.multiplier,
        token: snapshot.token,
        reason: reason.trim(),
      }),
    onSuccess: () => {
      toast.success("已记录 EP 结算和选手流水");
      setReason("");
      setConfirm(undefined);
      void query.invalidateQueries({ queryKey: ["admin", "ep"] });
      void query.invalidateQueries({ queryKey: ["shop"] });
    },
    onError: (err) => {
      toast.error(uncertain(err) ? "结算回执未收到，请刷新预览核对已发 EP。" : err.message);
      setConfirm(undefined);
      void preview.refetch();
    },
  });
  return (
    <>
      <div className="flex flex-wrap items-end gap-4 p-5">
        <label className="grid min-w-0 grow gap-2 text-sm">
          已结束的 EP 赛事
          <select
            className={input}
            value={id}
            disabled={!events.data?.items.length}
            onChange={(e) => {
              setSelected(e.target.value);
              setReason("");
              setMultiplier("");
            }}
          >
            {!events.data?.items.length && <option>{events.isPending ? "正在加载…" : "暂无符合条件的赛事"}</option>}
            {!!list?.length && !id && <option value="">请选择赛事</option>}
            {list?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} · {t.revision ? "已结算" : "未结算"} · {contestRef(t)}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-2 text-sm">
          奖励倍率
          <input
            className={input + " w-40"}
            type="number"
            min={0.01}
            max={100}
            step={0.01}
            value={multiplier}
            placeholder={p ? "默认 ×" + p.multiplier : "按赛制"}
            onChange={(e) => setMultiplier(e.target.value)}
          />
        </label>
        <button
          className={btn}
          disabled={!id || !rateOK || preview.isFetching}
          onClick={() => void preview.refetch()}
        >
          刷新预览
        </button>
      </div>
      <div aria-live="polite">
        {!rateOK && <p className="px-5 pb-5 text-warning">倍率需为 0.01 到 100，最多两位小数。</p>}
        {(events.error || preview.error) && (
          <p className="px-5 pb-5 text-warning">{(events.error || preview.error)?.message}</p>
        )}
        {preview.isFetching && <p className="px-5 pb-5 text-muted">正在核对赛果和出场记录…</p>}
      </div>
      {p && (
        <>
          <div className="flex flex-wrap gap-5 border-t border-line p-5">
            {[
              ["实际局数", p.played],
              ["匹配选手", p.rows.length],
              ["本次净变动", signed(p.rows.reduce((sum, r) => sum + r.delta, 0)) + " EP"],
              ["已结算次数", p.revision],
            ].map(([k, v]) => (
              <div className="min-w-28" key={k}>
                <div className="text-sm text-muted">{k}</div>
                <strong className="text-2xl tabular-nums">{v}</strong>
              </div>
            ))}
          </div>
          {p.issues?.length > 0 && (
            <ul className="mx-5 mb-4 list-disc space-y-1 border-l-2 border-warning bg-panel-2 px-7 py-3 text-sm">
              {p.issues.map((v, i) => (
                <li key={i}>{v}</li>
              ))}
            </ul>
          )}
          <Grid cols={["名次", "战队", "选手", "出场", "基础 + 排名", "倍率", "应得 EP", "已发 EP", "本次变动"]}>
            {p.rows.map((r, i) => (
              <tr key={r.userId + ":" + i}>
                <td>#{r.rank}</td>
                <td>{r.teamName}</td>
                <td>{r.name}</td>
                <td>
                  {r.games} / {p.played}
                </td>
                <td>
                  {r.base} + {r.bonus}
                </td>
                <td>×{p.multiplier}</td>
                <td>{r.points}</td>
                <td>{r.previous}</td>
                <td className="font-bold text-ember">{signed(r.delta)}</td>
              </tr>
            ))}
          </Grid>
          <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line p-5">
            {reasonNeeded && p.canConfirm ? (
              <label className="grid grow gap-2 text-sm">
                {p.revision ? "更正原因" : "使用自定义倍率的原因"}
                {custom && (
                  <span className="text-warning">
                    本场赛制默认 ×{p.defaultMultiplier}，请确认 ×{p.multiplier} 已向选手公布。
                  </span>
                )}
                <input
                  className={input}
                  maxLength={200}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={p.revision ? "说明赛果或出场记录的变化" : "说明与默认倍率不同的原因，选手可见"}
                />
              </label>
            ) : (
              <p className="text-sm text-muted">
                {p.revision && !p.canConfirm
                  ? "已结算，无可追加的变动。"
                  : "请核对名次、轮换出场和本次变动。确认后永久保留流水。"}
              </p>
            )}
            <button
              className={primary}
              disabled={!p.canConfirm || preview.isFetching || preview.isError || (reasonNeeded && !reason.trim())}
              onClick={() => setConfirm(p)}
            >
              {p.revision ? "确认更正" : "确认发放 EP"}
            </button>
          </div>
        </>
      )}
      {confirm && (
        <Modal title="复核 EP 结算" close={() => setConfirm(undefined)} busy={submit.isPending}>
          <h3 className="mt-5 font-semibold">{confirm.title}</h3>
          <p className="mt-1 break-all text-sm text-muted">
            {reviewed ? contestRef(reviewed) : "赛事列表已变更，请关闭后重新核对"}
          </p>
          <p className="my-5 text-sm leading-6">
            倍率 ×{confirm.multiplier}，将变动 {confirm.rows.filter((r) => r.delta).length} 个账户，合计{" "}
            {signed(confirm.rows.reduce((n, r) => n + r.delta, 0))} EP。确认后仅可通过追加流水更正。
          </p>
          {reason && <p className="mb-4 break-words text-sm text-muted">{reason}</p>}
          <button
            className={primary + " w-full"}
            disabled={submit.isPending || !reviewed || p?.token !== confirm.token || preview.isError}
            onClick={() => submit.mutate(confirm)}
          >
            {submit.isPending ? "结算中…" : "提交结算"}
          </button>
        </Modal>
      )}
    </>
  );
}

function Adjustments() {
  const query = useQueryClient();
  const manager = useAuthStore((s) => s.user?.id);
  const [term, setTerm] = useState("");
  const [keyword, setKeyword] = useState("");
  const [target, setTarget] = useState<Player>();
  const [offset, setOffset] = useState(0);
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  const [key, setKey] = useState("");
  const scope = "manual:" + manager + ":" + target?.id;
  const outstanding = target ? pendingID(scope) : undefined;
  const users = useQuery({
    queryKey: ["admin", "ep", "users", manager, keyword],
    queryFn: () => api.get<{ items: Player[] }>("/admin/ep/users?q=" + encodeURIComponent(keyword)),
    // 波 P31：空关键词后端回「最近 20 个有 EP 流水的账号」——进页即有数据，
    // 不再是一只等输入的哑盒子。
    enabled: true,
  });
  const history = useQuery({
    queryKey: ["admin", "ep", "wallet", manager, target?.id, offset],
    queryFn: () => api.get<EPWallet>(`/admin/ep/users/${target?.id}?limit=20&offset=${offset}`),
    enabled: !!target,
  });
  const w = history.data;
  const adjust = useShopMutation({
    mutationFn: () => {
      trackID(scope, key);
      return api.post("/admin/ep/adjust", {
        userId: target!.id,
        delta: Number(delta),
        reason: reason.trim(),
        requestId: key,
      });
    },
    onSuccess: () => {
      forgetID(scope, key);
      toast.success("已写入 EP 调整流水");
      setKey("");
      setDelta("");
      setReason("");
      setOffset(0);
      void query.invalidateQueries({ queryKey: ["admin", "ep"] });
      void query.invalidateQueries({ queryKey: ["shop"] });
    },
    onError: (e) => {
      if (uncertain(e)) {
        toast.error("未收到回执，正在核对该账号流水。请勿另行发放。");
        setOffset(0);
        void query.invalidateQueries({ queryKey: ["admin", "ep"] });
        void query.invalidateQueries({ queryKey: ["shop"] });
      } else {
        if (!(e instanceof ApiError && e.code === "not_sent")) forgetID(scope, key);
        toast.error(e.message);
      }
    },
  });
  useEffect(() => {
    if (!outstanding || adjust.isPending) return;
    const entry = w?.items.find((i) => i.kind === "manual" && i.reference === outstanding);
    if (!entry) return;
    forgetID(scope, outstanding);
    setKey("");
    setDelta("");
    setReason("");
    toast.success("已在流水中核实上次调整 " + signed(entry.availableDelta) + " EP，未重复发放。");
  }, [scope, outstanding, w, adjust.isPending]);
  return (
    <div className="space-y-5 p-5">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setKeyword(term.trim());
          setTarget(undefined);
        }}
      >
        <input
          aria-label="查找选手"
          className={input + " flex-1"}
          maxLength={64}
          placeholder="账号、昵称或用户 ID"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        <button className={btn + " inline-flex items-center gap-2"} type="submit">
          <Search size={15} />
          查找
        </button>
      </form>
      {users.error && <p>{users.error.message}</p>}
      {!target && users.data && (
        <div className="grid gap-2 sm:grid-cols-2">
          {!(users.data.items ?? []).length && <p>没有匹配的选手</p>}
          {(users.data.items ?? []).length === 20 && (
            <p className="col-span-full text-sm text-muted">仅显示前 20 人，请输入完整账号或用户 ID 精确查找。</p>
          )}
          {(users.data.items ?? []).map((u) => (
            <button
              className={btn + " break-all text-left"}
              key={u.id}
              onClick={() => {
                setTarget(u);
                setOffset(0);
                setDelta("");
                setReason("");
              }}
            >
              {u.nickname || u.username} · @{u.username}
            </button>
          ))}
        </div>
      )}
      {history.error && <p>{history.error.message}</p>}
      {target && w && (
        <>
          <div className="break-words border-l-2 border-ember pl-4">
            <h3 className="text-lg font-bold">
              {target.nickname || target.username} · @{target.username}
            </h3>
            <p className="break-all font-mono text-xs text-muted">{target.id}</p>
            <p className="text-sm text-muted">
              可用 {ep(w.available)} EP　冻结 {ep(w.frozen)} EP
            </p>
          </div>
          {outstanding && !adjust.isPending && (
            <p className="text-sm text-warning">上次调整的回执待核实。请查看流水，重试会沿用原请求编号。</p>
          )}
          <form
            className="flex flex-wrap gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setKey(pendingID(scope) || shopRequestId());
            }}
          >
            <input
              type="number"
              aria-label="调整数量"
              className={input + " w-52"}
              required
              step="1"
              placeholder="正数发放，负数扣回"
              value={delta}
              onChange={(e) => setDelta(e.target.value)}
            />
            <input
              className={input + " grow"}
              aria-label="调整原因"
              required
              maxLength={200}
              placeholder="必填原因，选手可见"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <button
              disabled={
                !Number.isSafeInteger(Number(delta)) ||
                !+delta ||
                !reason.trim() ||
                w.available + Number(delta) < 0 ||
                history.isFetching ||
                history.isError
              }
              className={primary}
            >
              复核调整
            </button>
          </form>
          <Grid cols={["时间", "原因", "可用变动", "冻结变动", "可用余额", "操作人 ID", "流水编号"]}>
            {w.items.map((i) => (
              <tr key={i.id}>
                <td>{dateOf(i.createdAt, true)}</td>
                <td className="max-w-72 !whitespace-normal break-words">{i.reason}</td>
                <td>{signed(i.availableDelta)}</td>
                <td>{signed(i.frozenDelta)}</td>
                <td>{ep(i.availableAfter)}</td>
                <td>{i.actorId || "系统"}</td>
                <td>{i.id}</td>
              </tr>
            ))}
          </Grid>
          {w.total > 20 && (
            <div className="flex gap-3">
              <button className={btn} disabled={!offset} onClick={() => setOffset(offset - 20)}>
                上一页
              </button>
              <button className={btn} disabled={offset + 20 >= w.total} onClick={() => setOffset(offset + 20)}>
                下一页
              </button>
            </div>
          )}
          {key && (
            <Modal title="确认调整 EP" close={() => setKey("")} busy={adjust.isPending}>
              <p className="mt-4 break-words">
                @{target.username}　{signed(+delta)} EP
              </p>
              <p className="my-4 break-words text-sm text-muted">{reason}</p>
              {outstanding && !adjust.isPending && (
                <p role="alert" className="mb-4 text-sm text-warning">
                  未收到回执。请先核对流水，使用同一编号重试只会入账一次。
                </p>
              )}
              <button className={primary + " w-full"} disabled={adjust.isPending} onClick={() => adjust.mutate()}>
                确认并记录
              </button>
            </Modal>
          )}
        </>
      )}
    </div>
  );
}

export default function EpAdmin() {
  const [tab, setTab] = useState("赛事结算");
  const id = useAuthStore((s) => s.user?.id);
  return (
    <section className="space-y-5">
      <PageHeader
        eyebrow="EVO CUP / EVO POINTS"
        title="EP 结算"
        actions={
          <Link to="/store" className={buttonVariants({ variant: "outline", size: "sm" })}>
            查看商城 <ArrowUpRight size={15} />
          </Link>
        }
      />
      <AdminTabs<string>
        className="[&>button]:min-h-11"
        value={tab}
        onChange={setTab}
        tabs={["赛事结算", "账户与调整", "运营概览"].map((label) => ({ key: label, label }))}
      />
      <div className="border border-line bg-panel">
        {tab === "赛事结算" ? (
          <Settlement key={id} />
        ) : tab === "账户与调整" ? (
          <Adjustments key={id} />
        ) : (
          <EpOperations key={id} />
        )}
      </div>
    </section>
  );
}
